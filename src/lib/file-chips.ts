import { BINARY_EXTENSIONS, FILE_LIMITS, TEXT_EXTENSIONS, fileIdFromUrl, textAllowance, type FileKind, type FileReceipt } from "@/lib/files/limits";
import type { RequestFailure } from "@/lib/request-json";

/** One upload in a composer, from the moment it is added until it is removed. */
export type ChipState =
  | { status: "queued" }
  | { status: "uploading" }
  | { status: "failed"; message: string; retry: boolean }
  | { status: "ready"; receipt: FileReceipt }
  | { status: "removed" };

export type ChipEvent =
  | { type: "start" }
  | { type: "uploaded"; receipt: FileReceipt }
  | { type: "failed"; failure: RequestFailure }
  | { type: "retry" }
  | { type: "remove" };

// The server's own sentence wins. These cover an answer that carried none.
const HTTP_FALLBACK: Readonly<Record<number, string>> = {
  409: "This upload can't be stored.",
  413: "This file is too large.",
  415: "This kind of file can't be attached.",
  429: "Too many uploads at once.",
};

/** What a failed upload says, and whether sending the same bytes again can succeed. */
export function uploadFailure(failure: RequestFailure): { message: string; retry: boolean } {
  if (failure.kind === "network") return { message: "Upload failed. Check your connection.", retry: true };
  if (failure.kind !== "http") return { message: "Upload failed.", retry: true };
  const retry = failure.status === 429 || failure.status >= 500;
  return { message: failure.error ?? HTTP_FALLBACK[failure.status] ?? "Upload failed.", retry };
}

/** The one transition function for a chip. A removed chip stays removed, so a late answer cannot bring it back. */
export function chipTransition(state: ChipState, event: ChipEvent): ChipState {
  switch (event.type) {
    case "remove":
      return { status: "removed" };
    case "start":
      return state.status === "queued" ? { status: "uploading" } : state;
    case "uploaded":
      return state.status === "uploading" ? { status: "ready", receipt: event.receipt } : state;
    case "failed":
      return state.status === "uploading" ? { status: "failed", ...uploadFailure(event.failure) } : state;
    case "retry":
      return state.status === "failed" && state.retry ? { status: "queued" } : state;
  }
}

const RASTER = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

