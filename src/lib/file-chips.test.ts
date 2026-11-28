import assert from "node:assert/strict";
import test from "node:test";
import type { FileReceipt } from "@/lib/files/limits";
import {
  attachable,
  chipAllowances,
  chipBlock,
  chipTransition,
  composerReadiness,
  draftChip,
  formatSize,
  TOO_MANY_FILES,
  uploadFailure,
  type ChipState,
  type DraftChip,
} from "./file-chips";

const receipt = (overrides: Partial<FileReceipt> = {}): FileReceipt => ({
  id: "4ed98ed4-cdbf-4922-a090-aa701c291c4f", name: "build.log", kind: "text", mediaType: "text/plain", size: 2048, textChars: 2000, ...overrides,
});

const upload = (state: ChipState, kind: DraftChip["kind"] = "text"): DraftChip => ({ source: "upload", id: crypto.randomUUID(), name: "build.log", kind, state });
const able = { images: true, pdf: true };

test("an upload runs from queued to ready, and only a transient failure can be retried", () => {
  let state: ChipState = { status: "queued" };
  state = chipTransition(state, { type: "start" });
  assert.deepEqual(state, { status: "uploading" });
  state = chipTransition(state, { type: "failed", failure: { kind: "http", status: 503, error: "Storage temporarily unavailable." } });
  assert.deepEqual(state, { status: "failed", message: "Storage temporarily unavailable.", retry: true });
  state = chipTransition(state, { type: "retry" });
  assert.deepEqual(state, { status: "queued" });
  state = chipTransition(chipTransition(state, { type: "start" }), { type: "uploaded", receipt: receipt() });
  assert.deepEqual(state, { status: "ready", receipt: receipt() });

  const tooLarge = chipTransition({ status: "uploading" }, { type: "failed", failure: { kind: "http", status: 413, error: "This file is over 1 MB." } });
  assert.deepEqual(tooLarge, { status: "failed", message: "This file is over 1 MB.", retry: false });
  assert.equal(chipTransition(tooLarge, { type: "retry" }), tooLarge, "a permanent refusal is not sent again");
});

test("a removed chip ignores a late upload answer", () => {
  const removed = chipTransition({ status: "uploading" }, { type: "remove" });
  assert.deepEqual(chipTransition(removed, { type: "uploaded", receipt: receipt() }), { status: "removed" });
  assert.deepEqual(chipTransition(removed, { type: "retry" }), { status: "removed" });
});

test("an answer that arrives in the wrong state changes nothing", () => {
  const ready: ChipState = { status: "ready", receipt: receipt() };
  assert.equal(chipTransition(ready, { type: "failed", failure: { kind: "network" } }), ready);
  assert.equal(chipTransition({ status: "queued" }, { type: "uploaded", receipt: receipt() }).status, "queued");
});

test("upload failures say why and keep only network, rate and storage failures retryable", () => {
  assert.deepEqual(uploadFailure({ kind: "network" }), { message: "Upload failed. Check your connection.", retry: true });
  assert.deepEqual(uploadFailure({ kind: "http", status: 429, error: null }), { message: "Too many uploads at once.", retry: true });
  assert.deepEqual(uploadFailure({ kind: "http", status: 415, error: null }), { message: "This kind of file can't be attached.", retry: false });
  assert.deepEqual(uploadFailure({ kind: "http", status: 409, error: "Storage is full." }), { message: "Storage is full.", retry: false });
  assert.equal(uploadFailure({ kind: "invalid" }).retry, true);
});

