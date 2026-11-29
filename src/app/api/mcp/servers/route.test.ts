import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test, { after, before } from "node:test";
import { startMockMcp, type GenericMockMcp, type MockMcp } from "../../../../../scripts/qa/mock-mcp.mjs";
import { getDb } from "@/lib/db";
import { user } from "@/lib/db/schema";
import { mcpToolsForTurn } from "@/lib/mcp/turn";
import { parseViewer, type Viewer } from "@/lib/policy";

// The routes read the session from request headers, which need a Next.js request scope. This stub returns whichever
// user a test signs in as, or no session.
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-mcp-routes-"));
const sessionStub = path.join(stubDir, "session.cjs");
fs.writeFileSync(sessionStub, `exports.sessionFrom = async () => (globalThis.__orbitSignedIn ? { user: globalThis.__orbitSignedIn, session: { id: "session-" + globalThis.__orbitSignedIn.id } } : null);
exports.unauthorized = () => Response.json({ error: "Unauthorized" }, { status: 401 });`);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/session") return { url: pathToFileURL(sessionStub).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const signedIn = globalThis as { __orbitSignedIn?: Viewer | null };

const sqlite = getDb().$client;
const admin = parseViewer({ id: "mcp-admin", role: "admin" });
const member = parseViewer({ id: "mcp-member", role: "member" });
const origin = "http://127.0.0.1";

let mock: MockMcp & { generic: GenericMockMcp };
let generic: GenericMockMcp;

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
const routeFiles: Record<string, string> = {
  servers: "./route",
  server: "./[id]/route",
  test: "./[id]/test/route",
  approve: "./[id]/approve/route",
  permissions: "./[id]/permissions/route",
  "sign-in": "./[id]/sign-in/route",
  callback: "../oauth/callback/route",
  decision: "../approvals/[id]/decision/route",
};

before(async () => {
  mock = await startMockMcp({ generic: true });
  generic = mock.generic;
  for (const viewer of [admin, member]) {
    getDb().insert(user).values({ id: viewer.id, name: viewer.id, email: `${viewer.id}@orbit.test`, role: viewer.role }).run();
  }
  sqlite.prepare("INSERT INTO chats (id, user_id, created_at, updated_at) VALUES ('mcp-chat', ?, 1, 1)").run(admin.id);
});

after(async () => {
  hooks.deregister();
  await mock?.close();
  sqlite.close();
  fs.rmSync(stubDir, { recursive: true, force: true });
});

function signIn(viewer: Viewer | null) {
  signedIn.__orbitSignedIn = viewer;
}

function hosting(mode: "personal" | "team" | "community") {
  sqlite.prepare("UPDATE instance_settings SET hosting_mode = ?").run(mode);
}

async function call(route: keyof typeof routeFiles, method: string, input: { id?: string; body?: unknown; query?: string; headers?: Record<string, string> } = {}) {
  const exports = await import(routeFiles[route]) as Record<string, Handler>;
  const handler = exports[method];
  assert.ok(handler, `${method} ${route}`);
  const headers = new Headers(input.headers);
  if (input.body !== undefined) headers.set("content-type", "application/json");
  const response = await handler(new Request(`${origin}/api/mcp/${route}${input.query ?? ""}`, {
    method, headers, body: input.body === undefined ? undefined : typeof input.body === "string" ? input.body : JSON.stringify(input.body),
  }), { params: Promise.resolve<Record<string, string>>(input.id ? { id: input.id } : {}) });
  const raw = await response.text();
  return { status: response.status, raw, retryAfter: response.headers.get("retry-after"), location: response.headers.get("location"), body: raw ? JSON.parse(raw) : null };
}

const bearer = () => ({ label: "Fixture", url: generic.urls.bearer, authKind: "bearer", bearerToken: generic.bearer });

async function add(input: object = bearer()) {
  const created = await call("servers", "POST", { body: input });
  assert.equal(created.status, 201, created.raw);
  return created.body.id as string;
}

async function reviewed(input: object = bearer()) {
  const id = await add(input);
  const tested = await call("test", "POST", { id });
  assert.equal(tested.status, 200, tested.raw);
  const approved = await call("approve", "POST", { id, body: { candidateHash: tested.body.candidateHash, revision: tested.body.revision } });
  assert.equal(approved.status, 200, approved.raw);
  return id;
}

