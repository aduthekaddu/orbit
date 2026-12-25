import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { once } from "node:events";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test, { after, before, beforeEach, type TestContext } from "node:test";
import type Docker from "dockerode";
import { startMockMcp, type MockMcp } from "../../../scripts/qa/mock-mcp.mjs";
import type { MockSearxng } from "../../../scripts/qa/mock-searxng.mjs";
import { getDb } from "../db";
import { user } from "../db/schema";
import { eventually } from "../eventually.mjs";
import { saveInstance } from "../instance-settings";
import { embedPending, embedQuery, QUERY_EMBED_TIMEOUT_MS } from "../memory/embed";
import { listMemories, saveMemory, textMatchIdsOrThrow, updateMemory } from "../memory/store";
import { parseViewer, type Viewer } from "../policy";
import { savePreferences } from "../preferences";
import { sandboxImages } from "../sandbox/images";
import { sandboxDocker, type runCode } from "../sandbox/run";
import { saveGithub } from "../user-github";
import { toolsForTurn } from ".";
import { resetToolCheckRateLimit, runToolCheck } from "./checks";
import { listToolViews, loadToolContext, recordToolCall, toolViewFor } from "./status";
import { searchSearxng, type SearchBackends } from "./search";

process.env.ORBIT_GITHUB_MCP_FIXTURE = "1";

// The test route reads the session from request headers, which need a Next.js request scope. This stub
// returns whichever user a test signs in as.
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-tool-checks-"));
const sessionStub = path.join(stubDir, "session.cjs");
fs.writeFileSync(sessionStub, `exports.sessionFrom = async () => (globalThis.__orbitSignedIn ? { user: globalThis.__orbitSignedIn } : null);
exports.unauthorized = () => Response.json({ error: "Unauthorized" }, { status: 401 });`);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/session") return { url: pathToFileURL(sessionStub).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const signedIn = globalThis as { __orbitSignedIn?: Viewer | null };

const sqlite = getDb().$client;
const admin = parseViewer({ id: "checks-admin", role: "admin" });
const TAVILY_KEY = "made-up-tavily-key-0002";
const WRONG_TOKEN = "wrong-github-token-0004";
const CLOSED_URL = "http://127.0.0.1:9";
const IMAGE_MISSING = `Sandbox image is missing. Run docker pull ${sandboxImages.python.image}`;

let mcp: MockMcp;
let searxng: MockSearxng;
let ollama: { url: string; mode: "ok" | "fail" | "hang"; close: () => Promise<void> };
let users = 0;
const restoreEnv = Object.fromEntries(["ORBIT_OLLAMA_URL", "ORBIT_SANDBOX", "DOCKER_HOST"].map((name) => [name, process.env[name]]));

function freshUser(): Viewer {
  users += 1;
  const id = `checks-user-${users}`;
  getDb().insert(user).values({ id, name: id, email: `${id}@orbit.test`, role: "member" }).run();
  return parseViewer({ id, role: "member" });
}

async function listen(server: http.Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

function close(server: http.Server) {
  return new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

// An Ollama stand-in on one fixed URL, so what the server saw of that URL carries from one check to the next. In
// hang mode it never answers.
async function startOllama() {
  const state = { mode: "ok" as "ok" | "fail" | "hang" };
  const server = http.createServer((request, response) => {
    if (request.method !== "POST" || request.url !== "/api/embed") {
      response.writeHead(404).end();
      return;
    }
    if (state.mode === "hang") return;
    let raw = "";
    request.on("data", (chunk) => (raw += chunk));
    request.on("end", () => {
      if (state.mode === "fail") {
        response.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "ollama down" }));
        return;
      }
      const input = (JSON.parse(raw || "{}") as { input?: unknown }).input;
      const texts = Array.isArray(input) ? input : [input];
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ embeddings: texts.map(() => Array.from({ length: 768 }, (_, index) => Number(index === 0))) }));
    });
  });
  const url = await listen(server);
  return {
    url,
    get mode() { return state.mode; },
    set mode(value: "ok" | "fail" | "hang") { state.mode = value; },
    close: () => close(server),
  };
}

before(async () => {
  mcp = await startMockMcp();
  // The fixture keeps a top-level await for its command-line use, so it loads as ESM.
  const { startMockSearxng } = await import("../../../scripts/qa/mock-searxng.mjs");
  searxng = await startMockSearxng();
  ollama = await startOllama();
  process.env.ORBIT_OLLAMA_URL = ollama.url;
  getDb().insert(user).values({ id: admin.id, name: "Admin", email: "checks-admin@orbit.test", role: "admin" }).run();
});

