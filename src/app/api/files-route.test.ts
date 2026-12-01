import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { after, before } from "node:test";
import { digest, filePart, pdf, raster } from "../../../scripts/qa/files-fixtures.mjs";
import { removeMember } from "@/lib/admin-users";
import { LOCAL_AUTH_URL } from "@/lib/auth-origins";
import { createTestAccount, createTwoAccounts } from "@/lib/auth-test-helpers";
import { Redactor } from "@/lib/chat-errors";
import { getDb } from "@/lib/db";
import { eventually } from "@/lib/eventually.mjs";
import { beginTurn, deleteChat } from "@/lib/messages";
import { createUploadAdapter } from "@/components/files/upload-adapter";

type Handler = (request: Request, context: { params: Promise<{ id: string }> }) => Promise<Response> | Response;
type Receipt = { id: string; name: string; kind: string; mediaType: string; size: number; textChars?: number | null };
const mib = 1024 * 1024;
const filesDir = path.join(process.env.ORBIT_DATA_DIR!, "files");
const handlers = new Map<string, Handler>();
let accounts: Awaited<ReturnType<typeof createTwoAccounts>>;

before(async () => {
  for (const [relative, methods] of [
    ["files", ["POST"]],
    ["files/[id]", ["GET", "DELETE"]],
  ] as const) {
    const source = path.resolve("src/app/api", relative, "route.ts");
    if (!fs.existsSync(source)) continue;
    const route: Record<string, unknown> = await import(source);
    for (const method of methods) {
      if (typeof route[method] === "function") handlers.set(`${method} ${relative}`, route[method] as Handler);
    }
  }
  accounts = await createTwoAccounts();
});

after(() => getDb().$client.close());

function send(method: string, id: string, query: URLSearchParams, cookie?: string, options: RequestInit = {}) {
  const relative = id ? "files/[id]" : "files";
  const handler = handlers.get(`${method} ${relative}`);
  assert.ok(handler, `expected ${method} /api/${relative} to handle the request`);
  const url = new URL(id ? `/api/files/${id}` : "/api/files", LOCAL_AUTH_URL);
  url.search = query.toString();
  const headers = new Headers(options.headers);
  headers.set("origin", LOCAL_AUTH_URL);
  if (cookie) headers.set("cookie", cookie);
  const init: RequestInit & { duplex: "half" } = { ...options, method, headers, duplex: "half" };
  return handler(new Request(url, init), { params: Promise.resolve({ id }) });
}

function upload(name: string, bytes: Uint8Array | ReadableStream<Uint8Array>, options: RequestInit & { key?: string; cookie?: string } = {}) {
  const { key = crypto.randomUUID(), cookie = accounts.admin.cookie, headers, ...request } = options;
  const raw = bytes instanceof ReadableStream ? bytes : Uint8Array.from(bytes);
  return send("POST", "", new URLSearchParams({ name, uploadKey: key }), cookie, {
    ...request,
    body: raw,
    headers: headers ?? { "content-type": "application/octet-stream" },
  });
}

async function created(response: Awaited<ReturnType<typeof upload>>, label: string) {
  assert.equal(response.status, 201, label);
  const receipt = await response.json() as Receipt;
  assert.match(receipt.id, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  return receipt;
}

function privateFiles() {
  if (!fs.existsSync(filesDir)) return [];
  return fs.readdirSync(filesDir, { recursive: true, encoding: "utf8", withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name)).sort();
}

function chunks(...pieces: Uint8Array[]) {
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const piece = pieces.shift();
      if (piece) controller.enqueue(piece);
      else controller.close();
    },
  });
}