function insertCall(id: string, serverId: string, toolName: string, status: "waiting" | "allowed" | "dispatching", chat = "mcp-chat") {
  sqlite.prepare(`INSERT INTO mcp_calls (id, user_id, chat_id, reply_id, tool_call_id, submission_id, server_id, server_revision, approved_hash, tool_name, alias, mode, args, status, display, claimed_by, created_at, updated_at)
    VALUES (?, ?, ?, 'reply', ?, 'prompt', ?, 1, 'hash', ?, 'mcp_alias', ?, '{}', ?, '{}', ?, 1, 1)`)
    .run(id, admin.id, chat, id, serverId, toolName, status === "waiting" ? "ask" : "always", status, status === "dispatching" ? "boot" : null);
}

function callRow(id: string) {
  return sqlite.prepare("SELECT status, reason FROM mcp_calls WHERE id = ?").get(id);
}

function permissionBody(id: string, toolName: string, mode: string) {
  const reviewed = sqlite.prepare("SELECT approved_hash AS approvedHash, revision FROM mcp_servers WHERE id = ?").get(id) as {
    approvedHash: string | null; revision: number;
  } | undefined;
  return { toolName, mode, approvedHash: reviewed?.approvedHash ?? "0".repeat(64), revision: reviewed?.revision ?? 1 };
}

test("every MCP route answers 401 when signed out, before it reads anything", async () => {
  signIn(null);
  const id = crypto.randomUUID();
  const requests: [keyof typeof routeFiles, string, object?][] = [
    ["servers", "GET"], ["servers", "POST", bearer()], ["server", "PATCH", { label: "x" }], ["server", "DELETE"],
    ["test", "POST"], ["approve", "POST", { candidateHash: "0".repeat(64), revision: 1 }], ["permissions", "PUT", { toolName: "echo", mode: "off" }],
    ["sign-in", "POST"], ["callback", "GET"], ["decision", "POST", { approved: true }],
  ];
  const seen = generic.requests.length;
  for (const [route, method, body] of requests) assert.equal((await call(route, method, { id, body })).status, 401, `${method} ${route}`);
  assert.equal(generic.requests.length, seen);
});

test("an owner adds, tests and approves a server; nothing reaches tools/call and no credential comes back", async () => {
  signIn(admin);
  const calls = generic.calls.length;
  const id = await add();
  const listed = await call("servers", "GET");
  assert.equal(listed.status, 200);
  const [saved] = listed.body.servers;
  assert.deepEqual({ id: saved.id, authKind: saved.authKind, authSet: saved.authSet, catalogState: saved.catalogState, tools: saved.tools, candidate: saved.candidate },
    { id, authKind: "bearer", authSet: true, catalogState: "new", tools: [], candidate: null });
  assert.equal(saved.origin, new URL(generic.urls.bearer).origin);
  assert.equal(listed.raw.includes(generic.bearer), false);
  assert.equal(sqlite.prepare("SELECT auth FROM mcp_servers WHERE id = ?").pluck().get(id)?.toString().includes(generic.bearer), false, "the stored credential is encrypted");

  const tested = await call("test", "POST", { id, headers: { authorization: `Bearer ${generic.otherBearer}`, cookie: "session=1", "x-api-key": "key" } });
  assert.equal(tested.status, 200, tested.raw);
  assert.deepEqual(tested.body.tools.map((tool: { name: string }) => tool.name), ["delete_note", "echo", "inject"]);
  assert.deepEqual(tested.body.diff, { added: ["delete_note", "echo", "inject"], changed: [], removed: [] });
  assert.equal(tested.body.revision, 1);
  assert.ok(generic.requests.every((entry) => entry.credentialMatched && entry.privateHeadersAbsent), "only the server's own bearer reaches it");

  const stale = await call("approve", "POST", { id, body: { candidateHash: "0".repeat(64), revision: 1 } });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.candidateHash, tested.body.candidateHash, "a stale review gets the fresh candidate");
  const approved = await call("approve", "POST", { id, body: { candidateHash: tested.body.candidateHash, revision: 1 } });
  assert.equal(approved.status, 200, approved.raw);
  assert.equal(approved.body.server.catalogState, "ready");
  assert.deepEqual(approved.body.server.tools.map((tool: { name: string; mode: string }) => [tool.name, tool.mode]), [["delete_note", "ask"], ["echo", "ask"], ["inject", "ask"]]);
  assert.ok(approved.body.server.tools.every((tool: { alias: string }) => /^mcp_[a-z0-9_]+$/.test(tool.alias)));
  assert.equal(generic.calls.length, calls, "testing and approving call no tool");
  assert.equal((await call("server", "DELETE", { id })).status, 204);
});