after(async () => {
  hooks.deregister();
  await mcp?.close();
  await searxng?.close();
  await ollama?.close();
  for (const [name, value] of Object.entries(restoreEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  sqlite.close();
  fs.rmSync(stubDir, { recursive: true, force: true });
});

beforeEach(() => {
  resetToolCheckRateLimit();
});

function setEnv(t: TestContext, name: string, value: string | undefined) {
  const original = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  t.after(() => {
    if (original === undefined) delete process.env[name];
    else process.env[name] = original;
  });
}

function statusRows(userId: string) {
  return sqlite.prepare("SELECT tool_id AS toolId, last_ok_at AS lastOkAt, last_failed_at AS lastFailedAt, last_error AS lastError FROM tool_status WHERE user_id = ? ORDER BY tool_id")
    .all(userId) as { toolId: string; lastOkAt: number | null; lastFailedAt: number | null; lastError: string | null }[];
}

function statusRow(userId: string, toolId: string) {
  return statusRows(userId).find((row) => row.toolId === toolId);
}

const live = () => new AbortController().signal;

function assertPassed(response: Awaited<ReturnType<typeof runToolCheck>>, summary: string) {
  assert.equal(response.ok, true, JSON.stringify(response));
  assert.equal(response.ok && response.summary, summary);
  assert.equal(typeof response.ms, "number");
  assert.ok(response.ms >= 0);
  assert.equal(response.tool.status.state, "working");
}

function assertFailed(response: Awaited<ReturnType<typeof runToolCheck>>, error: string) {
  assert.equal(response.ok, false, JSON.stringify(response));
  assert.equal(!response.ok && response.error, error);
  assert.equal(response.tool.status.state === "failing" && response.tool.status.error, error);
}

test("testing Web search against SearXNG reports the result count and records a good call", async () => {
  assert.ok(saveInstance(admin.id, { searxngUrl: searxng.url, tavilyApiKey: null }).ok);
  const seen = searxng.requests.length;
  const response = await runToolCheck(admin, "web_search", live());
  assertPassed(response, "3 results");
  assert.deepEqual(searxng.requests.slice(seen), ["orbit"]);
  assert.equal(response.tool.id, "web_search");
  const row = statusRow(admin.id, "web_search");
  assert.ok(row?.lastOkAt);
  assert.equal(row.lastFailedAt, null);
});

test("one search result reads as 1 result", async () => {
  assert.ok(saveInstance(admin.id, { searxngUrl: "https://search.example", tavilyApiKey: null }).ok);
  const one: SearchBackends["searxng"] = async () => [{ title: "Orbit", url: "https://example.com/orbit", snippet: "", engine: "searxng" }];
  assertPassed(await runToolCheck(admin, "web_search", live(), { searchBackends: { searxng: one, tavily: async () => [] } }), "1 result");
});

test("Test on Web search counts a backend that finds nothing as working", async () => {
  assert.ok(saveInstance(admin.id, { searxngUrl: "https://search.example", tavilyApiKey: null }).ok);
  assertPassed(await runToolCheck(admin, "web_search", live(), { searchBackends: { searxng: async () => [], tavily: async () => [] } }), "0 results");
});

test("testing Web search against a closed port fails without the URL or the Tavily key", async () => {
  assert.ok(saveInstance(admin.id, { searxngUrl: CLOSED_URL, tavilyApiKey: TAVILY_KEY }).ok);
  const tavily: SearchBackends["tavily"] = async (key) => {
    throw new Error(`Tavily rejected ${key} at ${CLOSED_URL}`);
  };
  const response = await runToolCheck(admin, "web_search", live(), { searchBackends: { searxng: searchSearxng, tavily } });
  assertFailed(response, "Search is unavailable");
  const row = statusRow(admin.id, "web_search");
  assert.equal(row?.lastError, "Search is unavailable");
  for (const secret of [CLOSED_URL, "127.0.0.1:9", TAVILY_KEY]) {
    assert.equal(JSON.stringify(response).includes(secret), false, `the response holds ${secret}`);
    assert.equal(JSON.stringify(statusRows(admin.id)).includes(secret), false, `tool_status holds ${secret}`);
  }
});

test("a search backend that times out fails with Search timed out", async () => {
  assert.ok(saveInstance(admin.id, { searxngUrl: "https://search.example", tavilyApiKey: null }).ok);
  const slow: SearchBackends["searxng"] = async () => {
    throw Object.assign(new Error("The operation timed out."), { name: "TimeoutError" });
  };
  assertFailed(await runToolCheck(admin, "web_search", live(), { searchBackends: { searxng: slow, tavily: async () => [] } }), "Search timed out");
});

function noOpenSessions() {
  return eventually(() => mcp.openSessions(), (open) => open === 0, { timeoutMs: 2_000, intervalMs: 20, what: "every MCP session to close" });
}

test("testing GitHub reports the login and closes the MCP session", async () => {
  const account = freshUser();
  assert.ok(saveGithub(account.id, { githubToken: mcp.token, githubMcpUrl: mcp.url }).ok);
  const response = await runToolCheck(account, "github", live());
  assertPassed(response, "octocat");
  await noOpenSessions();
  assert.equal(JSON.stringify(response).includes(mcp.token), false);
});

test("testing GitHub with a rejected token fails without the token in the answer or the database", async () => {
  const account = freshUser();
  assert.ok(saveGithub(account.id, { githubToken: WRONG_TOKEN, githubMcpUrl: mcp.url }).ok);
  const response = await runToolCheck(account, "github", live());
  assertFailed(response, "GitHub rejected the token.");
  assert.equal(JSON.stringify(response).includes(WRONG_TOKEN), false);
  assert.equal(statusRow(account.id, "github")?.lastError, "GitHub rejected the token.");
  assert.equal(JSON.stringify(statusRows(account.id)).includes(WRONG_TOKEN), false);
  await noOpenSessions();
});

const runOutput = (patch: Record<string, unknown> = {}) => ({ stdout: "1\n", stderr: "", exitCode: 0, durationMs: 40, timedOut: false, truncated: false, ...patch });

// A runner that records what it was asked to run and reports whether its cleanup finished before the check answered.
function runner(result: () => Promise<unknown>) {
  const received: unknown[] = [];
  const cleanup = { done: false };
  const run = ((_docker, input) => {
    received.push(input);
    return {
      result: result(),
      cleanup: new Promise((resolve) => setImmediate(() => setImmediate(() => {
        cleanup.done = true;
        resolve("removed");
      }))),
    };
  }) as typeof runCode;
  return { run, received, cleanup };
}

const fakeDocker = () => ({}) as Docker;

function sandboxReady(t: TestContext) {
  setEnv(t, "ORBIT_SANDBOX", "on");
  assert.ok(saveInstance(admin.id, { sandbox: "on" }).ok);
}

test("testing the sandbox runs print(1) and answers Exit 0 after the container is removed", async (t) => {
  sandboxReady(t);
  const fake = runner(async () => runOutput());
  const response = await runToolCheck(admin, "run_code", live(), { runCode: fake.run, docker: fakeDocker });
  assertPassed(response, "Exit 0");
  assert.deepEqual(fake.received, [{ language: "python", code: "print(1)" }]);
  assert.equal(fake.cleanup.done, true, "the check answered before the container was removed");
});

test("each sandbox failure answers its fixed message after the container is removed", async (t) => {
  sandboxReady(t);
  const dockerError = (statusCode: number) => Object.assign(new Error(`(HTTP code ${statusCode}) private-sandbox-payload`), { statusCode });
  const table: Array<[string, () => Promise<unknown>, string]> = [
    ["missing image", async () => { throw dockerError(404); }, IMAGE_MISSING],
    ["proxy denial", async () => { throw dockerError(403); }, "Sandbox access was denied. Check the Docker proxy."],
    ["Docker failure", async () => { throw dockerError(500); }, "Code sandbox failed. Check the server logs."],
    ["unexpected stdout", async () => runOutput({ stdout: "2\n" }), "Code sandbox returned unexpected output."],
    ["non-zero exit", async () => runOutput({ stdout: "", stderr: "Traceback", exitCode: 1 }), "Code sandbox returned unexpected output."],
    ["timeout", async () => runOutput({ stdout: "", exitCode: null, timedOut: true }), "Code sandbox timed out."],
    ["out of memory", async () => runOutput({ stdout: "", exitCode: 137, oomKilled: true }), "Code sandbox out of memory."],
  ];
  for (const [name, result, error] of table) {
    resetToolCheckRateLimit();
    const fake = runner(result);
    const response = await runToolCheck(admin, "run_code", live(), { runCode: fake.run, docker: fakeDocker });
    assertFailed(response, error);
    assert.equal(fake.cleanup.done, true, `${name}: the check answered before the container was removed`);
    assert.equal(statusRow(admin.id, "run_code")?.lastError, error, name);
    assert.equal(JSON.stringify(response).includes("private-sandbox"), false, name);
  }
});

test("an invalid DOCKER_HOST answers the configuration message without the endpoint", async (t) => {
  sandboxReady(t);
  setEnv(t, "DOCKER_HOST", "tcp://private-sandbox-endpoint:2375");
  const fake = runner(async () => runOutput());
  const response = await runToolCheck(admin, "run_code", live(), { runCode: fake.run });
  assertFailed(response, "Sandbox configuration is invalid. Check DOCKER_HOST on the server.");
  assert.deepEqual(fake.received, [], "nothing ran without a Docker client");
  assert.equal(JSON.stringify(response).includes("private-sandbox-endpoint"), false);
});

test("a real Docker sandbox answers Exit 0", { timeout: 90_000 }, async (t) => {
  try {
    const docker = sandboxDocker();
    await docker.ping();
    await docker.getImage(sandboxImages.python.image).inspect();
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    const status = error && typeof error === "object" && "statusCode" in error ? Number(error.statusCode) : 0;
    if (!["ECONNREFUSED", "ENOENT", "EACCES", "ENOTFOUND", "EHOSTUNREACH"].includes(code) && status !== 404) throw error;
    t.skip("Docker or the Python sandbox image is unavailable.");
    return;
  }
  sandboxReady(t);
  assertPassed(await runToolCheck(admin, "run_code", live()), "Exit 0");
});

test("testing Memory counts the account's memories while Ollama answers", async () => {
  const account = freshUser();
  assertPassed(await runToolCheck(account, "memory", live()), "0 memories");
  saveMemory(account.id, { text: "I prefer green tea", kind: "preference", source: "user" });
  resetToolCheckRateLimit();
  assertPassed(await runToolCheck(account, "memory", live()), "1 memory");
});

test("with Ollama down, Test on Memory passes on full-text search, and Memory reads Text search only until a Test reaches Ollama", async (t) => {
  ollama.mode = "fail";
  t.after(() => {
    ollama.mode = "ok";
  });
  const account = freshUser();
  saveMemory(account.id, { text: "I prefer green tea", kind: "preference", source: "user" });
  saveMemory(account.id, { text: "I deploy to Fly.io", kind: "fact", source: "user" });
  const down = await runToolCheck(account, "memory", live());
  assert.equal(down.ok, true, JSON.stringify(down));
  assert.equal(down.ok && down.summary, "2 memories · Text search only");
  const status = down.tool.status;
  assert.equal(status.state, "limited", JSON.stringify(status));
  assert.equal(status.state === "limited" && status.reason, "no-embeddings");
  assert.equal(status.state === "limited" && status.lastGoodAt, new Date(statusRow(account.id, "memory")?.lastOkAt ?? 0).toISOString(), "the passing Test is the last good call");
  assert.deepEqual(await embedPending(account.id), { ok: false, error: "Ollama returned HTTP 503", embedded: 0 });
  assert.deepEqual(toolViewFor(account, "memory").status, status);
  assert.equal(statusRow(account.id, "memory")?.lastError, null, "Ollama being down is not a failure");

  // A memory call proves storage, not Ollama, so it leaves Text search only in place.
  recordToolCall(loadToolContext(account.id), "memory", { ok: true });
  assert.equal(toolViewFor(account, "memory").status.state, "limited");

  ollama.mode = "ok";
  assertPassed(await runToolCheck(account, "memory", live()), "2 memories");
});

test("one account's Test after Ollama recovers clears Text search only for every account", async (t) => {
  ollama.mode = "fail";
  t.after(() => {
    ollama.mode = "ok";
  });
  const [tester, other] = [freshUser(), freshUser()];
  for (const account of [tester, other]) {
    const down = await runToolCheck(account, "memory", live());
    assert.equal(down.tool.status.state, "limited", JSON.stringify(down));
  }
  ollama.mode = "ok";
  resetToolCheckRateLimit();
  assertPassed(await runToolCheck(tester, "memory", live()), "0 memories");
  assert.equal(toolViewFor(other, "memory").status.state, "working", "the other account reads the same Ollama");
});

test("Test on Memory asks Ollama again instead of trusting what the server saw", async () => {
  ollama.mode = "fail";
  try {
    const account = freshUser();
    assert.equal((await runToolCheck(account, "memory", live())).tool.status.state, "limited");
    ollama.mode = "ok";
    assert.equal(toolViewFor(account, "memory").status.state, "limited", "the failure is what the server saw last");
    resetToolCheckRateLimit();
    assertPassed(await runToolCheck(account, "memory", live()), "0 memories");
  } finally {
    ollama.mode = "ok";
  }
});

test("Test on Memory gives up on a hung Ollama after the 1 second a chat turn waits, and reads Text search only", async (t) => {
  ollama.mode = "hang";
  t.after(() => {
    ollama.mode = "ok";
  });
  const started = Date.now();
  const response = await runToolCheck(freshUser(), "memory", live());
  const elapsed = Date.now() - started;
  assert.equal(response.ok && response.summary, "0 memories · Text search only", JSON.stringify(response));
  assert.ok(elapsed < QUERY_EMBED_TIMEOUT_MS + 700, `Test waited ${elapsed} ms for Ollama`);
});

test("a refused vector write leaves the text searchable and Memory failing until Test can write vectors", async () => {
  const account = freshUser();
  const other = freshUser();
  assertPassed(await runToolCheck(account, "memory", live()), "0 memories");
  assertPassed(await runToolCheck(other, "memory", live()), "0 memories");
  const saved = saveMemory(account.id, { text: "Teapot collection", kind: "fact", source: "tool" });
  const error = "Memory storage is unavailable.";
  // SQLite forbids triggers on virtual tables. This one reads normally but refuses Ollama's 768 numbers.
  sqlite.exec("CREATE VIRTUAL TABLE temp.memories_vec USING vec0(user_id text partition key, embedding float[767])");
  try {
    const [result] = await Promise.allSettled([embedPending(account.id)]);
    assert.deepEqual(textMatchIdsOrThrow(account.id, "Teapot"), [saved.id]);
    assert.deepEqual(listMemories(account.id), [saved]);
    const status = toolViewFor(account, "memory").status;
    assert.equal(status.state, "failing");
    assert.equal(status.error, error);
    assert.deepEqual(listToolViews(account).find((tool) => tool.id === "memory")?.status, status);
    assert.equal(toolViewFor(other, "memory").status.state, "working");
    assert.deepEqual(result, { status: "fulfilled", value: { ok: false, error, embedded: 0 } });
    assertFailed(await runToolCheck(account, "memory", live()), error);
  } finally {
    sqlite.exec("DROP TABLE temp.memories_vec");
  }
  assertPassed(await runToolCheck(account, "memory", live()), "1 memory");
  assert.deepEqual(await embedPending(account.id), { ok: true, embedded: 1 });
  assert.deepEqual(listMemories(account.id), [{ ...saved, embedded: true }]);
});

test("a complete vector retry clears only that account's storage failure without Test", async () => {
  const account = freshUser();
  const other = freshUser();
  assertPassed(await runToolCheck(account, "memory", live()), "0 memories");
  const saved = saveMemory(account.id, { text: "Teapot collection", kind: "fact", source: "tool" });
  sqlite.exec("CREATE VIRTUAL TABLE temp.memories_vec USING vec0(user_id text partition key, embedding float[767])");
  try {
    assert.deepEqual(await embedPending(account.id), { ok: false, error: "Memory storage is unavailable.", embedded: 0 });
    assert.equal(toolViewFor(account, "memory").status.state, "failing");
  } finally {
    sqlite.exec("DROP TABLE temp.memories_vec");
  }
  recordToolCall(loadToolContext(other.id), "memory", { ok: false, error: "Memory storage is unavailable." });
  assert.deepEqual(await embedPending(other.id), { ok: true, embedded: 0 });
  assert.deepEqual(await embedPending(account.id), { ok: true, embedded: 1 });
  assert.deepEqual(listMemories(account.id), [{ ...saved, embedded: true }]);
  assert.equal(toolViewFor(other, "memory").status.state, "failing");
  assert.equal(toolViewFor(account, "memory").status.state, "working");
});

test("a skipped vector for edited text does not count or clear a failure", async (t) => {
  const account = freshUser();
  const saved = saveMemory(account.id, { text: "Teapot collection", kind: "fact", source: "user" });
  recordToolCall(loadToolContext(account.id), "memory", { ok: false, error: "Memory storage is unavailable." });
  saveMemory(account.id, { text: "Sugar bowl", kind: "fact", source: "user" });
  const held = holdOllama(t, 2);
  const pending = embedPending(account.id);
  await held.waitForRequest(pending);
  updateMemory(account.id, saved.id, { text: "Coffee pot", kind: "fact", source: "user" });
  held.release();
  assert.deepEqual(await pending, { ok: true, embedded: 1 });
  assert.equal(listMemories(account.id).find((row) => row.id === saved.id)?.embedded, false);
  assert.equal(toolViewFor(account, "memory").status.state, "failing");
});

test("a vector retry cannot clear a failure while text storage still refuses writes", async () => {
  const account = freshUser();
  saveMemory(account.id, { text: "Teapot collection", kind: "fact", source: "user" });
  sqlite.exec("CREATE TEMP TRIGGER refuse_text BEFORE INSERT ON memories BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END");
  try {
    assertFailed(await runToolCheck(account, "memory", live()), "Memory storage is unavailable.");
    assert.deepEqual(await embedPending(account.id), { ok: true, embedded: 1 });
    assert.equal(toolViewFor(account, "memory").status.state, "failing");
  } finally {
    sqlite.exec("DROP TRIGGER refuse_text");
  }
});

test("a vector retry after Memory is turned off leaves the previous status untouched", async (t) => {
  const account = freshUser();
  saveMemory(account.id, { text: "Teapot collection", kind: "fact", source: "user" });
  recordToolCall(loadToolContext(account.id), "memory", { ok: false, error: "Memory storage is unavailable." });
  const before = statusRow(account.id, "memory");
  const held = holdOllama(t);
  const pending = embedPending(account.id);
  await held.waitForRequest(pending);
  savePreferences(account.id, { memory: "off" });
  held.release();
  assert.deepEqual(await pending, { ok: true, embedded: 1 });
  assert.deepEqual(statusRow(account.id, "memory"), before);
});

test("a text-only remember cannot clear a vector storage failure while writes still fail", async (t) => {
  const account = freshUser();
  const context = loadToolContext(account.id);
  const turn = await toolsForTurn(context);
  t.after(turn.close);
  const remember = turn.tools.remember?.execute;
  assert.ok(remember);
  recordToolCall(context, "memory", { ok: false, error: "Memory storage is unavailable." });
  sqlite.exec("CREATE VIRTUAL TABLE temp.memories_vec USING vec0(user_id text partition key, embedding float[767])");
  try {
    await remember({ text: "I collect teapots", kind: "fact" }, { toolCallId: "save", messages: [], context: {} });
    assert.equal(listMemories(account.id)[0]?.text, "I collect teapots");
    assert.equal(toolViewFor(account, "memory").status.state, "failing");
  } finally {
    sqlite.exec("DROP TABLE temp.memories_vec");
  }
  await remember({ text: "I also collect cups", kind: "fact" }, { toolCallId: "save2", messages: [], context: {} });
  assert.equal(toolViewFor(account, "memory").status.state, "working");
});

test("a vector backfill reports only committed batches and keeps the queue running", async () => {
  const account = freshUser();
  const other = freshUser();
  for (let i = 0; i < 33; i++) saveMemory(account.id, { text: `Teapot ${i}`, kind: "fact", source: "tool" });
  saveMemory(other.id, { text: "Coffee pot", kind: "fact", source: "tool" });
  sqlite.exec(`CREATE TEMP TABLE memories_vec (rowid INTEGER PRIMARY KEY, user_id TEXT, embedding BLOB);
    CREATE TEMP TRIGGER refuse_batch BEFORE INSERT ON memories_vec
    WHEN (SELECT count(*) FROM memories_vec WHERE user_id = NEW.user_id) >= 32
    BEGIN SELECT RAISE(ABORT, 'private storage details'); END`);
  try {
    const [failed, queued] = await Promise.all([embedPending(account.id), embedPending(other.id)]);
    assert.deepEqual(failed, { ok: false, error: "Memory storage is unavailable.", embedded: 32 });
    assert.deepEqual(queued, { ok: true, embedded: 1 });
    assert.equal(listMemories(account.id).filter((row) => row.embedded).length, 32);
    assert.equal(toolViewFor(account, "memory").status.state, "failing");
    sqlite.exec("DROP TRIGGER refuse_batch");
    assert.deepEqual(await embedPending(account.id), { ok: true, embedded: 1 });
  } finally {
    sqlite.exec("DROP TABLE temp.memories_vec");
  }
});

test("a vector backfill returns a safe failure when SQLite also refuses the status write", async (t) => {
  const account = freshUser();
  const warn = t.mock.method(console, "warn", () => {});
  sqlite.exec(`CREATE TEMP TABLE memories_vec (bad_column TEXT);
    CREATE TEMP TRIGGER refuse_status BEFORE INSERT ON tool_status
    BEGIN SELECT RAISE(ABORT, 'private storage details'); END`);
  try {
    assert.deepEqual(await embedPending(account.id), { ok: false, error: "Memory storage is unavailable.", embedded: 0 });
    assert.equal(statusRow(account.id, "memory"), undefined);
    assert.equal(warn.mock.callCount(), 1);
    assert.doesNotMatch(JSON.stringify(warn.mock.calls[0]?.arguments), /private storage details|bad_column/);
  } finally {
    sqlite.exec("DROP TRIGGER refuse_status; DROP TABLE temp.memories_vec");
  }
});

test("a Memory storage failure answers Memory storage is unavailable", async () => {
  const account = freshUser();
  const broken = () => {
    throw Object.assign(new Error("database disk image is malformed"), { code: "SQLITE_CORRUPT" });
  };
  assertFailed(await runToolCheck(account, "memory", live(), { memoryCount: broken }), "Memory storage is unavailable.");
  assert.equal(statusRow(account.id, "memory")?.lastError, "Memory storage is unavailable.");
});

test("Test on Memory saves a memory and deletes it again inside a rolled-back transaction, so it fails while SQLite refuses new memories", async (t) => {
  const account = freshUser();
  saveMemory(account.id, { text: "I prefer green tea", kind: "preference", source: "user" });
  // What a remember that SQLite would not save records.
  recordToolCall(loadToolContext(account.id), "memory", { ok: false, error: "Memory storage is unavailable." });
  sqlite.exec("CREATE TRIGGER checks_refuse_memories BEFORE INSERT ON memories BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END");
  t.after(() => sqlite.exec("DROP TRIGGER IF EXISTS checks_refuse_memories"));
  assertFailed(await runToolCheck(account, "memory", live()), "Memory storage is unavailable.");
  assert.equal(toolViewFor(account, "memory").status.state, "failing", "a Test that cannot save keeps the failure");

  sqlite.exec("DROP TRIGGER checks_refuse_memories");
  resetToolCheckRateLimit();
  // A committed insert moves the key counter and can leave an index entry, so both prove the check rolled back.
  const lastKey = () => sqlite.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'memories'").pluck().get();
  const keyBefore = lastKey();
  assertPassed(await runToolCheck(account, "memory", live()), "1 memory");
  assert.deepEqual(listMemories(account.id).map((memory) => memory.text), ["I prefer green tea"], "the check left no memory behind");
  assert.equal(lastKey(), keyBefore, "the check committed no insert");
  assert.equal(sqlite.prepare("SELECT count(*) FROM memories_fts WHERE memories_fts MATCH 'storage'").pluck().get(), 0, "nor a full-text entry");
});

test("a Test's summary and status read the same record of Ollama", async (t) => {
  // The Test's own question hangs, and a chat turn's question asked after it gets its vector first.
  let requests = 0;
  const server = http.createServer((request, response) => {
    requests += 1;
    if (requests === 1) return;
    request.resume();
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ embeddings: [Array.from({ length: 768 }, (_, index) => Number(index === 0))] }));
  });
  setEnv(t, "ORBIT_OLLAMA_URL", await listen(server));
  t.after(() => close(server));
  const testing = runToolCheck(freshUser(), "memory", live());
  await eventually(() => requests, (count) => count === 1, { timeoutMs: 5_000, what: "the Test's question to reach Ollama" });
  assert.equal((await embedQuery("a question asked after the Test's")).ok, true);
  const response = await testing;
  assert.equal(response.tool.status.state, "working", JSON.stringify(response));
  assert.equal(response.ok && response.summary, "0 memories", "the summary says what the status says");
});

