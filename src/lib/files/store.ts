import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "../db";
import { attachments, chats, user } from "../db/schema";
import { readEnv } from "../env";
import { dataDirectory } from "../paths";
import type { UserId } from "../policy";
import { FILE_LIMITS, fileIdFromUrl, MIB, type FileKind, type FileReceipt } from "./limits";
import { allowsText, fallbackName, sanitizeName, SIGNATURE_BYTES, sniffBinary, TextCheck } from "./sniff";

export type AttachmentRow = typeof attachments.$inferSelect;
export type LiveState = "pending" | "sent";

const LIVE: LiveState[] = ["pending", "sent"];
export const TEMP_PREFIX = ".upload-";
export const SHA = /^[0-9a-f]{64}$/;

// Next.js loads route handlers and instrumentation as separate module copies, so the uploads in flight, which the
// sweep must leave alone, live on globalThis.
type Uploads = { temps: Set<string>; perOwner: Map<string, number> };
const shared = globalThis as typeof globalThis & { __orbitFileUploads?: Uploads };
const uploads = (shared.__orbitFileUploads ??= { temps: new Set(), perOwner: new Map() });

export function filesRoot() {
  return path.join(dataDirectory(), "files");
}

/** The owner's directory name: the account id in hex, which is path-safe and turns back into the id. */
function ownerDirName(userId: string) {
  return Buffer.from(userId, "utf8").toString("hex");
}

function ownerDir(userId: string) {
  return path.join(filesRoot(), ownerDirName(userId));
}

function blobPath(userId: string, sha256: string) {
  return path.join(ownerDir(userId), sha256);
}

function ensureOwnerDir(userId: string) {
  for (const dir of [filesRoot(), ownerDir(userId)]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
  }
}

export function quotaBytes(): number {
  const raw = readEnv("ORBIT_FILES_MAX_MB");
  const value = raw && /^\d+$/.test(raw) ? Number(raw) : NaN;
  return (Number.isSafeInteger(value) && value > 0 ? value : FILE_LIMITS.defaultQuotaMiB) * MIB;
}

export function receiptOf(row: AttachmentRow): FileReceipt {
  return { id: row.id, name: row.name, kind: row.kind, mediaType: row.mediaType, size: row.size, textChars: row.textChars };
}

export type UploadFailure = { status: 400 | 404 | 409 | 413 | 415 | 429 | 503; error: string; retryAfter?: number };
export type UploadResult = { status: 200 | 201; receipt: FileReceipt } | UploadFailure;

const FAIL = {
  empty: { status: 400, error: "The file is empty." },
  noName: { status: 400, error: "The file needs a name." },
  mismatch: { status: 400, error: "The upload ended before its declared length." },
  stalled: { status: 400, error: "The upload stopped sending data." },
  aborted: { status: 400, error: "The upload was cancelled." },
  type: { status: 415, error: "Orbit accepts PNG, JPEG, GIF, WebP, PDF, and UTF-8 text files." },
  conflict: { status: 409, error: "This upload key belongs to a different file." },
  full: { status: 409, error: "Your file storage is full. Delete files to make room." },
  busy: { status: 429, error: "Too many uploads at once. Try again in a moment.", retryAfter: 5 },
  storage: { status: 503, error: "File storage is temporarily unavailable. Try again." },
  gone: { status: 404, error: "Not found" },
} satisfies Record<string, UploadFailure>;

function tooLarge(kind: FileKind | null): UploadFailure {
  const limit = kind ? FILE_LIMITS.bytes[kind] : FILE_LIMITS.maxUploadBytes;
  const label = kind === "image" ? "An image" : kind === "pdf" ? "A PDF" : kind === "text" ? "A text file" : "A file";
  return { status: 413, error: `${label} can be at most ${limit / MIB} MB.` };
}

type Classified = { kind: FileKind; mediaType: string; name: string };

function classify(rawName: string, head: Uint8Array): Classified | UploadFailure {
  const name = sanitizeName(rawName);
  const binary = sniffBinary(head);
  if (binary) {
    const named = name || fallbackName(binary.mediaType);
    return named ? { ...binary, name: named } : FAIL.noName;
  }
  if (!name) return FAIL.noName;
  if (!allowsText(name)) return FAIL.type;
  return { kind: "text", mediaType: "text/plain", name };
}

