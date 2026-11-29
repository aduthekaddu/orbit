import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test, { after, before } from "node:test";
import { startMockMcp, type GenericMockMcp, type MockMcp } from "../../../../../../scripts/qa/mock-mcp.mjs";
import { getDb } from "@/lib/db";
import { user } from "@/lib/db/schema";
import { openOAuth } from "@/lib/mcp/auth";
import { getServer } from "@/lib/mcp/store";
import { parseViewer, type Viewer } from "@/lib/policy";

// The routes read the session from request headers, which need a Next.js request scope. This stub returns the
// user and browser session a test signs in as, or no session.
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-mcp-oauth-routes-"));
const sessionStub = path.join(stubDir, "session.cjs");
fs.writeFileSync(sessionStub, `exports.sessionFrom = async () => globalThis.__orbitSignedIn ?? null;
exports.unauthorized = () => Response.json({ error: "Unauthorized" }, { status: 401 });`);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/session") return { url: pathToFileURL(sessionStub).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const signedIn = globalThis as { __orbitSignedIn?: { user: Viewer; session: { id: string } } | null };

const sqlite = getDb().$client;
const admin = parseViewer({ id: "oauth-admin", role: "admin" });
const member = parseViewer({ id: "oauth-member", role: "member" });
const base = "http://127.0.0.1:3998";
const savedEnv = { BETTER_AUTH_URL: process.env.BETTER_AUTH_URL, ORBIT_PUBLIC_URL: process.env.ORBIT_PUBLIC_URL };
const logged: string[] = [];
const consoleMethods = ["log", "info", "warn", "error", "debug"] as const;
const originalConsole = Object.fromEntries(consoleMethods.map((name) => [name, console[name]]));

let mock: MockMcp & { generic: GenericMockMcp };
let generic: GenericMockMcp;

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
const routeFiles = { servers: "../../servers/route", "sign-in": "../../servers/[id]/sign-in/route", callback: "./route" } as const;

before(async () => {
  process.env.BETTER_AUTH_URL = base;
  delete process.env.ORBIT_PUBLIC_URL;
  for (const name of consoleMethods) console[name] = (...args: unknown[]) => { logged.push(args.map(String).join(" ")); };
  mock = await startMockMcp({ generic: true });
  generic = mock.generic;
  for (const viewer of [admin, member]) {
    getDb().insert(user).values({ id: viewer.id, name: viewer.id, email: `${viewer.id}@orbit.test`, role: viewer.role }).run();
  }
});