type TestRoute = typeof import("@/app/api/tools/[id]/test/route");

async function press(viewer: Viewer, id: string) {
  signedIn.__orbitSignedIn = viewer;
  const route: TestRoute = await import("@/app/api/tools/[id]/test/route");
  const response = await route.POST(new Request(`http://127.0.0.1/api/tools/${id}/test`, { method: "POST" }), { params: Promise.resolve({ id }) });
  return { status: response.status, retryAfter: response.headers.get("retry-after"), body: await response.json() };
}

function holdOllama(t: TestContext, count = 1) {
  const asked = Promise.withResolvers<string>();
  const held = Promise.withResolvers<void>();
  t.mock.method(globalThis, "fetch", async (url: string) => {
    asked.resolve(url);
    await held.promise;
    return Response.json({ embeddings: Array(count).fill(Array(768).fill(1)) });
  });
  t.after(() => held.resolve());
  return {
    async waitForRequest(testing: Promise<unknown>) {
      assert.equal(await Promise.race([asked.promise, testing]), `${ollama.url}/api/embed`);
    },
    release: held.resolve,
  };
}

for (const priorFailure of [false, true]) {
  test(`Memory Test keeps a failed remember while waiting for Ollama (${priorFailure ? "same failure in the same millisecond" : "first failure"})`, async (t) => {
    const account = freshUser();
    const turn = await toolsForTurn(loadToolContext(account.id));
    t.after(turn.close);
    const remember = turn.tools.remember?.execute;
    assert.ok(remember);
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const error = "Memory storage is unavailable.";
    if (priorFailure) recordToolCall(loadToolContext(account.id), "memory", { ok: false, error });
    const held = holdOllama(t);
    const testing = press(account, "memory");
    await held.waitForRequest(testing);

    sqlite.exec("CREATE TRIGGER refuse_remember BEFORE INSERT ON memories BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END");
    try {
      const output = await remember({ text: "I prefer green tea", kind: "preference" }, { toolCallId: "save", messages: [], context: {} });
      assert.deepEqual(output, { error: "Could not save memory" });
    } finally {
      sqlite.exec("DROP TRIGGER refuse_remember");
      held.release();
    }
    const failed = statusRow(account.id, "memory");
    assert.equal(failed?.lastError, error);
    const response = await testing;
    assert.equal(response.status, 200);
    assert.deepEqual(statusRow(account.id, "memory"), failed);
    assertFailed(response.body, error);
    assert.equal(toolViewFor(account, "memory").status.state, "failing");

    assertPassed(await runToolCheck(account, "memory", live()), "0 memories");
    assert.equal(statusRow(account.id, "memory")?.lastFailedAt, null);
  });
}