test("file uploads sniff raster and PDF bytes, and download the original privately", async (t) => {
  for (const [extension, mediaType, bytes] of [
    ["png", "image/png", raster.png],
    ["jpeg", "image/jpeg", raster.jpeg],
    ["gif", "image/gif", raster.gif],
    ["webp", "image/webp", raster.webp],
    ["pdf", "application/pdf", pdf],
  ] as const) {
    await t.test(extension, async () => {
      const file = await created(await upload(`sample.${extension}`, chunks(bytes.subarray(0, 3), bytes.subarray(3))), "a sniffed file gets a receipt");
      assert.equal(file.name, `sample.${extension}`);
      assert.equal(file.mediaType, mediaType);
      assert.equal(file.size, bytes.length);
      const downloaded = await send("GET", file.id, new URLSearchParams(), accounts.admin.cookie);
      assert.equal(downloaded.status, 200);
      assert.match(downloaded.headers.get("content-disposition") ?? "", /^attachment\b/i);
      assert.match(downloaded.headers.get("cache-control") ?? "", /^(?=.*private)(?=.*no-store)/);
      assert.equal(downloaded.headers.get("x-content-type-options"), "nosniff");
      assert.match(downloaded.headers.get("content-security-policy") ?? "", /default-src 'none'.*sandbox/);
      assert.equal(digest(Buffer.from(await downloaded.arrayBuffer())), digest(bytes));
      const stored = privateFiles().filter((entry) => path.basename(entry) === digest(bytes));
      assert.equal(stored.length, 1, "exactly one complete blob was published");
      assert.equal(fs.statSync(stored[0]).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.dirname(stored[0])).mode & 0o777, 0o700);
      if (extension === "png") {
        const preview = await send("GET", file.id, new URLSearchParams({ preview: "1" }), accounts.admin.cookie);
        assert.equal(preview.status, 200);
        assert.match(preview.headers.get("content-disposition") ?? "", /^inline\b/i);
        assert.equal(digest(Buffer.from(await preview.arrayBuffer())), digest(bytes));
      }
    });
  }
});

test("split UTF-8 counts code points and SVG downloads as ordinary text", async () => {
  const bytes = Buffer.from("<svg>é🪐</svg>");
  const file = await created(await upload("sample.SVG", chunks(bytes.subarray(0, 6), bytes.subarray(6, 9), bytes.subarray(9)), {
    headers: { "content-type": "image/svg+xml" },
  }), "split UTF-8 SVG is admitted as text");
  assert.equal(file.kind, "text");
  assert.equal(file.textChars, Array.from(bytes.toString()).length);
  assert.equal(file.mediaType, "text/plain");
  const response = await send("GET", file.id, new URLSearchParams({ preview: "1" }), accounts.admin.cookie);
  assert.ok(!/^inline\b/i.test(response.headers.get("content-disposition") ?? ""), "SVG is never inline");
  await response.body?.cancel();
});

test("empty, fake, invalid UTF-8, NUL and dishonest lengths leave no files", async (t) => {
  for (const [name, bytes, status, declared] of [
    ["empty.txt", Buffer.alloc(0), 400, undefined],
    ["fake.png", Buffer.from("ordinary text"), 415, undefined],
    ["invalid.txt", Buffer.from([0xc0, 0x80]), 415, undefined],
    ["nul.txt", Buffer.from([0x61, 0, 0x62]), 415, undefined],
    ["mismatch.txt", Buffer.from("longer"), 400, "2"],
    ["declared.pdf", pdf, 413, String(10 * mib + 1)],
  ] as const) {
    await t.test(name, async () => {
      const before = privateFiles();
      const response = await upload(name, chunks(bytes), { headers: declared ? { "content-length": declared } : undefined });
      assert.equal(response.status, status);
      await response.body?.cancel();
      assert.deepEqual(privateFiles(), before, "rejected upload left no temporary or published file");
    });
  }
});

test("streaming counts exact and limit-plus-one bytes for each admitted kind", async (t) => {
  for (const [name, cap, prefix] of [
    ["limit.txt", mib, Buffer.from("a")],
    ["limit.png", 5 * mib, raster.png],
    ["limit.pdf", 10 * mib, pdf],
  ] as const) {
    await t.test(name, async () => {
      const exact = await created(await upload(name, chunks(prefix, Buffer.alloc(cap - prefix.length, 0x61))), "an exact-limit upload gets a complete receipt");
      assert.equal(exact.size, cap);
      const before = privateFiles();
      const excess = await upload(name, chunks(prefix, Buffer.alloc(cap - prefix.length, 0x61), Buffer.from("b")));
      assert.equal(excess.status, 413, "the extra streamed byte is refused");
      await excess.body?.cancel();
      assert.deepEqual(privateFiles(), before);
    });
  }
});