function extension(name: string) {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/** Whether the picker's accept list takes the file. The server sniffs the bytes again either way. */
export function attachable(file: { name: string; type: string }) {
  const type = file.type.split(";", 1)[0]!.trim().toLowerCase();
  const ext = extension(file.name);
  return RASTER.has(type) || type === "application/pdf" || BINARY_EXTENSIONS.has(ext) || TEXT_EXTENSIONS.has(ext);
}

/** The kind a file will most likely get, for its icon before the receipt arrives. */
export function likelyKind(file: { name: string; type: string }): FileKind {
  const ext = extension(file.name);
  if (TEXT_EXTENSIONS.has(ext)) return "text";
  const kind = kindOfMediaType(file.type);
  return kind === "text" ? BINARY_EXTENSIONS.get(ext) ?? "text" : kind;
}

export function kindOfMediaType(mediaType: string | undefined): FileKind {
  if (mediaType && RASTER.has(mediaType)) return "image";
  return mediaType === "application/pdf" ? "pdf" : "text";
}

export type Caps = { images: boolean | null; pdf: boolean | null };

export const UNKNOWN_CAPS: Caps = { images: null, pdf: null };

/** Display metadata the chat knows for a sent file: its receipt and whether its bytes are still there. */
export type KnownFile = Pick<FileReceipt, "name" | "kind" | "mediaType" | "size" | "textChars"> & { state: "sent" | "deleted" | "missing" };

/**
 * A chip in one composer. `upload` is a file this composer sent to `POST /api/files`. `kept` is a sent file an edit
 * keeps from its message. `legacy` is an older attachment with no canonical reference, which cannot be sent again.
 */
export type DraftChip =
  | { source: "upload"; id: string; name: string; kind: FileKind; state: ChipState }
  | { source: "kept"; id: string; fileId: string; name: string; kind: FileKind; known: KnownFile | null }
  | { source: "legacy"; id: string; name: string; kind: FileKind };

/** The shape of an attachment the composer holds, as assistant-ui stores it. */
export type ComposerAttachment = {
  id: string;
  name: string;
  contentType?: string | undefined;
  file?: { name: string; type: string } | undefined;
  status: { type: string };
  content?: readonly { type: string; data?: string; image?: string; mimeType?: string }[] | undefined;
};

/** The canonical `/api/files/<id>` reference an attachment's content carries, or null. */
export function attachmentFileId(attachment: Pick<ComposerAttachment, "content">): string | null {
  const part = attachment.content?.[0];
  if (!part) return null;
  return fileIdFromUrl(part.type === "image" ? part.image : part.data);
}

export function draftChip(attachment: ComposerAttachment, upload: ChipState | undefined, files: (id: string) => KnownFile | undefined): DraftChip {
  if (attachment.status.type !== "complete") {
    const state = upload ?? { status: "queued" };
    const kind = state.status === "ready" ? state.receipt.kind : likelyKind(attachment.file ?? { name: attachment.name, type: attachment.contentType ?? "" });
    return { source: "upload", id: attachment.id, name: state.status === "ready" ? state.receipt.name : attachment.name, kind, state };
  }
  const fileId = attachmentFileId(attachment);
  const mediaType = attachment.content?.[0]?.mimeType ?? attachment.contentType;
  if (!fileId) return { source: "legacy", id: attachment.id, name: attachment.name, kind: kindOfMediaType(mediaType) };
  const known = files(fileId) ?? null;
  return { source: "kept", id: attachment.id, fileId, name: known?.name ?? attachment.name, kind: known?.kind ?? kindOfMediaType(mediaType), known };
}

/** What keeps a chip from going out with the message. Null means it is ready. */
export type ChipBlock =
  | { type: "busy" }
  | { type: "failed"; message: string; retry: boolean }
  | { type: "capability"; kind: "image" | "pdf"; supported: false | null }
  | { type: "gone"; state: "deleted" | "missing" }
  | { type: "legacy" };

export function chipBlock(chip: DraftChip, caps: Caps): ChipBlock | null {
  if (chip.source === "legacy") return { type: "legacy" };
  if (chip.source === "upload") {
    const { state } = chip;
    if (state.status === "failed") return { type: "failed", message: state.message, retry: state.retry };
    if (state.status !== "ready") return { type: "busy" };
  } else if (chip.known && chip.known.state !== "sent") {
    return { type: "gone", state: chip.known.state };
  }
  if (chip.kind === "text") return null;
  const supported = chip.kind === "image" ? caps.images : caps.pdf;
  return supported === true ? null : { type: "capability", kind: chip.kind, supported };
}

export const CAPABILITY_COPY = {
  image: { false: "This model can't read images", null: "Image support unknown" },
  pdf: { false: "This model can't read PDFs", null: "PDF support unknown" },
} as const;

export const TOO_MANY_FILES = `Up to ${FILE_LIMITS.filesPerMessage} files per message`;

const BINARY_TOO_LARGE = `Images and PDFs in one message can add up to ${FILE_LIMITS.binaryBytesPerMessage / 1_048_576} MB`;

function chipSize(chip: DraftChip): number | null {
  if (chip.source === "upload") return chip.state.status === "ready" ? chip.state.receipt.size : null;
  return chip.source === "kept" ? chip.known?.size ?? null : null;
}

function chipTextChars(chip: DraftChip): number | null {
  if (chip.kind !== "text") return null;
  if (chip.source === "upload") return chip.state.status === "ready" ? chip.state.receipt.textChars : null;
  return chip.source === "kept" ? chip.known?.textChars ?? null : null;
}

/** Whether a composer's chips let it send, and the one sentence the composer shows for a limit across chips. */
export function composerReadiness(chips: readonly DraftChip[], caps: Caps): { ready: boolean; problem: string | null } {
  if (chips.length > FILE_LIMITS.filesPerMessage) return { ready: false, problem: TOO_MANY_FILES };
  const binary = chips.reduce((total, chip) => total + (chip.kind === "text" ? 0 : chipSize(chip) ?? 0), 0);
  if (binary > FILE_LIMITS.binaryBytesPerMessage) return { ready: false, problem: BINARY_TOO_LARGE };
  return { ready: chips.every((chip) => chipBlock(chip, caps) === null), problem: null };
}

/** The characters of each chip the model can get, in chip order: the included prefix and the total, for text only. */
export function chipAllowances(chips: readonly DraftChip[]): ({ included: number; total: number } | null)[] {
  const totals = chips.map(chipTextChars);
  const included = textAllowance(totals);
  return totals.map((total, index) => (total === null ? null : { included: included[index]!, total }));
}

export function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1_048_576) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / 1_048_576;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

const COUNT = new Intl.NumberFormat("en-US");

export function formatCount(value: number) {
  return COUNT.format(value);
}