for (const saved of [true, false]) {
  test(`Memory Test sees a ${saved ? "successful" : "failed"} remember when its status write fails`, async (t) => {
    const account = freshUser();
    const context = loadToolContext(account.id);
    const turn = await toolsForTurn(context);
    t.after(turn.close);
    const remember = turn.tools.remember?.execute;
    assert.ok(remember);
    const error = "Memory storage is unavailable.";
    recordToolCall(context, "memory", saved ? { ok: false, error } : { ok: true });
    const before = statusRow(account.id, "memory");
    const held = holdOllama(t);
    const testing = press(account, "memory");
    await held.waitForRequest(testing);

    const warn = t.mock.method(console, "warn", () => {});
    sqlite.exec(`CREATE TEMP TRIGGER refuse_status BEFORE INSERT ON tool_status
      BEGIN SELECT RAISE(ABORT, 'private storage details'); END`);
    try {
      if (!saved) sqlite.exec("CREATE TEMP TRIGGER refuse_remember BEFORE INSERT ON memories BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END");
      const output = await remember({ text: "I prefer green tea", kind: "preference" }, { toolCallId: "save", messages: [], context: {} });
      if (saved) assert.deepEqual(listMemories(account.id).map((m) => m.text), ["I prefer green tea"]);
      else assert.deepEqual(output, { error: "Could not save memory" });
      assert.deepEqual(statusRow(account.id, "memory"), before);
      assert.equal(warn.mock.callCount(), 1);
      assert.doesNotMatch(JSON.stringify(warn.mock.calls[0]?.arguments), /private storage details|disk I\/O error/);
    } finally {
      sqlite.exec("DROP TRIGGER refuse_status; DROP TRIGGER IF EXISTS temp.refuse_remember");
      held.release();
    }
    const response = await testing;
    assert.equal(response.status, 200);
    if (saved) assertPassed(response.body, "0 memories");
    else assertFailed(response.body, error);
    assert.equal(toolViewFor(account, "memory").status.state, saved ? "working" : "failing");
  });
}