type Sink = { file: Classified; fd: number; temp: string; text: TextCheck | null; closed: boolean };

// Closes and removes an upload's temporary file. A published upload already linked its bytes to the blob path.
function discard(sink: Sink) {
  if (!sink.closed) fs.closeSync(sink.fd);
  sink.closed = true;
  uploads.temps.delete(sink.temp);
  fs.rmSync(sink.temp, { force: true });
}

type Next = { done: true } | { done: false; value: Uint8Array } | { interrupted: "aborted" | "stalled" };

// Reads one chunk, or reports that the request was aborted or sent nothing for FILE_LIMITS.stallMs.
function readOrInterrupt(reader: ReadableStreamDefaultReader<Uint8Array>, signal: AbortSignal): Promise<Next> {
  if (signal.aborted) return Promise.resolve({ interrupted: "aborted" });
  return new Promise<Next>((resolve) => {
    const stall = setTimeout(() => finish({ interrupted: "stalled" }), FILE_LIMITS.stallMs);
    stall.unref?.();
    const onAbort = () => finish({ interrupted: "aborted" });
    signal.addEventListener("abort", onAbort, { once: true });
    function finish(next: Next) {
      clearTimeout(stall);
      signal.removeEventListener("abort", onAbort);
      resolve(next);
    }
    reader.read().then(
      (chunk) => finish(chunk.done ? { done: true } : { done: false, value: chunk.value }),
      () => finish({ interrupted: "aborted" }),
    );
  });
}

const STORAGE_CODES = new Set([
  "ENOENT", "ENOTDIR", "EISDIR", "EEXIST", "EACCES", "EPERM", "ENOSPC", "EDQUOT", "EIO", "EROFS", "EMFILE", "ENFILE",
  "EBUSY", "SQLITE_BUSY", "SQLITE_BUSY_SNAPSHOT", "SQLITE_FULL", "SQLITE_IOERR",
]);

// A file system or SQLite failure that a later attempt can get past. Anything else is a bug and surfaces.
function storageError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException)?.code;
  return typeof code === "string" && STORAGE_CODES.has(code);
}

/**
 * Streams an upload to a private temporary file, checks its type and limits on the way, then publishes the bytes and
 * a pending row under the database write lock. A retry with the same key, name, and bytes gets the same receipt.
 */
