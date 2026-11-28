import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import test, { after, before } from "node:test";
import { startMockMcp, type GenericMockMcp, type MockMcp } from "../../../scripts/qa/mock-mcp.mjs";
import { getDb } from "../db";
import { chats, user } from "../db/schema";
import { authHeaders, authReady, authSecrets, McpAuthError, OAuthRequestError, openOAuth, sealAuth } from "./auth";
import { claimCall, decideCall, recordCall } from "./calls";
import { discoverCatalog } from "./discover";
import { beginSignIn, completeSignIn, OAUTH_CALLBACK_PATH, pkcePair, stateHash } from "./oauth";
import { approveCatalog, createServer, getServer, serverView, setToolMode, updateServer, type McpServerRecord } from "./store";

const sqlite = getDb().$client;
const owner = "oauth-owner";
const other = "oauth-other";
const session = "session-owner";
const callbackBase = "http://127.0.0.1:3999";
const savedEnv = { BETTER_AUTH_URL: process.env.BETTER_AUTH_URL, ORBIT_PUBLIC_URL: process.env.ORBIT_PUBLIC_URL };

let mock: MockMcp & { generic: GenericMockMcp };
let generic: GenericMockMcp;

before(async () => {
  process.env.BETTER_AUTH_URL = callbackBase;
  delete process.env.ORBIT_PUBLIC_URL;
  mock = await startMockMcp({ generic: true });
  generic = mock.generic;
  for (const id of [owner, other]) getDb().insert(user).values({ id, name: id, email: `${id}@orbit.test`, role: id === owner ? "admin" : "member" }).run();
});