test("Memory Test reports a newer storage failure even while status writes stay blocked", async (t) => {
  const account = freshUser();
  const held = holdOllama(t);
  const testing = press(account, "memory");
  await held.waitForRequest(testing);
  recordToolCall(loadToolContext(account.id), "memory", { ok: true });
  const before = statusRow(account.id, "memory");
  assert.ok(before?.lastOkAt);
  t.mock.method(console, "warn", () => {});
  sqlite.exec(`CREATE TEMP TABLE memories_vec (bad_column TEXT);
    CREATE TEMP TRIGGER refuse_status BEFORE INSERT ON tool_status
    BEGIN SELECT RAISE(ABORT, 'private storage details'); END`);
  try {
    assert.deepEqual(await embedPending(account.id), { ok: false, error: "Memory storage is unavailable.", embedded: 0 });
    held.release();
    assertFailed((await testing).body, "Memory storage is unavailable.");
    assert.deepEqual(statusRow(account.id, "memory"), before);
  } finally {
    sqlite.exec("DROP TRIGGER refuse_status; DROP TABLE temp.memories_vec");
  }
});

test("a vector backfill that cannot read pending memories supersedes an older Memory Test", async (t) => {
  const account = freshUser();
  const held = holdOllama(t);
  const testing = press(account, "memory");
  await held.waitForRequest(testing);
  sqlite.exec("CREATE TEMP TABLE memories_vec (bad_column TEXT)");
  try {
    assert.deepEqual(await embedPending(account.id), { ok: false, error: "Memory storage is unavailable.", embedded: 0 });
  } finally {
    sqlite.exec("DROP TABLE temp.memories_vec");
    held.release();
  }
  assertFailed((await testing).body, "Memory storage is unavailable.");
  assertPassed(await runToolCheck(account, "memory", live()), "0 memories");
});