export async function uploadFile(userId: UserId, input: {
  rawName: string;
  uploadKey: string;
  declaredLength: number | null;
  body: ReadableStream<Uint8Array> | null;
  signal: AbortSignal;
}): Promise<UploadResult> {
  const { rawName, uploadKey, declaredLength, body, signal } = input;
  const cancel = () => body?.cancel().catch(() => {});
  if (declaredLength !== null && declaredLength > FILE_LIMITS.maxUploadBytes) {
    void cancel();
    return tooLarge(null);
  }
  const earlier = getDb().select({ state: attachments.state }).from(attachments)
    .where(and(eq(attachments.userId, userId), eq(attachments.uploadKey, uploadKey))).get();
  if (earlier?.state === "deleted") {
    void cancel();
    return FAIL.conflict;
  }
  const running = uploads.perOwner.get(userId) ?? 0;
  if (running >= FILE_LIMITS.uploadsPerOwner) {
    void cancel();
    return FAIL.busy;
  }
  uploads.perOwner.set(userId, running + 1);
  let sink: Sink | null = null;
  try {
    if (!body) return FAIL.empty;
    const reader = body.getReader();
    const stop = async (failure: UploadFailure) => {
      await reader.cancel().catch(() => {});
      return failure;
    };
    const hash = createHash("sha256");
    let head = new Uint8Array(0);
    let size = 0;
    const write = (target: Sink, chunk: Uint8Array) => {
      hash.update(chunk);
      target.text?.push(chunk);
      for (let offset = 0; offset < chunk.length;) offset += fs.writeSync(target.fd, chunk, offset);
    };
    // Decides what the upload is from its first bytes, then starts its private temporary file with them.
    const open = (): Sink | UploadFailure => {
      const file = classify(rawName, head);
      if ("status" in file) return file;
      const cap = FILE_LIMITS.bytes[file.kind];
      if ((declaredLength !== null && declaredLength > cap) || size > cap) return tooLarge(file.kind);
      ensureOwnerDir(userId);
      const temp = path.join(ownerDir(userId), `${TEMP_PREFIX}${crypto.randomUUID()}`);
      const fd = fs.openSync(temp, "wx", 0o600);
      uploads.temps.add(temp);
      const opened: Sink = { file, fd, temp, text: file.kind === "text" ? new TextCheck() : null, closed: false };
      try {
        write(opened, head);
      } catch (error) {
        discard(opened);
        throw error;
      }
      return opened;
    };
    for (;;) {
      const next = await readOrInterrupt(reader, signal);
      if ("interrupted" in next) return await stop(FAIL[next.interrupted]);
      if (next.done) break;
      size += next.value.byteLength;
      const cap = sink ? FILE_LIMITS.bytes[sink.file.kind] : FILE_LIMITS.maxUploadBytes;
      if (size > cap) return await stop(tooLarge(sink?.file.kind ?? null));
      if (declaredLength !== null && size > declaredLength) return await stop(FAIL.mismatch);
      if (sink) {
        write(sink, next.value);
        continue;
      }
      const joined = new Uint8Array(head.length + next.value.length);
      joined.set(head);
      joined.set(next.value, head.length);
      head = joined;
      if (head.length >= SIGNATURE_BYTES) {
        const opened = open();
        if ("status" in opened) return await stop(opened);
        sink = opened;
      }
    }
    if (size === 0) return FAIL.empty;
    if (declaredLength !== null && size !== declaredLength) return FAIL.mismatch;
    const done = sink ?? open();
    if ("status" in done) return done;
    sink = done;
    if (done.text && !done.text.finish()) return FAIL.type;
    fs.closeSync(done.fd);
    done.closed = true;
    return publish(userId, {
      uploadKey, temp: done.temp, sha256: hash.digest("hex"), size,
      name: done.file.name, kind: done.file.kind, mediaType: done.file.mediaType, textChars: done.text ? done.text.chars : null,
    });
  } catch (error) {
    if (storageError(error)) return FAIL.storage;
    throw error;
  } finally {
    if (sink) discard(sink);
    const left = (uploads.perOwner.get(userId) ?? 1) - 1;
    if (left > 0) uploads.perOwner.set(userId, left);
    else uploads.perOwner.delete(userId);
  }
}

type Published = {
  uploadKey: string; temp: string; sha256: string; size: number;
  name: string; kind: FileKind; mediaType: string; textChars: number | null;
};