test("a concurrent same-key retry returns one receipt and rejects other names or bytes", async () => {
  const key = crypto.randomUUID();
  const bytes = Buffer.from("same-key fixture");
  const before = privateFiles().length;
  const results = await Promise.all([upload("same.txt", bytes, { key }), upload("same.txt", bytes, { key })]);
  assert.deepEqual(results.map((response) => response.status).sort(), [200, 201]);
  const [one, two] = await Promise.all(results.map((response) => response.json()));
  assert.deepEqual(one, two);
  assert.equal(privateFiles().length, before + 1);
  for (const [name, input] of [["different.txt", bytes], ["same.txt", Buffer.from("different bytes")]] as const) {
    const conflict = await upload(name, input, { key });
    assert.equal(conflict.status, 409);
    await conflict.body?.cancel();
  }
  assert.equal(privateFiles().length, before + 1);
});

test("concurrent uploads charge the logical quota even when bytes match", async (t) => {
  const { cookie } = await createTestAccount({ role: "member", name: "Quota fixture", email: "files-quota@orbit.test" });
  const saved = process.env.ORBIT_FILES_MAX_MB;
  process.env.ORBIT_FILES_MAX_MB = "1";
  t.after(() => {
    if (saved === undefined) delete process.env.ORBIT_FILES_MAX_MB;
    else process.env.ORBIT_FILES_MAX_MB = saved;
  });
  const bytes = Buffer.alloc(600 * 1024, 0x71);
  const before = privateFiles().length;
  const results = await Promise.all([upload("one.txt", bytes, { cookie }), upload("two.txt", bytes, { cookie })]);
  assert.deepEqual(results.map((response) => response.status).sort(), [201, 409]);
  await Promise.all(results.map((response) => response.body?.cancel()));
  assert.equal(privateFiles().length, before + 1);
});

test("a file a refused send gave back to the composer stops counting against storage when the user removes it", async (t) => {
  const { cookie } = await createTestAccount({ role: "member", name: "Restored fixture", email: "files-restored@orbit.test" });
  const saved = process.env.ORBIT_FILES_MAX_MB;
  process.env.ORBIT_FILES_MAX_MB = "1";
  const realFetch = globalThis.fetch;
  // The browser adapter talks to the real file routes as this member.
  globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), LOCAL_AUTH_URL);
    const method = init.method ?? "GET";
    const id = url.pathname.slice("/api/files".length + 1);
    const headers = new Headers(init.headers);
    if (init.body instanceof Blob && init.body.type) headers.set("content-type", init.body.type);
    return send(method, id, url.searchParams, cookie, { body: init.body, headers, signal: init.signal });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
    if (saved === undefined) delete process.env.ORBIT_FILES_MAX_MB;
    else process.env.ORBIT_FILES_MAX_MB = saved;
  });

  const adapter = createUploadAdapter({ onSent: () => {} });
  const settle = async (generator: AsyncGenerator<{ id: string; status: { type: string } }, void>) => {
    let last: { id: string; status: { type: string } } | undefined;
    for await (const attachment of generator) last = attachment;
    return last!;
  };
  const big = new File([Buffer.alloc(600 * 1024, 0x71)], "refused.txt", { type: "text/plain" });
  const pending = await settle(adapter.add({ file: big }) as never);
  assert.equal(pending.status.type, "requires-action");
  const complete = await adapter.send(pending as never);
  const fileId = String(complete.content[0] && "data" in complete.content[0] ? complete.content[0].data : "").replace("/api/files/", "");
  const restored = adapter.restore(fileId);
  assert.ok(restored, "the refused message's file can go back to the composer");
  const back = await settle(adapter.add({ file: restored }) as never);

  const room = () => upload("probe.txt", Buffer.alloc(600 * 1024, 0x72), { cookie });
  const full = await room();
  assert.equal(full.status, 409, "the restored file still counts while it sits in the composer");
  await full.body?.cancel();

  await adapter.remove(back as never);
  const freed = await eventually(async () => {
    const response = await room();
    await response.body?.cancel();
    return response.status;
  }, (status) => status === 201, { timeoutMs: 5_000, what: "the removed file's quota to come back" });
  assert.equal(freed, 201);
});