test("input limits and URL policy refuse with 4xx, never 404, and contact nobody", async () => {
  signIn(admin);
  hosting("personal");
  const seen = generic.requests.length;
  const refused = [
    { ...bearer(), label: "l".repeat(41) },
    { ...bearer(), label: " " },
    { ...bearer(), url: `${generic.urls.bearer}?${"q".repeat(2000)}` },
    { ...bearer(), bearerToken: "t".repeat(4097) },
    { ...bearer(), authKind: "token" },
    { label: "Fixture", url: generic.urls.bearer, authKind: "bearer" },
    { label: "Fixture", url: generic.urls.none, authKind: "none", bearerToken: "unused-token-value" },
    { ...bearer(), url: "ftp://127.0.0.1/mcp" },
    { ...bearer(), url: "http://user:pass@127.0.0.1/mcp" },
    { ...bearer(), url: `${generic.urls.bearer}#part` },
    { ...bearer(), url: "http://192.168.1.20/mcp" },
    { ...bearer(), url: "http://169.254.169.254/latest" },
  ];
  for (const body of refused) {
    const response = await call("servers", "POST", { body });
    assert.ok(response.status >= 400 && response.status < 500 && response.status !== 404, `${response.status} ${JSON.stringify(body).slice(0, 120)}`);
    assert.equal(typeof response.body.error, "string");
  }
  assert.equal((await call("servers", "POST", { body: "{" })).status, 400);
  assert.equal((await call("servers", "POST", { body: JSON.stringify({ ...bearer(), label: "x".repeat(20_000) }) })).status, 413);

  signIn(member);
  hosting("team");
  const memberAdd = await call("servers", "POST", { body: bearer() });
  assert.equal(memberAdd.status, 400, "a team member gets public HTTPS only");
  signIn(admin);
  hosting("community");
  assert.equal((await call("servers", "POST", { body: bearer() })).status, 400, "a community admin gets public HTTPS only");
  hosting("personal");
  assert.equal(generic.requests.length, seen);

  const ids: string[] = [];
  try {
    for (let index = 0; index < 20; index++) ids.push(await add({ label: `Server ${index}`, url: generic.urls.none, authKind: "none" }));
    const over = await call("servers", "POST", { body: { label: "One more", url: generic.urls.none, authKind: "none" } });
    assert.equal(over.status, 409);
  } finally {
    for (const id of ids) await call("server", "DELETE", { id });
  }
});

