import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { PendingAttachment } from "@assistant-ui/react";
import { eventually } from "@/lib/eventually.mjs";
import { createUploadAdapter } from "./upload-adapter";

type Call = { url: URL; method: string; signal: AbortSignal | undefined; answer: (status: number, body?: unknown) => void };

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// Each request waits until the test answers it, so the test sees what is in flight at once.
function holdFetch() {
  const calls: Call[] = [];
  globalThis.fetch = ((input: string | URL, init: RequestInit = {}) => new Promise<Response>((resolve, reject) => {
    const signal = init.signal ?? undefined;
    signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    calls.push({
      url: new URL(String(input), "http://orbit.test"),
      method: init.method ?? "GET",
      signal,
      answer: (status, body) => resolve(new Response(body === undefined ? null : JSON.stringify(body), { status })),
    });
  })) as typeof fetch;
  return calls;
}

const receipt = (id: string, name: string) => ({ id, name, kind: "text", mediaType: "text/plain", size: 4, textChars: 4 });

/** Drains one add() the way the composer does, keeping every state it yields. */
function drain(generator: AsyncGenerator<PendingAttachment, void>) {
  const seen: PendingAttachment[] = [];
  const done = (async () => {
    for await (const attachment of generator) seen.push(attachment);
  })();
  return { seen, done };
}

const file = (name: string) => new File(["text"], name, { type: "text/plain" });
const open = (calls: Call[]) => calls.filter((call) => call.method === "POST" && !call.signal?.aborted);

test("at most three uploads are in flight, and the rest wait their turn", async () => {
  const calls = holdFetch();
  const adapter = createUploadAdapter({ onSent: () => {} });
  const adds = ["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"].map((name) => drain(adapter.add({ file: file(name) }) as AsyncGenerator<PendingAttachment, void>));
  await eventually(() => calls.length, (n) => n === 3, { timeoutMs: 1000, what: "three uploads" });
  assert.equal(calls.length, 3);
  calls[0]!.answer(201, receipt("11111111-1111-4111-8111-111111111111", "a.txt"));
  await eventually(() => calls.length, (n) => n === 4, { timeoutMs: 1000, what: "the fourth upload" });
  for (const call of calls.slice(1)) call.answer(201, receipt(crypto.randomUUID(), call.url.searchParams.get("name")!));
  await eventually(() => calls.length, (n) => n === 5, { timeoutMs: 1000, what: "the fifth upload" });
  calls[4]!.answer(201, receipt(crypto.randomUUID(), "e.txt"));
  await Promise.all(adds.map((add) => add.done));
  assert.ok(adds.every((add) => add.seen.at(-1)?.status.type === "requires-action"));
});

test("Retry sends the same upload key again and a send carries the canonical reference", async () => {
  const calls = holdFetch();
  const sent: string[] = [];
  const adapter = createUploadAdapter({ onSent: (r) => sent.push(r.id) });
  const add = drain(adapter.add({ file: file("retry.txt") }) as AsyncGenerator<PendingAttachment, void>);
  await eventually(() => calls.length, (n) => n === 1, { timeoutMs: 1000, what: "first upload" });
  calls[0]!.answer(503, { error: "Storage temporarily unavailable." });
  await eventually(() => add.seen.at(-1)?.status.type, (type) => type === "incomplete", { timeoutMs: 1000, what: "failed chip" });
  const id = add.seen[0]!.id;
  assert.deepEqual(adapter.chip(id), { status: "failed", message: "Storage temporarily unavailable.", retry: true });
  adapter.retry(id);
  await eventually(() => calls.length, (n) => n === 2, { timeoutMs: 1000, what: "retried upload" });
  assert.equal(calls[1]!.url.searchParams.get("uploadKey"), calls[0]!.url.searchParams.get("uploadKey"));
  assert.equal(calls[0]!.url.searchParams.get("uploadKey"), id);
  const fileId = "cc79c086-0ce0-4af1-8888-27163d997d27";
  calls[1]!.answer(200, receipt(fileId, "retry.txt"));
  await add.done;
  assert.ok(add.seen.every((attachment) => attachment.id === id), "every yield keeps the chip id");
  const complete = await adapter.send(add.seen.at(-1)!);
  assert.deepEqual(complete.content, [{ type: "file", sourceType: "id", data: `/api/files/${fileId}`, mimeType: "text/plain", filename: "retry.txt" }]);
  assert.deepEqual(sent, [fileId]);
});

test("removing an upload aborts it, and a removed ready chip deletes only a pending file", async () => {
  const calls = holdFetch();
  const adapter = createUploadAdapter({ onSent: () => {} });
  const busy = drain(adapter.add({ file: file("busy.txt") }) as AsyncGenerator<PendingAttachment, void>);
  await eventually(() => calls.length, (n) => n === 1, { timeoutMs: 1000, what: "upload" });
  await adapter.remove(busy.seen[0]!);
  await busy.done;
  assert.equal(calls[0]!.signal?.aborted, true);
  assert.equal(adapter.chip(busy.seen[0]!.id), undefined);
  await assert.rejects(adapter.send(busy.seen[0]!), "a removed chip cannot be sent");

  const ready = drain(adapter.add({ file: file("ready.txt") }) as AsyncGenerator<PendingAttachment, void>);
  await eventually(() => open(calls).length, (n) => n === 1, { timeoutMs: 1000, what: "second upload" });
  const fileId = "4ed98ed4-cdbf-4922-a090-aa701c291c4f";
  open(calls)[0]!.answer(201, receipt(fileId, "ready.txt"));
  await ready.done;
  await adapter.remove(ready.seen.at(-1)!);
  const removal = await eventually(() => calls.find((call) => call.method === "DELETE"), Boolean, { timeoutMs: 1000, what: "pending delete" });
  assert.equal(`${removal!.url.pathname}${removal!.url.search}`, `/api/files/${fileId}?if=pending`);
  removal!.answer(409, { error: "This file is part of a sent message." });
  assert.equal(adapter.notice(), null, "a file a send already claimed needs no notice");
});