test("a cancelled Memory Test records nothing even after storage passed", async (t) => {
  const account = freshUser();
  const controller = new AbortController();
  const held = holdOllama(t);
  const testing = runToolCheck(account, "memory", controller.signal);
  await held.waitForRequest(testing);
  controller.abort();
  held.release();
  await assert.rejects(testing, { name: "AbortError" });
  assert.equal(statusRow(account.id, "memory"), undefined);
});

test("turning Memory off during Test leaves no status", async (t) => {
  const account = freshUser();
  const held = holdOllama(t);
  const testing = runToolCheck(account, "memory", live());
  await held.waitForRequest(testing);
  savePreferences(account.id, { memory: "off" });
  held.release();
  assert.equal((await testing).tool.status.state, "off");
  assert.equal(statusRow(account.id, "memory"), undefined);
});

// A SearXNG stand-in that holds its first answer until the test releases it.
async function heldSearxng(t: TestContext) {
  const held = Promise.withResolvers<void>();
  let count = 0;
  const server = http.createServer((request, response) => {
    count += 1;
    void held.promise.then(() => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ results: [
        { title: "Orbit guide", url: "https://example.com/orbit", content: "A guide." },
        { title: "Space report", url: "https://example.org/space", content: "Space." },
        { title: "Orbit news", url: "https://example.net/news", content: "News." },
      ] }));
    });
  });
  const url = await listen(server);
  t.after(() => {
    held.resolve();
    return close(server);
  });
  return { url, count: () => count, release: () => held.resolve() };
}