test("another account and unknown ids get 404 and reach neither the fixture nor the owner's rows", async () => {
  signIn(admin);
  const id = await reviewed();
  insertCall("foreign-pending", id, "echo", "waiting");
  const rows = () => sqlite.prepare("SELECT * FROM mcp_servers ORDER BY id").all();
  const before = JSON.stringify([rows(), sqlite.prepare("SELECT * FROM mcp_calls").all()]);
  const seen = generic.requests.length;
  signIn(member);
  const listing = await call("servers", "GET");
  assert.deepEqual(listing.body, { servers: [] });
  for (const target of [id, crypto.randomUUID()]) {
    const requests: [keyof typeof routeFiles, string, object?][] = [
      ["server", "PATCH", { label: "Taken" }], ["server", "DELETE"], ["test", "POST"],
      ["approve", "POST", { candidateHash: "0".repeat(64), revision: 1 }], ["permissions", "PUT", permissionBody(id, "echo", "always")], ["sign-in", "POST"],
    ];
    for (const [route, method, body] of requests) assert.equal((await call(route, method, { id: target, body })).status, 404, `${method} ${route} ${target}`);
  }
  assert.equal((await call("decision", "POST", { id: "foreign-pending", body: { approved: true } })).status, 404, "another owner's approval is hidden");
  assert.equal((await call("decision", "POST", { id: crypto.randomUUID(), body: { approved: true } })).status, 404);
  const callback = await call("callback", "GET", { query: "?state=unknown&code=unknown" });
  assert.deepEqual([callback.status, callback.location?.endsWith("/tools?mcpSignIn=failed")], [303, true], "an unknown state exchanges nothing");
  assert.equal(generic.requests.length, seen);
  assert.equal(JSON.stringify([rows(), sqlite.prepare("SELECT * FROM mcp_calls").all()]), before);
  signIn(admin);
  assert.equal((await call("decision", "POST", { id: "foreign-pending", body: { approved: true, input: { id: "2" } } })).status, 400, "a decision takes only its answer");
  await call("server", "DELETE", { id });
});

test("a permission change expires that tool's unsent calls in the same write", async () => {
  signIn(admin);
  const id = await reviewed();
  try {
    insertCall("echo-waiting", id, "echo", "waiting");
    insertCall("echo-allowed", id, "echo", "allowed");
    insertCall("echo-sent", id, "echo", "dispatching");
    insertCall("other-waiting", id, "delete_note", "waiting");
    const changed = await call("permissions", "PUT", { id, body: permissionBody(id, "echo", "always") });
    assert.equal(changed.status, 200, changed.raw);
    assert.equal(changed.body.server.tools.find((tool: { name: string }) => tool.name === "echo").mode, "always");
    assert.deepEqual(callRow("echo-waiting"), { status: "expired", reason: "permission-changed" });
    assert.deepEqual(callRow("echo-allowed"), { status: "expired", reason: "permission-changed" });
    assert.deepEqual(callRow("echo-sent"), { status: "dispatching", reason: null }, "a dispatched call cannot be recalled");
    assert.deepEqual(callRow("other-waiting"), { status: "waiting", reason: null });
    insertCall("echo-later", id, "echo", "allowed");
    assert.equal((await call("permissions", "PUT", { id, body: permissionBody(id, "echo", "always") })).status, 200);
    assert.deepEqual(callRow("echo-later"), { status: "allowed", reason: null }, "the same mode changes nothing");
    assert.equal((await call("permissions", "PUT", { id, body: permissionBody(id, "echo", "ask") })).status, 200);
    assert.deepEqual(callRow("echo-later"), { status: "expired", reason: "permission-changed" });
    assert.equal(sqlite.prepare("SELECT count(*) FROM mcp_tool_permissions WHERE server_id = ?").pluck().get(id), 0, "Ask has no row");
    assert.equal((await call("permissions", "PUT", { id, body: permissionBody(id, "export_all", "off") })).status, 404, "only a pinned tool");
    assert.equal((await call("permissions", "PUT", { id, body: permissionBody(id, "echo", "sometimes") })).status, 400);
  } finally {
    await call("server", "DELETE", { id });
  }
});

test("a stale permission write cannot grant Always after a new review or connection", async () => {
  signIn(admin);
  const id = await reviewed();
  const originalHash = sqlite.prepare("SELECT approved_hash FROM mcp_servers WHERE id = ?").pluck().get(id);
  try {
    generic.setCatalog("changed");
    const change = await call("approve", "POST", { id, body: { candidateHash: originalHash, revision: 1 } });
    assert.equal(change.status, 409);
    const approvedHash = change.body.candidateHash;
    assert.equal((await call("approve", "POST", { id, body: { candidateHash: approvedHash, revision: 1 } })).status, 200);

    const staleCatalog = await call("permissions", "PUT", { id, body: { toolName: "echo", mode: "always", approvedHash: originalHash, revision: 1 } });
    assert.equal(staleCatalog.status, 409, "the old catalog cannot grant permission");
    assert.equal(sqlite.prepare("SELECT count(*) FROM mcp_tool_permissions WHERE server_id = ?").pluck().get(id), 0);

    assert.equal((await call("server", "PATCH", { id, body: { url: generic.urls.other, bearerToken: generic.otherBearer } })).status, 200);
    assert.equal((await call("approve", "POST", { id, body: { candidateHash: approvedHash, revision: 2 } })).status, 200);
    const staleConnection = await call("permissions", "PUT", { id, body: { toolName: "echo", mode: "always", approvedHash, revision: 1 } });
    assert.equal(staleConnection.status, 409, "the old connection cannot grant permission even with the same catalog");
    assert.equal(sqlite.prepare("SELECT count(*) FROM mcp_tool_permissions WHERE server_id = ?").pluck().get(id), 0);
    assert.equal((await call("permissions", "PUT", { id, body: { toolName: "echo", mode: "always", approvedHash, revision: 2 } })).status, 200);
  } finally {
    generic.setCatalog("original");
    await call("server", "DELETE", { id });
  }
});

