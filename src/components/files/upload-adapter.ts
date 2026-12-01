import { z } from "zod";
import type { AttachmentAdapter, CompleteAttachment, PendingAttachment } from "@assistant-ui/react";
import { ATTACH_ACCEPT, FILE_KINDS, FILE_LIMITS, fileUrl, type FileReceipt } from "@/lib/files/limits";
import { chipTransition, likelyKind, type ChipEvent, type ChipState } from "@/lib/file-chips";
import { requestJson } from "@/lib/request-json";

const receiptBody = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(FILE_KINDS),
  mediaType: z.string(),
  size: z.number(),
  textChars: z.number().nullable(),
}) satisfies z.ZodType<FileReceipt>;

type Wake = (next: "retry" | "removed") => void;
type Upload = { state: ChipState; controller: AbortController | null; wake: Wake | null };

/** Hands out at most `size` upload slots, in request order. The server streams at most three uploads per owner. */
function slots(size: number) {
  let free = size;
  const waiting: (() => void)[] = [];
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else free++;
  };
  return (signal: AbortSignal) => new Promise<(() => void) | null>((resolve) => {
    if (signal.aborted) return resolve(null);
    if (free > 0) {
      free--;
      return resolve(release);
    }
    const take = () => {
      signal.removeEventListener("abort", leave);
      resolve(release);
    };
    const leave = () => {
      waiting.splice(waiting.indexOf(take), 1);
      resolve(null);
    };
    waiting.push(take);
    signal.addEventListener("abort", leave, { once: true });
  });
}

function attachmentType(file: File) {
  const kind = likelyKind(file);
  return kind === "image" ? "image" : kind === "pdf" ? "document" : "file";
}

export type UploadAdapter = AttachmentAdapter & {
  subscribe: (listener: () => void) => () => void;
  /** Changes on every chip transition and notice, so a composer can read its chips again. */
  version: () => number;
  chip: (id: string) => ChipState | undefined;
  retry: (id: string) => void;
  /** The last removal the server could not confirm, shown under the thread composer. */
  notice: () => string | null;
  /**
   * A file this adapter sent, as a placeholder `add` takes back as a ready chip, or null for a file it never sent. A
   * refused message gives its files back to the composer this way, so removing a chip deletes the pending upload.
   */
  restore: (fileId: string) => File | null;
};

/**
 * Orbit's attachment adapter, shared by every composer of a chat. Each chip gets a local UUID that is also its upload
 * key, so Retry sends the same key and the server answers the same receipt. Paste, drop and the picker all add here.
 */
export function createUploadAdapter({ onSent }: { onSent: (receipt: FileReceipt) => void }): UploadAdapter {
  const uploads = new Map<string, Upload>();
  const sent = new Map<string, FileReceipt>();
  const restores = new WeakMap<File, FileReceipt>();
  const listeners = new Set<() => void>();
  const acquire = slots(FILE_LIMITS.uploadsPerOwner);
  let version = 0;
  let notice: string | null = null;

  const emit = () => {
    version++;
    for (const listener of listeners) listener();
  };

  const transition = (id: string, event: ChipEvent) => {
    const upload = uploads.get(id);
    if (!upload) return;
    const next = chipTransition(upload.state, event);
    if (next === upload.state) return;
    upload.state = next;
    emit();
  };

  async function transfer(id: string, file: File, name: string): Promise<ChipState["status"]> {
    const upload = uploads.get(id);
    if (!upload) return "removed";
    const controller = new AbortController();
    upload.controller = controller;
    const release = await acquire(controller.signal);
    if (!release) return "removed";
    transition(id, { type: "start" });
    await requestJson(`/api/files?${new URLSearchParams({ name, uploadKey: id })}`, { method: "POST", body: file, signal: controller.signal }, {
      parse: receiptBody,
      onOk: (receipt) => transition(id, { type: "uploaded", receipt }),
      onFailed: (failure) => transition(id, { type: "failed", failure }),
    });
    release();
    return uploads.get(id)?.state.status ?? "removed";
  }

  return {
    accept: ATTACH_ACCEPT,

    async *add({ file }): AsyncGenerator<PendingAttachment, void> {
      const id = crypto.randomUUID();
      // A pasted screenshot can have no name. The server names it from its sniffed type, and the chip takes that name.
      const name = file.name || "image";
      const base = { id, type: attachmentType(file), name, contentType: file.type, file };
      const restored = restores.get(file);
      if (restored) {
        uploads.set(id, { state: { status: "ready", receipt: restored }, controller: null, wake: null });
        emit();
        yield { ...base, name: restored.name, status: { type: "requires-action", reason: "composer-send" } };
        return;
      }
      uploads.set(id, { state: { status: "queued" }, controller: null, wake: null });
      notice = null;
      emit();
      while (true) {
        yield { ...base, status: { type: "running", reason: "uploading", progress: 0 } };
        const outcome = await transfer(id, file, file.name);
        const state = uploads.get(id)?.state;
        if (outcome === "ready" && state?.status === "ready") {
          yield { ...base, name: state.receipt.name, status: { type: "requires-action", reason: "composer-send" } };
          return;
        }
        if (outcome !== "failed" || state?.status !== "failed") return;
        yield { ...base, status: { type: "incomplete", reason: "error", message: state.message } };
        // Retry or Remove can come before this wait starts, so the wait first reads where the chip already is.
        const next = await new Promise<"retry" | "removed">((resolve) => {
          const upload = uploads.get(id);
          if (!upload) return resolve("removed");
          if (upload.state.status === "queued") return resolve("retry");
          upload.wake = resolve;
        });
        if (next === "removed") return;
      }
    },

    async remove(attachment) {
      const upload = uploads.get(attachment.id);
      if (!upload) return;
      const receipt = upload.state.status === "ready" ? upload.state.receipt : null;
      transition(attachment.id, { type: "remove" });
      upload.controller?.abort();
      upload.wake?.("removed");
      uploads.delete(attachment.id);
      if (!receipt) return;
      // `?if=pending` never deletes a file a send already claimed, so a removal racing Send is safe.
      void requestJson(`${fileUrl(receipt.id)}?if=pending`, { method: "DELETE" }, {
        parse: z.unknown(),
        onOk: () => {},
        onFailed: (failure) => {
          if (failure.kind === "http" && (failure.status === 404 || failure.status === 409)) return;
          notice = `Could not remove ${receipt.name}`;
          emit();
        },
      });
    },

    async send(attachment): Promise<CompleteAttachment> {
      const state = uploads.get(attachment.id)?.state;
      if (state?.status !== "ready") throw new Error(`${attachment.name} is not uploaded yet.`);
      const { receipt } = state;
      sent.set(receipt.id, receipt);
      onSent(receipt);
      return {
        id: attachment.id,
        type: attachment.type,
        name: receipt.name,
        contentType: receipt.mediaType,
        status: { type: "complete" },
        content: [{ type: "file", sourceType: "id", data: fileUrl(receipt.id), mimeType: receipt.mediaType, filename: receipt.name }],
      };
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => version,
    chip: (id) => uploads.get(id)?.state,
    retry(id) {
      const upload = uploads.get(id);
      transition(id, { type: "retry" });
      if (upload?.state.status !== "queued") return;
      const wake = upload.wake;
      upload.wake = null;
      wake?.("retry");
    },
    notice: () => notice,
    restore(fileId) {
      const receipt = sent.get(fileId);
      if (!receipt) return null;
      const placeholder = new File([], receipt.name, { type: receipt.mediaType });
      restores.set(placeholder, receipt);
      return placeholder;
    },
  };
}