// Runs under SQLite's write lock, which every publish, quota check, last-reference unlink, and sweep recheck takes,
// across processes. Nothing in here streams or waits on the network.
function publish(userId: UserId, file: Published): UploadResult {
  const db = getDb();
  try {
    return db.transaction((tx): UploadResult => {
      if (!tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).get()) return FAIL.gone;
      const existing = tx.select().from(attachments)
        .where(and(eq(attachments.userId, userId), eq(attachments.uploadKey, file.uploadKey))).get();
      if (existing) {
        const same = existing.state !== "deleted" && existing.name === file.name && existing.sha256 === file.sha256 && existing.size === file.size;
        return same ? { status: 200, receipt: receiptOf(existing) } : FAIL.conflict;
      }
      const used = tx.select({ bytes: sql<number>`coalesce(sum(${attachments.size}), 0)` }).from(attachments)
        .where(and(eq(attachments.userId, userId), inArray(attachments.state, LIVE))).get()?.bytes ?? 0;
      if (used + file.size > quotaBytes()) return FAIL.full;
      const target = blobPath(userId, file.sha256);
      try {
        fs.linkSync(file.temp, target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      const row = {
        id: crypto.randomUUID(), userId, uploadKey: file.uploadKey, name: file.name, kind: file.kind,
        mediaType: file.mediaType, size: file.size, sha256: file.sha256, textChars: file.textChars,
        createdAt: new Date(), state: "pending" as const, chatId: null, messageId: null,
      };
      tx.insert(attachments).values(row).run();
      return { status: 201, receipt: receiptOf(row) };
    }, { behavior: "immediate" });
  } catch (error) {
    if (storageError(error)) return FAIL.storage;
    throw error;
  }
}

/** The owner's row for this id in any state, or null for an absent or foreign id. */
export function ownedFile(userId: UserId, id: string): AttachmentRow | null {
  return getDb().select().from(attachments).where(and(eq(attachments.id, id), eq(attachments.userId, userId))).get() ?? null;
}

/** Opens a live file's bytes. A reader that opened them keeps them while a delete unlinks the blob. */
export function openFile(userId: UserId, id: string): { row: AttachmentRow; body: ReadableStream<Uint8Array> } | null {
  const row = ownedFile(userId, id);
  if (!row || row.state === "deleted") return null;
  let fd: number;
  try {
    fd = fs.openSync(blobPath(userId, row.sha256), "r");
  } catch (error) {
    if (storageError(error)) return null;
    throw error;
  }
  const stream = fs.createReadStream("", { fd, autoClose: true });
  return { row, body: Readable.toWeb(stream) as ReadableStream<Uint8Array> };
}

/** A live file's bytes for model input, or null when the blob is gone. */
export function readFileBytes(row: Pick<AttachmentRow, "userId" | "sha256">): Buffer | null {
  try {
    return fs.readFileSync(blobPath(row.userId, row.sha256));
  } catch (error) {
    if (storageError(error)) return null;
    throw error;
  }
}

export function blobExists(row: Pick<AttachmentRow, "userId" | "sha256">) {
  return fs.existsSync(blobPath(row.userId, row.sha256));
}

type Blob = { userId: string; sha256: string };

/**
 * Removes each blob whose owner has no pending or sent row left for its hash. The recheck and unlink run under the
 * write lock, so an upload publishing the same bytes cannot lose them. A failed unlink leaves an orphan the sweep retries.
 */
export function reclaimBlobs(blobs: Blob[]) {
  const seen = new Set<string>();
  for (const blob of blobs) {
    const key = `${blob.userId}\0${blob.sha256}`;
    if (seen.has(key) || !SHA.test(blob.sha256)) continue;
    seen.add(key);
    try {
      getDb().transaction((tx) => {
        const live = tx.select({ id: attachments.id }).from(attachments).where(and(
          eq(attachments.userId, blob.userId), eq(attachments.sha256, blob.sha256), inArray(attachments.state, LIVE),
        )).limit(1).get();
        if (!live) fs.rmSync(blobPath(blob.userId, blob.sha256), { force: true });
      }, { behavior: "immediate" });
    } catch (error) {
      if (!storageError(error)) throw error;
    }
  }
}

export type RemovePending = "removed" | "sent" | "not-found";

/** Cancels an unsent upload. A file that a send already claimed stays, so a late cancel cannot reach a saved prompt. */
export function removePending(userId: UserId, id: string): RemovePending {
  const result = getDb().transaction((tx): { outcome: RemovePending; blob?: Blob } => {
    const row = tx.select().from(attachments).where(and(eq(attachments.id, id), eq(attachments.userId, userId))).get();
    if (!row || row.state === "deleted") return { outcome: "not-found" };
    if (row.state === "sent") return { outcome: "sent" };
    tx.delete(attachments).where(and(eq(attachments.id, id), eq(attachments.state, "pending"))).run();
    return { outcome: "removed", blob: { userId, sha256: row.sha256 } };
  }, { behavior: "immediate" });
  if (result.blob) reclaimBlobs([result.blob]);
  return result.outcome;
}

/** Deletes a file for good. A sent file keeps a tombstone, so every branch that shows it says it was deleted. */
export function deleteFile(userId: UserId, id: string): boolean {
  const result = getDb().transaction((tx): Blob | null => {
    const row = tx.select().from(attachments).where(and(eq(attachments.id, id), eq(attachments.userId, userId))).get();
    if (!row || row.state === "deleted") return null;
    if (row.state === "pending") tx.delete(attachments).where(eq(attachments.id, id)).run();
    else tx.update(attachments).set({ state: "deleted" }).where(eq(attachments.id, id)).run();
    return { userId, sha256: row.sha256 };
  }, { behavior: "immediate" });
  if (!result) return false;
  reclaimBlobs([result]);
  return true;
}

/** The blobs a chat's rows point at, read before the chat's delete cascades them away. */
export function chatBlobs(chatId: string): Blob[] {
  return getDb().select({ userId: attachments.userId, sha256: attachments.sha256 }).from(attachments)
    .where(eq(attachments.chatId, chatId)).all();
}

/** Removes a deleted account's directory. Its rows cascaded with the account, so nothing live points into it. */
export function reclaimOwner(userId: string) {
  try {
    getDb().transaction((tx) => {
      if (tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).get()) return;
      fs.rmSync(ownerDir(userId), { recursive: true, force: true });
    }, { behavior: "immediate" });
  } catch (error) {
    if (!storageError(error)) throw error;
  }
}