test("an interrupted stream leaves no receipt, charge, or partial file", { timeout: 10_000 }, async () => {
  assert.ok(handlers.has("POST files"), "expected POST /api/files to handle an abortable upload");
  const before = privateFiles();
  const key = crypto.randomUUID();
  const abort = new AbortController();
  let entered = false;
  const bytes = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!entered) {
        entered = true;
        controller.enqueue(Buffer.from("interrupted fixture"));
      }
      return new Promise(() => {});
    },
  }, { highWaterMark: 0 });
  const result = Promise.resolve(upload("abort.txt", bytes, { key, signal: abort.signal }))
    .then((response) => response.status, (error: unknown) => {
      if (error instanceof Error && error.name === "AbortError") return null;
      throw error;
    });
  try {
    await eventually(() => entered, Boolean, { timeoutMs: 3000, what: "the handler to start reading the upload" });
  } finally {
    abort.abort();
    const status = await result;
    assert.ok(status === null || status >= 400, "an aborted upload did not return a receipt");
  }
  assert.deepEqual(privateFiles(), before);
  await created(await upload("abort.txt", Buffer.from("replacement"), { key }), "the interrupted upload did not consume its key");
});

test("a temporary disk failure gets 503 and leaves the upload key available", async () => {
  const backup = filesDir + ".test-backup";
  const existed = fs.existsSync(filesDir);
  if (existed) fs.renameSync(filesDir, backup);
  fs.writeFileSync(filesDir, "non-directory fixture");
  const key = crypto.randomUUID();
  const bytes = Buffer.from("disk failure fixture");
  try {
    const response = await upload("disk.txt", bytes, { key });
    assert.equal(response.status, 503);
    await response.body?.cancel();
    assert.equal(fs.readFileSync(filesDir, "utf8"), "non-directory fixture");
  } finally {
    fs.unlinkSync(filesDir);
    if (existed) fs.renameSync(backup, filesDir);
  }
  await created(await upload("disk.txt", bytes, { key }), "disk failure did not consume the upload key");
});

test("pending deletes reclaim only the last live owner reference", async () => {
  const { admin, member } = accounts;
  const bytes = Buffer.from("identical bytes for two owners");
  const sha = digest(bytes);
  const a1 = await created(await upload("first.txt", bytes), "first owner gets a pending receipt");
  const a2 = await created(await upload("second.txt", bytes), "same owner can keep a second live reference");
  const b = await created(await upload("foreign.txt", bytes, { cookie: member.cookie }), "second owner gets an independent receipt");
  const copies = () => privateFiles().filter((entry) => path.basename(entry) === sha).length;
  assert.equal(copies(), 2);
  for (const [id, remaining] of [[a1.id, 2], [a2.id, 1]] as const) {
    const response = await send("DELETE", id, new URLSearchParams({ if: "pending" }), admin.cookie);
    assert.ok(response.ok, "owner can remove a pending upload");
    await response.body?.cancel();
    assert.equal(copies(), remaining);
  }
  const intact = await send("GET", b.id, new URLSearchParams(), member.cookie);
  assert.equal(intact.status, 200);
  assert.equal(digest(Buffer.from(await intact.arrayBuffer())), sha);
});

test("an owner download racing deletion is either complete or unavailable", async () => {
  const { cookie } = accounts.admin;
  const bytes = Buffer.from("download race fixture");
  const file = await created(await upload("read-race.txt", bytes), "the race starts with a complete pending upload");
  const [download, removed] = await Promise.all([
    send("GET", file.id, new URLSearchParams(), cookie),
    send("DELETE", file.id, new URLSearchParams({ if: "pending" }), cookie),
  ]);
  assert.ok(removed.ok);
  await removed.body?.cancel();
  if (download.status === 200) {
    assert.equal(digest(Buffer.from(await download.arrayBuffer())), digest(bytes));
  } else {
    assert.equal(download.status, 404);
    await download.body?.cancel();
  }
  const later = await send("GET", file.id, new URLSearchParams(), cookie);
  assert.equal(later.status, 404);
  await later.body?.cancel();
});