after(async () => {
  await mock?.close();
  sqlite.close();
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function addOAuth(url = generic.urls.oauth): string {
  const created = createServer(owner, "private", { label: "OAuth fixture", url, authKind: "oauth" });
  assert.ok(created.ok);
  return created.server.id;
}

const record = (id: string): McpServerRecord => getServer(owner, id)!;
const stateColumns = (id: string) => sqlite.prepare("SELECT oauth_state_hash AS hash, oauth_state_expires_at AS expires FROM mcp_servers WHERE id = ?").get(id) as { hash: string | null; expires: number | null };

/** Begins sign-in and follows the fixture issuer's redirect, as the browser would. */
async function authorize(id: string, sessionId = session) {
  const started = await beginSignIn(record(id), sessionId, "private");
  assert.equal(started.kind, "started", JSON.stringify(started));
  const authorization = new URL(started.kind === "started" ? started.authorizationUrl : "");
  const answer = await fetch(authorization, { redirect: "manual" });
  assert.equal(answer.status, 302);
  const callback = new URL(answer.headers.get("location")!);
  return { authorization, callback, state: callback.searchParams.get("state")!, code: callback.searchParams.get("code")! };
}

async function signedIn(id: string) {
  const { state, code } = await authorize(id);
  assert.deepEqual(await completeSignIn({ userId: owner, sessionId: session, network: "private", state, code }), { kind: "signed-in", serverId: id });
}

function expireAccess(id: string, change: { refreshToken?: string } = {}) {
  const row = record(id);
  const blob = openOAuth(row)!;
  const tokens = { ...blob.tokens!, expiresAt: Date.now() - 1_000, ...change };
  sqlite.prepare("UPDATE mcp_servers SET auth = ? WHERE id = ?").run(sealAuth(owner, id, { ...blob, tokens }), id);
}

test("PKCE uses S256 and the stored state hash binds the browser session", () => {
  const { verifier, challenge } = pkcePair();
  assert.match(verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(challenge, createHash("sha256").update(verifier).digest("base64url"));
  assert.notEqual(pkcePair().verifier, verifier);
  const hash = stateHash("state-value", "session-a");
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hash, stateHash("state-value", "session-a"));
  assert.notEqual(hash, stateHash("state-value", "session-b"), "another session's hash differs");
  assert.notEqual(hash, stateHash("state-valuf", "session-a"));
  assert.equal(hash.includes("state-value"), false);
});

test("sign-in discovers the fixture issuer, exchanges the code once and sends the token only to its server", async () => {
  const id = addOAuth();
  assert.equal(authReady(record(id)), false);
  const tokenRequests = generic.tokenRequests();
  const { authorization, state, code } = await authorize(id);
  const fixture = new URL(generic.urls.oauth).origin;
  assert.equal(authorization.origin, fixture);
  const params = Object.fromEntries(authorization.searchParams);
  assert.equal(params.response_type, "code");
  assert.equal(params.code_challenge_method, "S256");
  assert.match(params.code_challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(params.resource, generic.urls.oauth, "the token is requested for the server URL");
  assert.equal(params.redirect_uri, `${callbackBase}${OAUTH_CALLBACK_PATH}`);
  assert.equal(params.state, state);
  const saved = sqlite.prepare("SELECT auth FROM mcp_servers WHERE id = ?").pluck().get(id) as string;
  assert.equal(stateColumns(id).hash, stateHash(state, session), "only the state's hash is indexed");
  assert.ok(stateColumns(id).expires! > Date.now());
  assert.equal(saved.includes(state) || saved.includes(params.client_id), false, "the client and verifier are encrypted");

  assert.deepEqual(await completeSignIn({ userId: owner, sessionId: session, network: "private", state, code }), { kind: "signed-in", serverId: id });
  assert.equal(generic.tokenRequests(), tokenRequests + 1);
  assert.deepEqual(stateColumns(id), { hash: null, expires: null });
  const row = record(id);
  assert.equal(authReady(row), true);
  const tokens = openOAuth(row)!.tokens!;
  assert.equal(tokens.grant.resource, generic.urls.oauth);
  assert.deepEqual(authSecrets(row).slice(0, 2), [tokens.accessToken, tokens.refreshToken]);
  assert.equal(openOAuth(row)!.pending, undefined, "the spent verifier is gone");

  const seen = generic.requests.length;
  const found = await discoverCatalog(row, "private");
  assert.ok(found.ok);
  assert.equal(found.tools.length, 3);
  assert.equal(generic.tokenRequests(), tokenRequests + 1, "a fresh token needs no refresh");
  assert.ok(generic.requests.slice(seen).every((entry) => entry.endpoint === "/generic/oauth" && entry.credentialMatched));
});

test("two concurrent callbacks with one state exchange the code once", async () => {
  const id = addOAuth();
  const { state, code } = await authorize(id);
  const tokenRequests = generic.tokenRequests();
  const input = { userId: owner, sessionId: session, network: "private" as const, state, code };
  const outcomes = await Promise.all([completeSignIn(input), completeSignIn(input)]);
  assert.deepEqual(outcomes.map((outcome) => outcome.kind).sort(), ["failed", "signed-in"]);
  assert.equal(generic.tokenRequests(), tokenRequests + 1);
  assert.deepEqual(await completeSignIn(input), { kind: "failed" }, "a replay finds no state");
  assert.equal(generic.tokenRequests(), tokenRequests + 1);
});

test("a callback from another session or account exchanges nothing and leaves the state for the owner", async () => {
  const id = addOAuth();
  const { state, code } = await authorize(id);
  const tokenRequests = generic.tokenRequests();
  const hash = stateColumns(id).hash;
  assert.deepEqual(await completeSignIn({ userId: owner, sessionId: "session-elsewhere", network: "private", state, code }), { kind: "failed" });
  assert.deepEqual(await completeSignIn({ userId: other, sessionId: session, network: "private", state, code }), { kind: "failed" });
  assert.equal(generic.tokenRequests(), tokenRequests);
  assert.equal(stateColumns(id).hash, hash, "the owner's state is not spent");
  assert.equal(authReady(record(id)), false);
  assert.deepEqual(await completeSignIn({ userId: owner, sessionId: session, network: "private", state, code }), { kind: "signed-in", serverId: id });
  assert.equal(generic.tokenRequests(), tokenRequests + 1);
});

test("an expired state, an issuer error or a wrong issuer exchanges nothing", async () => {
  const id = addOAuth();
  const expired = await authorize(id);
  sqlite.prepare("UPDATE mcp_servers SET oauth_state_expires_at = ? WHERE id = ?").run(Date.now() - 1, id);
  const tokenRequests = generic.tokenRequests();
  assert.deepEqual(await completeSignIn({ userId: owner, sessionId: session, network: "private", state: expired.state, code: expired.code }), { kind: "failed" });
  const denied = await authorize(id);
  assert.deepEqual(await completeSignIn({ userId: owner, sessionId: session, network: "private", state: denied.state, error: "access_denied" }), { kind: "failed", serverId: id });
  const mixed = await authorize(id);
  assert.deepEqual(await completeSignIn({ userId: owner, sessionId: session, network: "private", state: mixed.state, code: mixed.code, iss: "https://issuer.example" }), { kind: "failed", serverId: id });
  assert.equal(generic.tokenRequests(), tokenRequests);
  assert.equal(authReady(record(id)), false);
});

test("an expired access token refreshes once during setup; a refused refresh asks to sign in again", async () => {
  const id = addOAuth();
  await signedIn(id);
  expireAccess(id);
  const tokenRequests = generic.tokenRequests();
  const [first, second] = await Promise.all([authHeaders(record(id), "private"), authHeaders(record(id), "private")]);
  assert.equal(generic.tokenRequests(), tokenRequests + 1, "concurrent setups share one refresh");
  const refreshed = openOAuth(record(id))!.tokens!;
  assert.deepEqual([first, second], [{ Authorization: `Bearer ${refreshed.accessToken}` }, { Authorization: `Bearer ${refreshed.accessToken}` }]);
  assert.ok(refreshed.expiresAt! > Date.now() + 60_000);
  assert.ok((await discoverCatalog(record(id), "private")).ok);

  expireAccess(id, { refreshToken: "refused-refresh-token" });
  await assert.rejects(authHeaders(record(id), "private"), (error: unknown) => error instanceof McpAuthError && error.message === "Sign in again");
  assert.equal(generic.tokenRequests(), tokenRequests + 2);
  assert.equal(serverView(record(id)).authSet, false, "Tools offers Sign in after the issuer rejects the saved grant");
  const seen = generic.requests.length;
  assert.deepEqual(await discoverCatalog(record(id), "private"), { ok: false, code: "sign-in" });
  assert.equal(generic.requests.length, seen, "a failed refresh opens no connection");
  assert.equal(generic.tokenRequests(), tokenRequests + 2, "the rejected refresh token is not reused");
  await signedIn(id);
  assert.ok((await discoverCatalog(record(id), "private")).ok, "sign-in recovers from the rejected grant");
});

test("a public policy refuses the loopback issuer and token endpoint before any request", async () => {
  const id = addOAuth();
  const seen = generic.requests.length;
  const tokenRequests = generic.tokenRequests();
  assert.deepEqual(await beginSignIn(record(id), session, "public"), { kind: "failed", error: "Blocked address" });
  assert.equal(generic.requests.length, seen);
  await signedIn(id);
  expireAccess(id);
  const before = generic.tokenRequests();
  await assert.rejects(authHeaders(record(id), "public"), (error: unknown) => error instanceof OAuthRequestError && error.code === "blocked");
  assert.equal(generic.tokenRequests(), before, "the refresh never reached the loopback token endpoint");
  assert.equal(before, tokenRequests + 1);
});

test("replacing the URL or auth kind drops the tokens; the replacement never receives them", async () => {
  const moved = addOAuth();
  await signedIn(moved);
  assert.ok(updateServer(owner, moved, "private", { url: generic.urls.other }).ok);
  assert.equal(authReady(record(moved)), false);
  const seen = generic.requests.length;
  assert.deepEqual(await discoverCatalog(record(moved), "private"), { ok: false, code: "sign-in" });
  const kind = addOAuth();
  await signedIn(kind);
  assert.ok(updateServer(owner, kind, "private", { authKind: "none" }).ok);
  assert.deepEqual(await discoverCatalog(record(kind), "private"), { ok: false, code: "credentials" });
  const after = generic.requests.slice(seen);
  assert.ok(after.length > 0);
  assert.ok(after.every((entry) => !entry.headers.includes("authorization")), "no old token reaches the replacement");
  assert.equal(after.some((entry) => entry.endpoint === "/generic/other"), false);
});

// A second issuer whose metadata the test sets, to check each discovered URL against the network policy.
async function issuerFixture() {
  const config = {
    resource: "", issuer: "", tokenEndpoint: "", redirectMetadata: false,
    expiresIn: 3_600, canRefresh: true, beforeRefresh: async (response: http.ServerResponse) => !response.destroyed,
  };
  let refreshRequests = 0;
  const server = http.createServer(async (request, response) => {
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const json = (body: unknown) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (request.url === "/mcp") {
      response.writeHead(401, { "www-authenticate": `Bearer resource_metadata="${origin}/metadata"` }).end();
    } else if (request.url === "/metadata") {
      if (config.redirectMetadata) response.writeHead(302, { location: "http://127.0.0.1:1/metadata" }).end();
      else json({ resource: config.resource || `${origin}/mcp`, authorization_servers: [config.issuer || origin] });
    } else if (request.url === "/.well-known/oauth-authorization-server") {
      json({
        issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: config.tokenEndpoint || `${origin}/token`,
        registration_endpoint: `${origin}/register`, code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"],
      });
    } else if (request.url === "/register" && request.method === "POST") {
      response.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify({ client_id: "issuer-fixture-client", token_endpoint_auth_method: "none" }));
    } else if (request.url === "/token" && request.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const form = new URLSearchParams(Buffer.concat(chunks).toString());
      if (form.get("grant_type") === "refresh_token") {
        refreshRequests += 1;
        if (!await config.beforeRefresh(response) || response.destroyed) return;
      }
      json({
        token_type: "Bearer", expires_in: config.expiresIn, access_token: randomUUID(),
        ...(config.canRefresh ? { refresh_token: randomUUID() } : {}),
      });
    } else {
      response.writeHead(404).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  async function signIn(id: string) {
    const started = await beginSignIn(record(id), session, "private");
    assert.equal(started.kind, "started");
    const state = new URL(started.authorizationUrl).searchParams.get("state")!;
    const outcome = await completeSignIn({ userId: owner, sessionId: session, network: "private", state, code: "fixture-code" });
    assert.equal(outcome.kind, "signed-in");
  }
  return { origin, config, signIn, refreshRequests: () => refreshRequests, close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }) };
}

test("a 60-second OAuth token works immediately after sign-in and refresh", async () => {
  const fixture = await issuerFixture();
  try {
    fixture.config.expiresIn = 60;
    const id = addOAuth(`${fixture.origin}/mcp`);
    await fixture.signIn(id);
    assert.ok((await authHeaders(record(id), "private")).Authorization);
    assert.equal(fixture.refreshRequests(), 0);
    expireAccess(id);
    assert.ok((await authHeaders(record(id), "private")).Authorization);
    assert.ok((await authHeaders(record(id), "private")).Authorization);
    assert.equal(fixture.refreshRequests(), 1);
  } finally {
    await fixture.close();
  }
});

test("an OAuth access token without a refresh token works until expiry", async () => {
  const fixture = await issuerFixture();
  try {
    fixture.config.expiresIn = 30;
    fixture.config.canRefresh = false;
    const id = addOAuth(`${fixture.origin}/mcp`);
    await fixture.signIn(id);
    assert.ok((await authHeaders(record(id), "private")).Authorization);
    expireAccess(id);
    await assert.rejects(authHeaders(record(id), "private"), McpAuthError);
    assert.equal(fixture.refreshRequests(), 0);
  } finally {
    await fixture.close();
  }
});

test("aborting the first OAuth refresh waiter does not cancel a concurrent waiter", { timeout: 5_000 }, async () => {
  const fixture = await issuerFixture();
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const controller = new AbortController();
  try {
    fixture.config.beforeRefresh = async () => {
      arrived.resolve();
      await release.promise;
      return true;
    };
    const id = addOAuth(`${fixture.origin}/mcp`);
    await fixture.signIn(id);
    expireAccess(id);
    const stopped = assert.rejects(authHeaders(record(id), "private", controller.signal), { name: "AbortError" });
    await arrived.promise;
    const survivor = authHeaders(record(id), "private");
    const survivingAuthorization = survivor.then((headers) => Boolean(headers.Authorization), () => false);
    controller.abort();
    await stopped;
    release.resolve();
    assert.equal(await survivingAuthorization, true);
    assert.equal(fixture.refreshRequests(), 1);
  } finally {
    release.resolve();
    await fixture.close();
  }
});

test("a refresh waiter never receives credentials for a replaced endpoint", { timeout: 5_000 }, async () => {
  const fixture = await issuerFixture();
  const replacement = await issuerFixture();
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  try {
    fixture.config.beforeRefresh = async () => {
      arrived.resolve();
      await release.promise;
      return true;
    };
    const id = addOAuth(`${fixture.origin}/mcp`);
    await fixture.signIn(id);
    expireAccess(id);
    const first = authHeaders(record(id), "private").then(() => false, (error: unknown) => error instanceof McpAuthError);
    await arrived.promise;
    const second = authHeaders(record(id), "private").then(() => false, (error: unknown) => error instanceof McpAuthError);
    assert.ok(updateServer(owner, id, "private", { url: `${replacement.origin}/mcp` }).ok);
    await replacement.signIn(id);
    release.resolve();
    assert.deepEqual(await Promise.all([first, second]), [true, true]);
    assert.ok((await authHeaders(record(id), "private")).Authorization);
    assert.equal(replacement.refreshRequests(), 0);
  } finally {
    release.resolve();
    await Promise.all([fixture.close(), replacement.close()]);
  }
});

test("a temporary OAuth refresh failure uses the saved access token until expiry", async (t) => {
  const fixture = await issuerFixture();
  try {
    const id = addOAuth(`${fixture.origin}/mcp`);
    await fixture.signIn(id);
    const initial = await authHeaders(record(id), "private");
    const expiresAt = openOAuth(record(id))?.tokens?.expiresAt;
    assert.ok(expiresAt);
    let now = expiresAt - 1_000;
    t.mock.method(Date, "now", () => now);
    fixture.config.beforeRefresh = async (response) => {
      response.writeHead(503).end();
      return false;
    };

    const fallback = await authHeaders(record(id), "private");
    assert.ok(fallback.Authorization === initial.Authorization, "setup uses the unexpired access token");
    assert.equal(fixture.refreshRequests(), 1);
    now = expiresAt;
    await assert.rejects(authHeaders(record(id), "private"), (error: unknown) => error instanceof OAuthRequestError && error.code === "unreachable");
    assert.equal(fixture.refreshRequests(), 2);
  } finally {
    await fixture.close();
  }
});

test("a failed early OAuth refresh respects cancellation and connection replacement", { timeout: 5_000 }, async (t) => {
  const fixture = await issuerFixture();
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const controller = new AbortController();
  try {
    const id = addOAuth(`${fixture.origin}/mcp`);
    await fixture.signIn(id);
    const expiresAt = openOAuth(record(id))?.tokens?.expiresAt;
    assert.ok(expiresAt);
    t.mock.method(Date, "now", () => expiresAt - 1_000);
    fixture.config.beforeRefresh = async (response) => {
      arrived.resolve();
      await release.promise;
      response.writeHead(503).end();
      return false;
    };

    const row = record(id);
    const cancelled = assert.rejects(authHeaders(row, "private", controller.signal), { name: "AbortError" });
    await arrived.promise;
    const replaced = assert.rejects(authHeaders(row, "private"), (error: unknown) => error instanceof OAuthRequestError && error.code === "unreachable");
    controller.abort();
    await cancelled;
    assert.ok(updateServer(owner, id, "private", { authKind: "none" }).ok);
    release.resolve();
    await replaced;
    assert.equal(fixture.refreshRequests(), 1);
  } finally {
    release.resolve();
    await fixture.close();
  }
});

test("a temporary issuer failure leaves the refresh grant usable", async () => {
  const fixture = await issuerFixture();
  try {
    const id = addOAuth(`${fixture.origin}/mcp`);
    await fixture.signIn(id);
    expireAccess(id);
    fixture.config.beforeRefresh = async (response) => {
      response.destroy();
      return false;
    };
    await assert.rejects(authHeaders(record(id), "private"), (error: unknown) => error instanceof OAuthRequestError && error.code === "unreachable");
    assert.equal(serverView(record(id)).authSet, true);
    fixture.config.beforeRefresh = async (response) => {
      response.writeHead(503).end();
      return false;
    };
    await assert.rejects(authHeaders(record(id), "private"), (error: unknown) => error instanceof OAuthRequestError && error.code === "unreachable");
    assert.equal(serverView(record(id)).authSet, true);
    fixture.config.beforeRefresh = async () => true;
    assert.ok((await authHeaders(record(id), "private")).Authorization);
    assert.equal(fixture.refreshRequests(), 3);
  } finally {
    await fixture.close();
  }
});

test("a new OAuth sign-in requires fresh catalog approval and expires old consent", async () => {
  const id = addOAuth();
  await signedIn(id);
  const { revision } = record(id);
  const catalog = await discoverCatalog(record(id), "private");
  assert.ok(catalog.ok);
  assert.equal(approveCatalog(owner, id, revision, { revision, candidateHash: catalog.hash }, catalog).kind, "approved");
  assert.equal(setToolMode(owner, id, { toolName: "echo", mode: "always", approvedHash: catalog.hash, revision }).kind, "saved");
  const chatId = randomUUID();
  const replyId = randomUUID();
  const submissionId = randomUUID();
  getDb().insert(chats).values({ id: chatId, userId: owner, title: "OAuth fixture", headId: replyId, createdAt: new Date(), updatedAt: new Date() }).run();
  const call = recordCall({
    id: randomUUID(), userId: owner, chatId, replyId, submissionId, toolCallId: randomUUID(), serverId: id,
    serverRevision: revision, approvedHash: catalog.hash, alias: "mcp_fixture_delete_note", toolName: "delete_note",
    mode: "ask", args: '{"id":"1"}', display: JSON.stringify({ serverLabel: "OAuth fixture", origin: new URL(generic.urls.oauth).origin }),
  });
  assert.equal(decideCall(owner, call.id, true).kind, "recorded");
  await signedIn(id);
  const reconnected = serverView(record(id));
  assert.equal(reconnected.catalogState, "new");
  assert.equal(reconnected.revision, revision + 1);
  assert.deepEqual(reconnected.tools, []);
  assert.equal(reconnected.candidate, null);
  assert.deepEqual(claimCall(owner, call.id), { claimed: false, state: { status: "expired", reason: "connection-changed" } });
  const fresh = await discoverCatalog(record(id), "private");
  assert.ok(fresh.ok);
  const approved = approveCatalog(owner, id, reconnected.revision, { revision: reconnected.revision, candidateHash: fresh.hash }, fresh);
  assert.equal(approved.kind, "approved");
  assert.equal(approved.server.tools.find((tool) => tool.name === "echo")?.mode, "ask");
});

test("discovered issuers, resources and endpoints pass the same checks as the server URL", async () => {
  const fixture = await issuerFixture();
  try {
    const id = addOAuth(`${fixture.origin}/mcp`);
    const begin = () => beginSignIn(record(id), session, "private");
    fixture.config.issuer = "http://169.254.169.254";
    assert.deepEqual(await begin(), { kind: "failed", error: "Blocked address" }, "a metadata address is never contacted");
    fixture.config.issuer = "";
    fixture.config.tokenEndpoint = "http://169.254.169.254/token";
    assert.deepEqual(await begin(), { kind: "failed", error: "Blocked address" });
    fixture.config.tokenEndpoint = "";
    fixture.config.resource = "https://elsewhere.example/mcp";
    assert.deepEqual(await begin(), { kind: "failed", error: "Sign-in not supported" }, "the metadata must describe this server");
    fixture.config.resource = "";
    fixture.config.redirectMetadata = true;
    assert.deepEqual(await begin(), { kind: "failed", error: "Redirect refused" });
    assert.equal(stateColumns(id).hash, null, "no failed sign-in stores a state");
    fixture.config.redirectMetadata = false;
    assert.equal((await begin()).kind, "started", "the same issuer signs in once its metadata is allowed");
  } finally {
    await fixture.close();
  }
});