test("a rename cannot expose the server's saved bearer credential", async () => {
  signIn(admin);
  const id = await add();
  try {
    const refused = await call("server", "PATCH", { id, body: { label: generic.bearer } });
    assert.equal(refused.status, 400);
    assert.equal(refused.raw.includes(generic.bearer), false);
    const listed = await call("servers", "GET");
    assert.equal(listed.raw.includes(generic.bearer), false);
    assert.equal(listed.body.servers.find((server: { id: string }) => server.id === id).label, "Fixture");
  } finally {
    await call("server", "DELETE", { id });
  }
});

test("a failed connection test settles unsent calls and removes tools until a successful retest", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  signIn(admin);
  const id = await reviewed();
  try {
    const aliases = Object.keys(mcpToolsForTurn(admin.id, "private")).sort();
    assert.equal(aliases.length, 3);
    insertCall("health-waiting", id, "echo", "waiting");
    insertCall("health-allowed", id, "echo", "allowed");
    insertCall("health-sent", id, "echo", "dispatching");

    const before = generic.calls.length;
    generic.setDelivery("fail-list");
    t.mock.timers.tick(10_000);
    const failure = await call("test", "POST", { id });
    assert.deepEqual([failure.status, failure.body], [502, { error: "Unreachable" }]);
    assert.deepEqual(Object.keys(mcpToolsForTurn(admin.id, "private")), [], "the failed server offers no tools");
    const unsent = { status: "not-sent", reason: "unreachable" };
    assert.deepEqual(callRow("health-waiting"), unsent);
    assert.deepEqual(callRow("health-allowed"), unsent);
    assert.deepEqual(callRow("health-sent"), { status: "dispatching", reason: null });

    generic.setDelivery("normal");
    t.mock.timers.tick(10_000);
    assert.equal((await call("test", "POST", { id })).status, 200);
    assert.deepEqual(Object.keys(mcpToolsForTurn(admin.id, "private")).sort(), aliases);
    assert.deepEqual(callRow("health-waiting"), unsent, "recovery only permits new calls");
    assert.equal(generic.calls.length, before);
  } finally {
    generic.setDelivery("normal");
    await call("server", "DELETE", { id });
  }
});

test("catalog review refuses definitions containing a known fixture credential", async () => {
  signIn(admin);
  const id = await add();
  try {
    generic.setCatalog("sensitive-definition");
    const tested = await call("test", "POST", { id });
    const approved = await call("approve", "POST", { id, body: { candidateHash: "0".repeat(64), revision: 1 } });
    assert.deepEqual([tested.status, approved.status], [502, 502]);
    assert.equal(tested.raw.includes(generic.bearer) || approved.raw.includes(generic.bearer), false);
    const listed = await call("servers", "GET");
    assert.equal(listed.raw.includes(generic.bearer), false);
    const persisted = sqlite.prepare("SELECT candidate_definitions IS NOT NULL OR approved_definitions IS NOT NULL FROM mcp_servers WHERE id = ?").pluck().get(id);
    assert.equal(persisted, 0);
    assert.deepEqual(Object.keys(mcpToolsForTurn(admin.id, "private")), []);
  } finally {
    generic.setCatalog("original");
    await call("server", "DELETE", { id });
  }
});