after(async () => {
  hooks.deregister();
  Object.assign(console, originalConsole);
  await mock?.close();
  sqlite.close();
  fs.rmSync(stubDir, { recursive: true, force: true });
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function signIn(viewer: Viewer | null, session = "browser-a") {
  signedIn.__orbitSignedIn = viewer ? { user: viewer, session: { id: `${viewer.id}:${session}` } } : null;
}

async function call(route: keyof typeof routeFiles, method: string, input: { id?: string; body?: unknown; url?: string } = {}) {
  const exports = await import(routeFiles[route]) as Record<string, Handler>;
  const headers = new Headers();
  if (input.body !== undefined) headers.set("content-type", "application/json");
  const response = await exports[method](new Request(input.url ?? `${base}/api/mcp/${route}`, {
    method, headers, body: input.body === undefined ? undefined : JSON.stringify(input.body),
  }), { params: Promise.resolve<Record<string, string>>(input.id ? { id: input.id } : {}) });
  return { status: response.status, headers: response.headers, raw: await response.text() };
}

async function addOAuth() {
  const created = await call("servers", "POST", { body: { label: "OAuth fixture", url: generic.urls.oauth, authKind: "oauth" } });
  assert.equal(created.status, 201, created.raw);
  return JSON.parse(created.raw).id as string;
}

/** Starts sign-in through the route and follows the fixture issuer back to Orbit's callback URL. */
async function authorize(id: string) {
  const started = await call("sign-in", "POST", { id });
  assert.equal(started.status, 200, started.raw);
  assert.equal(started.headers.get("cache-control"), "no-store");
  const body = JSON.parse(started.raw);
  assert.deepEqual(Object.keys(body), ["authorizationUrl"], "the browser gets only the authorization URL");
  const answer = await fetch(body.authorizationUrl, { redirect: "manual" });
  assert.equal(answer.status, 302);
  const callback = answer.headers.get("location")!;
  assert.equal(new URL(callback).origin, base);
  return { started: started.raw, callback };
}

test("the callback signs the owner in once, redirects to Tools and never shows a credential", async () => {
  signIn(admin);
  const id = await addOAuth();
  const { started, callback } = await authorize(id);
  const tokenRequests = generic.tokenRequests();

  signIn(member);
  const foreign = await call("callback", "GET", { url: callback });
  assert.deepEqual([foreign.status, foreign.headers.get("location")], [303, `${base}/tools?mcpSignIn=failed`]);
  signIn(admin, "browser-b");
  const otherBrowser = await call("callback", "GET", { url: callback });
  assert.deepEqual([otherBrowser.status, otherBrowser.headers.get("location")], [303, `${base}/tools?mcpSignIn=failed`]);
  assert.equal(generic.tokenRequests(), tokenRequests, "another account or browser session exchanges nothing");

  signIn(admin);
  const done = await call("callback", "GET", { url: callback });
  assert.equal(done.status, 303);
  assert.equal(done.headers.get("location"), `${base}/tools?mcpSignIn=done&server=${id}`);
  assert.equal(done.headers.get("cache-control"), "no-store");
  assert.equal(done.raw, "");
  assert.equal(generic.tokenRequests(), tokenRequests + 1);
  const replay = await call("callback", "GET", { url: callback });
  assert.deepEqual([replay.status, replay.headers.get("location")], [303, `${base}/tools?mcpSignIn=failed`]);
  assert.equal(generic.tokenRequests(), tokenRequests + 1, "a replay exchanges nothing");

  const listed = await call("servers", "GET");
  const server = JSON.parse(listed.raw).servers.find((entry: { id: string }) => entry.id === id);
  assert.deepEqual([server.authKind, server.authSet], ["oauth", true]);
  const row = getServer(admin.id, id)!;
  const tokens = openOAuth(row)!.tokens!;
  const secrets = [tokens.accessToken, tokens.refreshToken!];
  for (const text of [started, done.raw, done.headers.get("location")!, replay.headers.get("location")!, listed.raw, ...logged]) {
    for (const secret of secrets) assert.equal(text.includes(secret), false, "no response or log line holds a credential");
  }
  assert.equal(sqlite.prepare("SELECT auth FROM mcp_servers WHERE id = ?").pluck().get(id)?.toString().includes(tokens.accessToken), false, "the stored tokens are encrypted");
});

test("a callback without a matching state, or with bad input, returns to Tools with the sign-in error", async () => {
  signIn(admin);
  const tokenRequests = generic.tokenRequests();
  for (const query of ["", "?code=unknown", "?state=unknown&code=unknown", `?state=${"x".repeat(600)}`, "?error=access_denied"]) {
    const answer = await call("callback", "GET", { url: `${base}/api/mcp/oauth/callback${query}` });
    assert.deepEqual([answer.status, answer.headers.get("location")], [303, `${base}/tools?mcpSignIn=failed`], query);
  }
  assert.equal(generic.tokenRequests(), tokenRequests);
});

test("sign-in under a public policy is refused before any request", async () => {
  signIn(admin);
  const id = await addOAuth();
  sqlite.prepare("UPDATE instance_settings SET hosting_mode = 'community'").run();
  try {
    const seen = generic.requests.length;
    const refused = await call("sign-in", "POST", { id });
    assert.deepEqual([refused.status, JSON.parse(refused.raw)], [502, { error: "Blocked address" }]);
    assert.equal(generic.requests.length, seen);
  } finally {
    sqlite.prepare("UPDATE instance_settings SET hosting_mode = 'personal'").run();
  }
});