test("committed chat and member deletes reclaim the right blobs and keep another owner's copy", async () => {
  const { admin } = accounts;
  const { cookie, viewer } = await createTestAccount({ role: "member", name: "Removal fixture", email: "files-removal@orbit.test" });
  const sentBytes = Buffer.from("sent disposal fixture");
  const pendingBytes = Buffer.from("pending disposal fixture");
  const a = await created(await upload("admin-kept.txt", sentBytes), "admin has an independent blob");
  const b = await created(await upload("member-sent.txt", sentBytes, { cookie }), "member has the same bytes");
  const pending = await created(await upload("member-pending.txt", pendingBytes, { cookie }), "the member has a separate pending upload");
  const chat = crypto.randomUUID();
  const turn = beginTurn(chat, viewer.id, [{ id: crypto.randomUUID(), role: "user", parts: [filePart(b.id, b.name, b.mediaType)] }], new Redactor(null), "submit-message");
  assert.ok(turn.ok);
  assert.equal(deleteChat(chat, viewer.id), true);
  const copies = (bytes: Uint8Array) => privateFiles().filter((entry) => path.basename(entry) === digest(bytes)).length;
  await eventually(() => copies(sentBytes), (count) => count === 1, { timeoutMs: 3000, what: "the chat to reclaim only the member's sent blob" });
  assert.equal(copies(pendingBytes), 1);
  assert.deepEqual(await removeMember(viewer.id), { ok: true });
  await eventually(() => copies(pendingBytes), (count) => count === 0, { timeoutMs: 3000, what: "member removal to reclaim the unattached blob" });
  assert.equal(getDb().$client.prepare("SELECT count(*) FROM attachments WHERE id IN (?, ?)").pluck().get(b.id, pending.id), 0);
  const intact = await send("GET", a.id, new URLSearchParams(), admin.cookie);
  assert.equal(intact.status, 200);
  assert.equal(digest(Buffer.from(await intact.arrayBuffer())), digest(sentBytes));
});

test("two sweeps converge after an orphaned publish and leave an active upload alone", { timeout: 10_000 }, async () => {
  const source = path.resolve("src/lib/files/sweep.ts");
  assert.ok(fs.existsSync(source), "the attachment sweeper is missing");
  const { sweepFiles } = await import(source) as { sweepFiles: (options: { now: number }) => unknown };
  const now = Date.now();
  const expired = now - 25 * 60 * 60 * 1000;
  const liveBytes = Buffer.from("live sweep fixture");
  const oldBytes = Buffer.from("expired sweep fixture");
  const { cookie } = accounts.admin;
  const live = await created(await upload("live.txt", liveBytes), "fresh receipt exists");
  const old = await created(await upload("old.txt", oldBytes), "expired receipt can be seeded");
  getDb().$client.prepare("UPDATE attachments SET created_at = ? WHERE id = ?").run(expired, old.id);
  const livePath = privateFiles().find((entry) => path.basename(entry) === digest(liveBytes));
  assert.ok(livePath);
  const orphanBytes = Buffer.from("published before the simulated crash");
  const orphan = path.join(path.dirname(livePath), digest(orphanBytes));
  fs.writeFileSync(orphan, orphanBytes, { flag: "wx", mode: 0o600 });
  fs.utimesSync(orphan, new Date(expired), new Date(expired));

  const before = privateFiles();
  let finish!: () => void;
  const part = Buffer.from("active upload sweep fixture");
  const bytes = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(part);
      finish = () => controller.close();
    },
  });
  const active = Promise.resolve(upload("active.txt", bytes));
  try {
    const temp = await eventually(() => privateFiles().find((entry) => !before.includes(entry)), Boolean, {
      timeoutMs: 3000, what: "the streaming upload's private temporary file to appear",
    });
    assert.ok(temp);
    fs.utimesSync(temp, new Date(expired), new Date(expired));
    await sweepFiles({ now });
    await sweepFiles({ now });
    assert.ok(fs.existsSync(temp), "even an old-looking active temp survives both sweeps");
    assert.ok(fs.existsSync(livePath));
    assert.equal(fs.existsSync(orphan), false);
    assert.equal(privateFiles().some((entry) => path.basename(entry) === digest(oldBytes)), false);
    const retained = await send("GET", live.id, new URLSearchParams(), cookie);
    assert.equal(retained.status, 200);
    assert.equal(digest(Buffer.from(await retained.arrayBuffer())), digest(liveBytes));
    const unavailable = await send("GET", old.id, new URLSearchParams(), cookie);
    assert.equal(unavailable.status, 404);
    await unavailable.body?.cancel();
  } finally {
    finish();
    await active;
  }
  const completed = await created(await active, "the swept active upload finishes normally");
  assert.equal(completed.size, part.length);
});