export type ClaimRefusal = "file-unavailable";

function acceptsPromptFile(
  row: AttachmentRow,
  ref: { filename?: unknown; mediaType?: unknown },
  chatId: string,
  retainable: ReadonlyMap<string, string>,
) {
  if (row.mediaType !== ref.mediaType) return false;
  if (row.state === "pending") return row.name === ref.filename;
  if (row.state !== "sent" || row.chatId !== chatId) return false;
  const savedName = retainable.get(row.id);
  return savedName !== undefined && (row.name === ref.filename || savedName === ref.filename);
}

/**
 * Claims the canonical file references in a prompt `beginTurn` just inserted. Callers hold its transaction, so a refusal
 * rolls back the chat row, the prompt, and every claim. A pending upload becomes this prompt's file. A sent file of the
 * same chat can stay only on an edit whose source message references it.
 */
export function claimPromptFiles(input: {
  userId: string; chatId: string; messageId: string; parts: unknown; retainable: ReadonlyMap<string, string>;
}): ClaimRefusal | null {
  const db = getDb();
  const refs = Array.isArray(input.parts) ? input.parts.filter((part) => part && typeof part === "object" && (part as { type?: unknown }).type === "file") : [];
  const seen = new Set<string>();
  for (const part of refs as Array<{ url?: unknown; filename?: unknown; mediaType?: unknown }>) {
    const id = fileIdFromUrl(part.url);
    if (!id || seen.has(id)) return "file-unavailable";
    seen.add(id);
    const row = db.select().from(attachments).where(and(eq(attachments.id, id), eq(attachments.userId, input.userId))).get();
    if (!row || !acceptsPromptFile(row, part, input.chatId, input.retainable)) return "file-unavailable";
    if (row.state === "pending") {
      const claimed = db.update(attachments).set({ state: "sent", chatId: input.chatId, messageId: input.messageId })
        .where(and(eq(attachments.id, id), eq(attachments.state, "pending"))).run();
      if (claimed.changes !== 1) return "file-unavailable";
    }
  }
  if (seen.size > FILE_LIMITS.filesPerMessage) return "file-unavailable";
  return null;
}

export type ChatFileState = "sent" | "deleted" | "missing";
export type ChatFile = FileReceipt & { state: ChatFileState; messageId: string };

/** Display metadata for every file a chat's messages reference, on every branch, keyed by id. */
export function chatFiles(userId: UserId, chatId: string): Record<string, ChatFile> {
  const rows = getDb().select().from(attachments)
    .where(and(eq(attachments.userId, userId), eq(attachments.chatId, chatId))).all();
  return Object.fromEntries(rows.map((row) => [row.id, {
    ...receiptOf(row),
    messageId: row.messageId!,
    state: row.state === "deleted" ? "deleted" : blobExists(row) ? "sent" : "missing",
  } satisfies ChatFile]));
}

export type ListedFile = FileReceipt & { createdAt: string; chatId: string; chatTitle: string; messageId: string };
export type FileList = { items: ListedFile[]; nextCursor: string | null };

const CURSOR = /^(\d{1,16})\.([0-9a-f-]{36})$/;

export function validCursor(cursor: string) {
  return CURSOR.test(cursor);
}

