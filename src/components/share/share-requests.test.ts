import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { RequestFailure } from "@/lib/request-json";
import { requestLink, requestPreview, requestPublish, requestRevoke } from "./share-requests";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

type Sent = { url: string; method: string | undefined; body: unknown; ifMatch?: string };

function answer(status: number, body?: unknown) {
  const sent: Sent[] = [];
  globalThis.fetch = async (input, init) => {
    const ifMatch = new Headers(init?.headers).get("if-match");
    sent.push({
      url: String(input), method: init?.method,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
      ...(ifMatch === null ? {} : { ifMatch }),
    });
    return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: body === undefined ? {} : { "content-type": "application/json" } });
  };
  return sent;
}

function outcome<T>() {
  const seen: ({ ok: T } | { failed: RequestFailure })[] = [];
  return { seen, handlers: { onOk: (data: T) => { seen.push({ ok: data }); }, onFailed: (failure: RequestFailure) => { seen.push({ failed: failure }); } } };
}

const preview = {
  snapshot: { version: 1, title: "Packing list", messages: [], artifacts: [] },
  leftOut: { files: 1, reasoning: 0, toolDetails: 0 },
  previewHash: "a".repeat(64),
};
const link = {
  chatId: "c1", title: "Packing list", url: "https://orbit.test/s/" + "B".repeat(42) + "A",
  updatedAt: "2026-01-02T03:04:05.000Z", expiresAt: null, expiry: "never", snapshotHash: "a".repeat(64),
};

test("the link is read with a plain GET and may be absent", async () => {
  for (const share of [null, link]) {
    const body = { share, revision: 1 };
    const sent = answer(200, body);
    const { seen, handlers } = outcome();
    await requestLink("chat/1", new AbortController().signal, handlers);
    assert.deepEqual(sent, [{ url: "/api/chats/chat%2F1/share", method: undefined, body: undefined }]);
    assert.deepEqual(seen, [{ ok: body }]);
  }
  answer(200, { share: { ...link, snapshotHash: undefined }, revision: 1 });
  const { seen, handlers } = outcome();
  await requestLink("c1", new AbortController().signal, handlers);
  assert.deepEqual(seen, [{ failed: { kind: "invalid" } }], "a link without the hash of its copy cannot be compared with a preview");
});

test("a preview asks for the selected leaf only", async () => {
  const sent = answer(200, preview);
  const { seen, handlers } = outcome();
  await requestPreview("chat/1", "leaf-1", new AbortController().signal, handlers);
  assert.deepEqual(sent, [{ url: "/api/chats/chat%2F1/share/preview", method: "POST", body: { leafId: "leaf-1" } }]);
  assert.deepEqual(seen, [{ ok: preview }]);
});

test("a preview that does not match the contract fails instead of rendering", async () => {
  answer(200, { ...preview, previewHash: "short" });
  const { seen, handlers } = outcome();
  await requestPreview("c1", "leaf-1", new AbortController().signal, handlers);
  assert.deepEqual(seen, [{ failed: { kind: "invalid" } }]);
});

test("a publish sends the reviewed hash and revision, and a 409 reaches onFailed", async () => {
  const sent = answer(409, { error: "Preview changed", ...preview });
  const { seen, handlers } = outcome();
  await requestPublish("c1", { leafId: "leaf-1", expiry: "7d", previewHash: "a".repeat(64), revision: 7 }, new AbortController().signal, handlers);
  assert.deepEqual(sent, [{ url: "/api/chats/c1/share", method: "PUT", ifMatch: '"7"', body: { leafId: "leaf-1", expiry: "7d", previewHash: "a".repeat(64) } }]);
  assert.deepEqual(seen, [{ failed: { kind: "http", status: 409, error: "Preview changed" } }]);
});

test("a revoke succeeds on an empty 204 and fails on anything else", async () => {
  const sent = answer(204);
  const done = outcome();
  await requestRevoke("c1", 7, new AbortController().signal, done.handlers);
  assert.deepEqual(sent, [{ url: "/api/chats/c1/share", method: "DELETE", body: undefined, ifMatch: '"7"' }]);
  assert.deepEqual(done.seen, [{ ok: undefined }]);

  answer(404, { error: "Not found" });
  const missing = outcome();
  await requestRevoke("c1", 7, new AbortController().signal, missing.handlers);
  assert.deepEqual(missing.seen, [{ failed: { kind: "http", status: 404, error: "Not found" } }]);
});