test("the picker filter takes raster images, PDFs and the text extensions only", () => {
  assert.equal(attachable({ name: "shot.png", type: "image/png" }), true);
  assert.equal(attachable({ name: "doc.pdf", type: "application/pdf" }), true);
  assert.equal(attachable({ name: "BUILD.LOG", type: "" }), true);
  assert.equal(attachable({ name: "drawing.svg", type: "image/svg+xml" }), true);
  assert.equal(attachable({ name: "report.docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }), false);
  assert.equal(attachable({ name: "photo.heic", type: "image/heic" }), false);
});

test("an extension admits supported binary files with empty or generic MIME", () => {
  for (const name of ["shot.PNG", "photo.jpg", "photo.jpeg", "animation.gif", "image.webp", "doc.PDF"]) {
    for (const type of ["", "application/octet-stream"]) {
      assert.equal(attachable({ name, type }), true, name);
    }
  }
  assert.equal(attachable({ name: "photo.heic", type: "application/octet-stream" }), false);
});

test("a composer is ready only when every chip is uploaded and the model reads each binary kind", () => {
  assert.deepEqual(composerReadiness([], able), { ready: true, problem: null });
  assert.equal(composerReadiness([upload({ status: "uploading" })], able).ready, false);
  assert.equal(composerReadiness([upload({ status: "failed", message: "x", retry: true })], able).ready, false);
  const png = upload({ status: "ready", receipt: receipt({ kind: "image", mediaType: "image/png", textChars: null }) }, "image");
  assert.equal(composerReadiness([png], able).ready, true);
  assert.equal(composerReadiness([png], { images: false, pdf: true }).ready, false);
  assert.deepEqual(chipBlock(png, { images: null, pdf: null }), { type: "capability", kind: "image", supported: null });
  const text = upload({ status: "ready", receipt: receipt() });
  assert.equal(composerReadiness([text], { images: false, pdf: false }).ready, true, "text needs no vision or PDF support");
});

test("an older attachment, a sixth file and too many binary bytes each block the send", () => {
  assert.equal(composerReadiness([{ source: "legacy", id: "0", name: "old.png", kind: "image" }], able).ready, false);
  const six = Array.from({ length: 6 }, () => upload({ status: "ready", receipt: receipt() }));
  assert.deepEqual(composerReadiness(six, able), { ready: false, problem: TOO_MANY_FILES });
  const big = (n: number) => upload({ status: "ready", receipt: receipt({ id: String(n), kind: "pdf", mediaType: "application/pdf", size: 9 * 1_048_576, textChars: null }) }, "pdf");
  assert.equal(composerReadiness([big(1), big(2)], able).ready, false);
});

test("an edit keeps a sent file by its canonical reference and blocks one deleted since", () => {
  const known = { name: "build.log", kind: "text" as const, mediaType: "text/plain", size: 10, textChars: 10, state: "sent" as const };
  const saved = { id: "0", name: "build.log", contentType: "text/plain", status: { type: "complete" }, content: [{ type: "file", data: "/api/files/4ed98ed4-cdbf-4922-a090-aa701c291c4f", mimeType: "text/plain" }] };
  const chip = draftChip(saved, undefined, () => known);
  assert.equal(chip.source, "kept");
  assert.equal(chipBlock(chip, able), null);
  assert.deepEqual(chipBlock(draftChip(saved, undefined, () => ({ ...known, state: "deleted" })), able), { type: "gone", state: "deleted" });
  const inline = { ...saved, content: [{ type: "image", image: "data:image/png;base64,AAAA" }] };
  assert.equal(draftChip(inline, undefined, () => undefined).source, "legacy");
});

test("text chips share the model allowance in chip order", () => {
  const long = upload({ status: "ready", receipt: receipt({ textChars: 240_000 }) });
  const short = upload({ status: "ready", receipt: receipt({ textChars: 1_000 }) });
  const png = upload({ status: "ready", receipt: receipt({ kind: "image", mediaType: "image/png", textChars: null }) }, "image");
  assert.deepEqual(chipAllowances([long, png, short]), [{ included: 100_000, total: 240_000 }, null, { included: 1_000, total: 1_000 }]);
});

test("sizes read in bytes, KB and MB", () => {
  assert.equal(formatSize(512), "512 B");
  assert.equal(formatSize(2048), "2 KB");
  assert.equal(formatSize(5 * 1_048_576), "5.0 MB");
  assert.equal(formatSize(10 * 1_048_576), "10 MB");
});