function assertWait(answer: Awaited<ReturnType<typeof press>>) {
  assert.equal(answer.status, 429);
  assert.deepEqual(answer.body, { error: "Wait a moment before testing again." });
  const seconds = Number(answer.retryAfter);
  assert.ok(Number.isInteger(seconds) && seconds >= 1 && seconds <= 10, `Retry-After ${answer.retryAfter}`);
}

test("a second test of the same tool waits while one runs and for 10 seconds after it starts, but not for another tool or user", async (t) => {
  const held = await heldSearxng(t);
  assert.ok(saveInstance(admin.id, { searxngUrl: held.url, tavilyApiKey: null }).ok);
  const member = freshUser();

  const first = press(admin, "web_search");
  await eventually(() => held.count(), (count) => count >= 1, { timeoutMs: 5_000, what: "the first test to reach SearXNG" });
  assertWait(await press(admin, "web_search"));
  assert.equal(held.count(), 1, "the refused test never reached SearXNG");
  held.release();
  const done = await first;
  assert.equal(done.status, 200);
  assert.equal(done.body.ok, true);
  assert.equal(done.body.summary, "3 results");

  assertWait(await press(admin, "web_search"));
  assert.equal(held.count(), 1);
  const otherTool = await press(admin, "memory");
  assert.equal(otherTool.status, 200, JSON.stringify(otherTool.body));
  const otherUser = await press(member, "web_search");
  assert.equal(otherUser.status, 200, JSON.stringify(otherUser.body));
  assert.equal(otherUser.body.summary, "3 results");
});