test("a previously stored catalog containing a known credential is withheld from Tools and chat", async () => {
  signIn(admin);
  const id = await reviewed();
  try {
    sqlite.prepare(`UPDATE mcp_servers
      SET candidate_definitions = json_set(candidate_definitions, '$[0].description', ?),
          approved_definitions = json_set(approved_definitions, '$[0].description', ?)
      WHERE id = ?`).run(generic.bearer, generic.bearer, id);
    const listing = await call("servers", "GET");
    assert.equal(listing.status, 200);
    assert.equal(listing.raw.includes(generic.bearer), false);
    const stored = listing.body.servers.find((server: { id: string }) => server.id === id);
    assert.equal(stored.candidate, null);
    assert.deepEqual(stored.tools, []);
    assert.deepEqual(Object.keys(mcpToolsForTurn(admin.id, "private")), []);
  } finally {
    await call("server", "DELETE", { id });
  }
});

test("renaming keeps the pin; replacing the URL or credential starts over and expires unsent calls", async () => {
  signIn(admin);
  const id = await reviewed();
  try {
    assert.equal((await call("permissions", "PUT", { id, body: permissionBody(id, "echo", "always") })).status, 200);
    const renamed = await call("server", "PATCH", { id, body: { label: "Renamed" } });
    assert.equal(renamed.status, 200);
    assert.deepEqual([renamed.body.server.label, renamed.body.server.revision, renamed.body.server.catalogState, renamed.body.server.tools.length], ["Renamed", 1, "ready", 3]);
    insertCall("before-replace", id, "delete_note", "waiting");
    assert.equal((await call("server", "PATCH", { id, body: { url: generic.urls.other } })).status, 400, "a new URL needs a new token");
    const replaced = await call("server", "PATCH", { id, body: { url: generic.urls.other, bearerToken: generic.otherBearer } });
    assert.equal(replaced.status, 200, replaced.raw);
    assert.deepEqual([replaced.body.server.revision, replaced.body.server.catalogState, replaced.body.server.tools, replaced.body.server.candidate], [2, "new", [], null]);
    assert.equal(replaced.raw.includes(generic.otherBearer), false);
    assert.equal(sqlite.prepare("SELECT count(*) FROM mcp_tool_permissions WHERE server_id = ?").pluck().get(id), 0);
    assert.deepEqual(callRow("before-replace"), { status: "expired", reason: "connection-changed" });
    const tested = await call("test", "POST", { id });
    assert.equal(tested.status, 200, tested.raw);
    assert.equal(tested.body.revision, 2);
    const oldRevision = await call("approve", "POST", { id, body: { candidateHash: tested.body.candidateHash, revision: 1 } });
    assert.equal(oldRevision.status, 409, "a review of the old connection cannot publish");
  } finally {
    await call("server", "DELETE", { id });
  }
});

test("disconnecting removes the server and its choices, expires unsent calls and keeps their rows", async () => {
  signIn(admin);
  const id = await reviewed();
  await call("permissions", "PUT", { id, body: permissionBody(id, "echo", "off") });
  insertCall("pending-delete", id, "echo", "allowed");
  assert.equal((await call("server", "DELETE", { id })).status, 204);
  assert.equal(sqlite.prepare("SELECT count(*) FROM mcp_servers WHERE id = ?").pluck().get(id), 0);
  assert.equal(sqlite.prepare("SELECT count(*) FROM mcp_tool_permissions WHERE server_id = ?").pluck().get(id), 0);
  assert.deepEqual(callRow("pending-delete"), { status: "expired", reason: "disconnected" });
  assert.equal((await call("server", "DELETE", { id })).status, 404);
});

