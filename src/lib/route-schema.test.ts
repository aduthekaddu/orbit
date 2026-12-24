import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import test from "node:test";
import { LIMITS, r, readJsonBody } from "./route-schema";

const FIX = 'Build route schemas from `r` in "@/lib/route-schema": `r.text(max)` for a string and `r.list(item, max)` for an array. A limit goes in LIMITS.';
const routes = globSync("src/app/api/**/route.ts").sort();

// A route that takes input through one of these must parse it with a schema built from `r`.
const readsInput = /\.(?:json|text|formData|arrayBuffer|blob)\(\)|\bsearchParams\b|\bcontext\.params\b/;
const importsZod = /from\s+["']zod(?:\/[^"']*)?["']|require\(\s*["']zod/;
const importsRouteSchema = /from\s+["']@\/lib\/route-schema["']/;

test("the route walk finds the routes", () => {
  assert.ok(routes.length >= 10, `found ${routes.length} routes under src/app/api`);
});

test("no route imports zod directly, because zod builds a string with no limit", () => {
  const offenders = routes.filter((file) => importsZod.test(readFileSync(file, "utf8")));
  assert.deepEqual(offenders, [], `These routes import zod. ${FIX}`);
});

test("every route that reads a body, a query or a path parameter parses it with a schema built from `r`", () => {
  const offenders = routes.filter((file) => {
    const source = readFileSync(file, "utf8");
    return readsInput.test(source) && !importsRouteSchema.test(source);
  });
  assert.deepEqual(offenders, [], `These routes read request input and have no bounded schema. ${FIX}`);
});

test("`r` builds no string, array or unchecked value without a limit", () => {
  const unbounded = ["string", "array", "unknown", "any", "record", "custom", "json", "coerce", "templateLiteral", "stringbool"];
  assert.deepEqual(Object.keys(r).filter((name) => unbounded.includes(name)), [], "`r` exposes a way to build an unbounded value");
  assert.throws(() => r.text(10).parse("a".repeat(11)), /too_big|Too big|<=10/);
  assert.throws(() => r.list(r.text(1), 2).parse(["a", "b", "c"]), /too_big|Too big|<=2/);
});

test("a route that takes stored history caps the body before it parses it", () => {
  const offenders = routes.filter((file) => {
    const source = readFileSync(file, "utf8");
    return /\br\.history\b/.test(source) && !/\breadJsonBody\(\s*\w+,\s*LIMITS\.requestBytes\s*\)/.test(source);
  });
  assert.deepEqual(offenders, [], "These routes use `r.history`, whose limit is the request size cap. Read the body with `readJsonBody(request, LIMITS.requestBytes)` first.");
});

test("a history string or list is bounded by the request size cap", () => {
  assert.throws(() => r.history.text().parse("a".repeat(LIMITS.requestBytes + 1)), /too_big|Too big|<=/);
  assert.equal(r.history.text().parse("a".repeat(LIMITS.requestBytes)).length, LIMITS.requestBytes);
});

test("readJsonBody stops at the cap, with or without a content-length header", async () => {
  const body = JSON.stringify({ text: "a".repeat(100) });
  const sized = (text: string, headers: Record<string, string> = {}) => new Request("http://orbit.test/x", { method: "POST", headers, body: text });
  assert.deepEqual(await readJsonBody(sized(body), 1000), { ok: true, json: { text: "a".repeat(100) } });
  assert.deepEqual(await readJsonBody(sized(body), 50), { ok: false, reason: "too-large" });
  assert.deepEqual(await readJsonBody(sized("{}", { "content-length": "999999" }), 50), { ok: false, reason: "too-large" });
  assert.deepEqual(await readJsonBody(sized("{not json"), 1000), { ok: false, reason: "invalid" });
  assert.deepEqual(await readJsonBody(new Request("http://orbit.test/x", { method: "POST" }), 1000), { ok: false, reason: "invalid" });
});

function streamedRequest(body: ReadableStream<Uint8Array>) {
  const init: RequestInit & { duplex: "half" } = { method: "POST", body, duplex: "half" };
  return new Request("http://orbit.test/x", init);
}

test("readJsonBody matches Request.json for a split UTF-8 BOM and multibyte text at the byte cap", async () => {
  const bytes = new TextEncoder().encode('\uFEFF{"text":"雪\uFEFF"}');
  const request = streamedRequest(new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }));
  const json = await new Request(request.url, { method: "POST", body: bytes }).json();
  assert.deepEqual(await readJsonBody(request, bytes.byteLength), { ok: true, json });
  assert.equal(request.body?.locked, false);
  const over = new Request(request.url, { method: "POST", body: bytes });
  assert.deepEqual(await readJsonBody(over, bytes.byteLength - 1), { ok: false, reason: "too-large" });
});

test("readJsonBody follows Request.json for repeated marks and invalid UTF-8 inside a string", async () => {
  const encoder = new TextEncoder();
  for (const bytes of [encoder.encode("\uFEFF\uFEFF{}"), encoder.encode("\uFEFF\uFEFF\uFEFF{}"), Uint8Array.of(34, 255, 34)]) {
    const request = new Request("http://orbit.test/x", { method: "POST", body: bytes });
    const expected = await request.clone().json().then(
      (json) => ({ ok: true, json }),
      () => ({ ok: false, reason: "invalid" }),
    );
    assert.deepEqual(await readJsonBody(request, bytes.byteLength), expected);
  }
});

test("readJsonBody rejects a stream that fails after a complete JSON value", async () => {
  const request = streamedRequest(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode("{}")); },
    pull(controller) { controller.error(new Error("upload interrupted")); },
  }, { highWaterMark: 0 }));
  assert.deepEqual(await readJsonBody(request, 2), { ok: false, reason: "invalid" });
  assert.equal(request.body?.locked, false);
});

test("readJsonBody still reports too-large when cancellation rejects", async () => {
  let cancelled = false;
  const request = streamedRequest(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode("{}")); },
    cancel() {
      cancelled = true;
      return Promise.reject(new Error("cancel failed"));
    },
  }));
  assert.deepEqual(await readJsonBody(request, 1), { ok: false, reason: "too-large" });
  assert.equal(cancelled, true);
  assert.equal(request.body?.locked, false);
});

test("required text rejects a blank or whitespace-only string and keeps a real one within the limit", () => {
  assert.equal(r.requiredText(10).parse("  hello  "), "hello");
  assert.throws(() => r.requiredText(10).parse(""), /too_small|Too small|>=1/);
  assert.throws(() => r.requiredText(10).parse("   "), /too_small|Too small|>=1/);
  assert.throws(() => r.requiredText(10).parse("a".repeat(11)), /too_big|Too big|<=10/);
});

test("the message text PATCH rejects blank text with requiredText", () => {
  const source = readFileSync("src/app/api/chats/[id]/messages/[messageId]/route.ts", "utf8");
  assert.match(source, /text:\s*r\.requiredText\(LIMITS\.assistantText\)/);
});