test("a check that outlives a settings save records nothing and answers the tool as the new settings leave it", async (t) => {
  const held = await heldSearxng(t);
  assert.ok(saveInstance(admin.id, { searxngUrl: held.url, tavilyApiKey: null }).ok);
  const checking = runToolCheck(admin, "web_search", live());
  await eventually(() => held.count(), (count) => count >= 1, { timeoutMs: 5_000, what: "the check to reach SearXNG" });
  assert.ok(saveInstance(admin.id, { searxngUrl: "https://search.example" }).ok);
  held.release();
  const response = await checking;
  assert.equal(response.ok && response.summary, "3 results");
  assert.equal(response.tool.status.state, "untested");
  assert.equal(statusRow(admin.id, "web_search"), undefined);
});

test("an off tool answers 409 with its fixed message, writes nothing, and leaves the next test free", async (t) => {
  const account = freshUser();
  const refusals: Array<[string, Viewer, () => void, string]> = [
    ["web_search", admin, () => { assert.ok(saveInstance(admin.id, { searxngUrl: "", tavilyApiKey: null }).ok); }, "Web search is not configured."],
    ["web_search", admin, () => { sqlite.prepare("UPDATE instance_settings SET searxng_url = '', tavily_key_ciphertext = 'unreadable-ciphertext'").run(); }, "Saved Tavily key is unreadable."],
    ["web_search", account, () => { sqlite.prepare("UPDATE instance_settings SET searxng_url = '', tavily_key_ciphertext = 'unreadable-ciphertext'").run(); }, "Web search is not configured."],
    ["run_code", account, () => { delete process.env.ORBIT_SANDBOX; }, "Code sandbox is off on this server."],
    ["run_code", account, () => { process.env.ORBIT_SANDBOX = "on"; assert.ok(saveInstance(admin.id, { sandbox: "off" }).ok); }, "Code sandbox is turned off."],
    ["github", account, () => { assert.ok(saveGithub(account.id, { githubToken: null }).ok); }, "Add a GitHub token."],
    ["github", account, () => {
      assert.ok(saveGithub(account.id, { githubToken: WRONG_TOKEN }).ok);
      sqlite.prepare("UPDATE user_github SET token_ciphertext = 'unreadable-ciphertext' WHERE user_id = ?").run(account.id);
    }, "Saved GitHub token is unreadable. Enter it again."],
    ["memory", account, () => { savePreferences(account.id, { memory: "off" }); }, "Memory is turned off."],
  ];
  setEnv(t, "ORBIT_SANDBOX", process.env.ORBIT_SANDBOX);
  try {
    for (const [id, viewer, arrange, error] of refusals) {
      arrange();
      const answer = await press(viewer, id);
      assert.deepEqual({ status: answer.status, body: answer.body }, { status: 409, body: { error } }, `${id} for ${viewer.role}`);
      assert.equal(statusRow(viewer.id, id), undefined, `${id} wrote tool_status`);
    }
  } finally {
    sqlite.prepare("UPDATE instance_settings SET tavily_key_ciphertext = ''").run();
  }
  savePreferences(account.id, { memory: "on" });
  const next = await press(account, "memory");
  assert.equal(next.status, 200, "a refused test does not start the 10 second wait");
  assert.equal(next.body.ok, true);
});