test("a failed removal leaves one notice", async () => {
  const calls = holdFetch();
  const adapter = createUploadAdapter({ onSent: () => {} });
  const add = drain(adapter.add({ file: file("keep.txt") }) as AsyncGenerator<PendingAttachment, void>);
  await eventually(() => calls.length, (n) => n === 1, { timeoutMs: 1000, what: "upload" });
  calls[0]!.answer(201, receipt("4ed98ed4-cdbf-4922-a090-aa701c291c4f", "keep.txt"));
  await add.done;
  await adapter.remove(add.seen.at(-1)!);
  const removal = await eventually(() => calls.find((call) => call.method === "DELETE"), Boolean, { timeoutMs: 1000, what: "pending delete" });
  removal!.answer(503, { error: "busy" });
  await eventually(() => adapter.notice(), Boolean, { timeoutMs: 1000, what: "notice" });
  assert.equal(adapter.notice(), "Could not remove keep.txt");
});

test("a clipboard image with no name leaves the name to the server, and the chip takes the receipt's", async () => {
  const calls = holdFetch();
  const adapter = createUploadAdapter({ onSent: () => {} });
  const add = drain(adapter.add({ file: new File([Uint8Array.of(0x89, 0x50)], "", { type: "image/png" }) }) as AsyncGenerator<PendingAttachment, void>);
  await eventually(() => calls.length, (n) => n === 1, { timeoutMs: 1000, what: "the upload" });
  assert.equal(calls[0]!.url.searchParams.get("name"), "", "the server picks a name with the sniffed extension");
  calls[0]!.answer(201, { id: "22222222-2222-4222-8222-222222222222", name: "image.png", kind: "image", mediaType: "image/png", size: 2, textChars: null });
  await add.done;
  assert.equal(add.seen.at(-1)?.name, "image.png");
});

test("a file put back in the composer after a refused send is removed through the adapter and deletes its pending upload", async () => {
  const calls = holdFetch();
  const adapter = createUploadAdapter({ onSent: () => {} });
  const add = drain(adapter.add({ file: file("refused.txt") }) as AsyncGenerator<PendingAttachment, void>);
  await eventually(() => calls.length, (n) => n === 1, { timeoutMs: 1000, what: "upload" });
  const fileId = "9a4a3b68-c3d0-4cb8-a1d4-3e9b6c3d2f10";
  calls[0]!.answer(201, receipt(fileId, "refused.txt"));
  await add.done;
  const sent = await adapter.send(add.seen.at(-1)!);
  assert.equal(sent.status.type, "complete", "the SDK skips adapter.remove for a completed attachment");

  const restored = adapter.restore(fileId);
  assert.ok(restored, "the adapter knows the file it sent");
  const again = drain(adapter.add({ file: restored }) as AsyncGenerator<PendingAttachment, void>);
  await again.done;
  assert.equal(calls.filter((call) => call.method === "POST").length, 1, "restoring uploads nothing");
  const pending = again.seen.at(-1)!;
  assert.equal(pending.status.type, "requires-action");
  assert.equal(pending.name, "refused.txt");

  await adapter.remove(pending);
  const removal = await eventually(() => calls.find((call) => call.method === "DELETE"), Boolean, { timeoutMs: 1000, what: "pending delete" });
  assert.equal(`${removal!.url.pathname}${removal!.url.search}`, `/api/files/${fileId}?if=pending`);
});

test("a restored file sends again with its canonical reference, and an unknown file is not restored", async () => {
  const calls = holdFetch();
  const adapter = createUploadAdapter({ onSent: () => {} });
  const add = drain(adapter.add({ file: file("again.txt") }) as AsyncGenerator<PendingAttachment, void>);
  await eventually(() => calls.length, (n) => n === 1, { timeoutMs: 1000, what: "upload" });
  const fileId = "0f8c2b9e-6d51-4a8e-9d7c-1a2b3c4d5e6f";
  calls[0]!.answer(201, receipt(fileId, "again.txt"));
  await add.done;
  await adapter.send(add.seen.at(-1)!);
  const again = drain(adapter.add({ file: adapter.restore(fileId)! }) as AsyncGenerator<PendingAttachment, void>);
  await again.done;
  const complete = await adapter.send(again.seen.at(-1)!);
  assert.deepEqual(complete.content, [{ type: "file", sourceType: "id", data: `/api/files/${fileId}`, mimeType: "text/plain", filename: "again.txt" }]);
  assert.equal(adapter.restore("5f1b6a44-0000-4000-8000-000000000000"), null);
});