test("a tested list that differs from the pin marks the server Changed until the next approval", async () => {
  signIn(admin);
  const id = await reviewed();
  try {
    await call("permissions", "PUT", { id, body: permissionBody(id, "echo", "always") });
    await call("permissions", "PUT", { id, body: permissionBody(id, "delete_note", "off") });
    insertCall("before-drift", id, "inject", "waiting");
    generic.setCatalog("changed");
    // Each server may be tested once per 10 seconds, so the drift test uses the approval path, which re-lists.
    const stale = await call("approve", "POST", { id, body: { candidateHash: "0".repeat(64), revision: 1 } });
    assert.equal(stale.status, 409);
    assert.deepEqual(stale.body.diff, { added: ["inspect_note"], changed: ["echo"], removed: [] });
    assert.deepEqual(callRow("before-drift"), { status: "expired", reason: "catalog-changed" });
    const listed = (await call("servers", "GET")).body.servers.find((server: { id: string }) => server.id === id);
    assert.equal(listed.catalogState, "changed");
    generic.setCatalog("original");
    const reverted = await call("approve", "POST", { id, body: { candidateHash: "0".repeat(64), revision: 1 } });
    assert.equal(reverted.status, 409);
    assert.equal((await call("servers", "GET")).body.servers.find((server: { id: string }) => server.id === id).catalogState, "changed", "Changed stays latched after a revert");
    generic.setCatalog("changed");
    const fresh = await call("approve", "POST", { id, body: { candidateHash: "0".repeat(64), revision: 1 } });
    const approved = await call("approve", "POST", { id, body: { candidateHash: fresh.body.candidateHash, revision: 1 } });
    assert.equal(approved.status, 200, approved.raw);
    const modes = Object.fromEntries(approved.body.server.tools.map((tool: { name: string; mode: string }) => [tool.name, tool.mode]));
    assert.deepEqual(modes, { delete_note: "off", echo: "ask", inject: "ask", inspect_note: "ask" }, "a changed Always tool returns to Ask");
  } finally {
    generic.setCatalog("original");
    await call("server", "DELETE", { id });
  }
});

test("connection tests are limited, and failures show one fixed error", async () => {
  signIn(admin);
  const id = await add();
  const redirect = await add({ ...bearer(), url: generic.urls.redirect });
  const oversized = await add({ label: "Big", url: generic.urls.none, authKind: "none" });
  try {
    assert.equal((await call("test", "POST", { id })).status, 200);
    const again = await call("test", "POST", { id });
    assert.equal(again.status, 429);
    assert.ok(Number(again.retryAfter) >= 1);

    const before = generic.requests.length;
    const refused = await call("test", "POST", { id: redirect });
    assert.equal(refused.status, 502);
    assert.deepEqual(refused.body, { error: "Redirect refused" });
    assert.equal(generic.requests.slice(before).some((entry) => entry.endpoint === "/generic/other"), false);

    generic.setCatalog("oversized");
    const big = await call("test", "POST", { id: oversized });
    assert.deepEqual([big.status, big.body], [502, { error: "Too many tools" }]);
    const listed = (await call("servers", "GET")).body.servers.find((server: { id: string }) => server.id === oversized);
    assert.deepEqual([listed.error, listed.candidate, listed.catalogState], ["Too many tools", null, "new"]);
  } finally {
    generic.setCatalog("original");
    for (const server of [id, redirect, oversized]) await call("server", "DELETE", { id: server });
  }
});

test("a hosting policy that now excludes the saved URL blocks the test before any request", async () => {
  signIn(admin);
  hosting("personal");
  const id = await add({ label: "Local", url: generic.urls.none, authKind: "none" });
  try {
    hosting("community");
    const seen = generic.requests.length;
    const blocked = await call("test", "POST", { id });
    assert.deepEqual([blocked.status, blocked.body], [502, { error: "Blocked address" }]);
    assert.equal(generic.requests.length, seen);
  } finally {
    hosting("personal");
    await call("server", "DELETE", { id });
  }
});

test("sign-in answers only for the owner's OAuth server, which needs sign-in before a test", async () => {
  signIn(admin);
  const none = await add({ label: "None", url: generic.urls.none, authKind: "none" });
  const oauth = await add({ label: "OAuth", url: generic.urls.oauth, authKind: "oauth" });
  try {
    assert.equal((await call("sign-in", "POST", { id: none })).status, 400);
    const signedOut = await call("test", "POST", { id: oauth });
    assert.deepEqual([signedOut.status, signedOut.body], [502, { error: "Sign in again" }]);
  } finally {
    for (const id of [none, oauth]) await call("server", "DELETE", { id });
  }
});