/** The owner's sent files, newest first, a page at a time. `q` matches a literal part of the name. */
export function listFiles(userId: UserId, options: { q?: string; cursor?: string; chatId?: string } = {}): FileList {
  const conditions = [eq(attachments.userId, userId), eq(attachments.state, "sent")];
  if (options.chatId) conditions.push(eq(attachments.chatId, options.chatId));
  const q = options.q?.trim();
  if (q) conditions.push(sql`instr(lower(${attachments.name}), lower(${q})) > 0`);
  const cursor = options.cursor ? CURSOR.exec(options.cursor) : null;
  if (cursor) {
    const at = Number(cursor[1]);
    conditions.push(sql`(${attachments.createdAt} < ${at} OR (${attachments.createdAt} = ${at} AND ${attachments.id} < ${cursor[2]}))`);
  }
  const rows = getDb().select({ file: attachments, chatTitle: chats.title }).from(attachments)
    .innerJoin(chats, eq(chats.id, attachments.chatId))
    .where(and(...conditions))
    .orderBy(desc(attachments.createdAt), desc(attachments.id))
    .limit(FILE_LIMITS.listPage + 1).all();
  const page = rows.slice(0, FILE_LIMITS.listPage);
  const last = page.at(-1);
  return {
    items: page.map(({ file, chatTitle }) => ({
      ...receiptOf(file), createdAt: file.createdAt.toISOString(), chatId: file.chatId!, chatTitle, messageId: file.messageId!,
    })),
    nextCursor: rows.length > FILE_LIMITS.listPage && last ? `${last.file.createdAt.getTime()}.${last.file.id}` : null,
  };
}

// Owner directory names are hex, so each turns back into the account id it belongs to.
export function ownerOfDir(dirName: string): string | null {
  if (!/^(?:[0-9a-f]{2})+$/.test(dirName)) return null;
  return Buffer.from(dirName, "hex").toString("utf8");
}

/** Whether this process is streaming into the temporary file, or into any file of the owner. */
export function uploadActive(target: { temp: string } | { userId: string }) {
  return "temp" in target ? uploads.temps.has(target.temp) : uploads.perOwner.has(target.userId);
}

/** Expires pending rows older than the cutoff and reclaims their blobs. Returns how many expired. */
export function expirePending(cutoff: Date): number {
  const expired = getDb().transaction((tx) => {
    const rows = tx.select({ id: attachments.id, userId: attachments.userId, sha256: attachments.sha256 }).from(attachments)
      .where(and(eq(attachments.state, "pending"), sql`${attachments.createdAt} < ${cutoff.getTime()}`)).all();
    if (rows.length) tx.delete(attachments).where(and(inArray(attachments.id, rows.map((row) => row.id)), eq(attachments.state, "pending"))).run();
    return rows;
  }, { behavior: "immediate" });
  reclaimBlobs(expired);
  return expired.length;
}

export type PromptFile = { id: string; filename: string; mediaType: string };
export type Admission = { ok: true; binary: Set<"image" | "pdf"> } | { ok: false; error: string };

/**
 * Checks a new prompt's file references before anything is written: each names the owner's pending upload, or a sent
 * file of this chat that the edited message referenced, with the receipt's name and type, within the message's byte
 * allowance. An absent id and another account's id get the same answer. beginTurn claims them again in its transaction.
 */
export function admitPromptFiles(userId: UserId, chatId: string, refs: PromptFile[], retainable: ReadonlyMap<string, string>): Admission {
  const unavailable = { ok: false, error: "A file is no longer available. Attach it again." } as const;
  if (refs.length === 0) return { ok: true, binary: new Set() };
  const rows = new Map(getDb().select().from(attachments)
    .where(and(eq(attachments.userId, userId), inArray(attachments.id, refs.map((ref) => ref.id)))).all().map((row) => [row.id, row]));
  const binary = new Set<"image" | "pdf">();
  let bytes = 0;
  for (const ref of refs) {
    const row = rows.get(ref.id);
    if (!row || !acceptsPromptFile(row, ref, chatId, retainable)) return unavailable;
    if (row.kind !== "text") {
      binary.add(row.kind);
      bytes += row.size;
    }
  }
  if (bytes > FILE_LIMITS.binaryBytesPerMessage) return { ok: false, error: `Images and PDFs in one message can add up to ${FILE_LIMITS.binaryBytesPerMessage / MIB} MB.` };
  return { ok: true, binary };
}
