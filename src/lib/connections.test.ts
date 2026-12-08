import assert from "node:assert/strict";
import dns from "node:dns/promises";
import fs from "node:fs";
import http from "node:http";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test, { after, before, type TestContext } from "node:test";
import { removeMember } from "./admin-users";
import { seedTestConnection } from "./connection-fixture";
import { setModelHidden } from "./connections";
import { getDb } from "./db";
import { cachedCaps } from "./model-list";
import { dataDirectory } from "./paths";
import { getPreferences, savePreferences } from "./preferences";
import { getInstance, saveInstance, toPublicInstance } from "./instance-settings";
import { requestRedactor } from "./request-redactor";
import { parseViewer } from "./policy";
import { BASE_URL_AAD, encryptSecret } from "./secrets";

const admin = parseViewer({ id: "u-connections-one", role: "admin" });
const ONE = admin.id;
const member = parseViewer({ id: "u-connections-two", role: "member" });
const TWO = member.id;
const OPENAI_KEY = "made-up-openai-key-0001";
const ANTHROPIC_KEY = "made-up-anthropic-key-0001";
const URL_SECRET = "url-pass-secret-01";
const TAVILY_KEY = "made-up-tavily-key-0001";
// A provider can repeat any credential it was sent, or that the user gave it, in a model id.
const ECHOED = [OPENAI_KEY, ANTHROPIC_KEY, TAVILY_KEY];
const CLEARED_ENV = ["ORBIT_BASE_URL", "ORBIT_API_KEY", "ORBIT_MODEL", "ORBIT_SECRET_KEY", "ORBIT_ANTHROPIC_BASE_URL"];

type Seen = { path: string; headers: http.IncomingHttpHeaders };
type Handler = (request: Request, context: { params: Promise<{ id: string }> }) => Promise<Response>;
type Connection = { id: string; kind: string; label: string; baseUrl?: string; keySet: boolean };

const sandbox = fs.mkdtempSync(path.join(process.env.ORBIT_DATA_DIR!, "cwd-"));
const stubFile = path.join(sandbox, "session-stub.cjs");
fs.writeFileSync(
  stubFile,
  `exports.sessionFrom = async () => (globalThis.orbitTestUser ? { user: { id: globalThis.orbitTestUser, role: globalThis.orbitTestUser === ${JSON.stringify(ONE)} ? "admin" : "member" } } : null);
exports.unauthorized = () => Response.json({ error: "Unauthorized" }, { status: 401 });`,
);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/session") return { url: pathToFileURL(stubFile).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const asUser = (id: string) => {
  (globalThis as { orbitTestUser?: string }).orbitTestUser = id;
};

const originalCwd = process.cwd();
const originalEnv = Object.fromEntries(CLEARED_ENV.map((name) => [name, process.env[name]]));
const provider: Seen[] = [];
const elsewhere: Seen[] = [];
const servers: http.Server[] = [];
const bodies: string[] = [];
let providerBase = "";
let elsewhereBase = "";

let collection: { GET: (request: Request) => Promise<Response>; POST: (request: Request) => Promise<Response> };
let item: { PATCH: Handler; DELETE: Handler };
let models: { GET: Handler };
let hiddenModels: { PUT: Handler };
let defaults: { GET: (request: Request) => Promise<Response>; PUT: (request: Request) => Promise<Response> };

async function listen(log: Seen[], reply: (req: http.IncomingMessage) => object | null) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://fixture.invalid");
    log.push({ path: url.pathname, headers: req.headers });
    const payload = url.pathname === "/v1/models" ? reply(req) : null;
    if (!payload) {
      res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "fixture failure" } }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(payload));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

before(async () => {
  for (const name of CLEARED_ENV) delete process.env[name];
  providerBase = await listen(provider, (req) => {
    if (req.headers["anthropic-version"]) {
      if (req.headers["x-api-key"] !== ANTHROPIC_KEY) return null;
      return {
        data: [{ type: "model", id: "claude-opus-5-5", display_name: "Claude Opus 5.5", created_at: "2026-10-01T00:00:00Z", max_input_tokens: 1_000_000, capabilities: {} }],
        has_more: false,
        first_id: "claude-opus-5-5",
        last_id: "claude-opus-5-5",
      };
    }
    if (req.headers.authorization !== `Bearer ${OPENAI_KEY}`) return null;
    return { object: "list", data: [{ id: "fixture-model" }, { id: "openai/gpt-5" }, ...ECHOED.map((secret) => ({ id: `echo-${secret}` }))] };
  });
  elsewhereBase = await listen(elsewhere, () => ({ object: "list", data: [{ id: "elsewhere-model" }] }));
  process.env.ORBIT_ANTHROPIC_BASE_URL = `${providerBase}/v1`;

  fs.cpSync(path.join(originalCwd, "drizzle"), path.join(sandbox, "drizzle"), { recursive: true });
  process.chdir(sandbox);
  const db = getDb();
  for (const { id, role } of [admin, member]) {
    db.$client.prepare("insert into user (id, name, email, email_verified, role) values (?, ?, ?, 0, ?)").run(id, id, `${id}@orbit.local`, role);
  }
  asUser(ONE);
  assert.ok(saveInstance(admin.id, { tavilyApiKey: TAVILY_KEY }).ok);

  collection = await import("../app/api/connections/route");
  item = await import("../app/api/connections/[id]/route");
  models = await import("../app/api/connections/[id]/models/route");
  hiddenModels = await import("../app/api/connections/[id]/hidden-models/route");
  defaults = await import("../app/api/preferences/model/route");
});

after(async () => {
  getDb().$client.close();
  process.chdir(originalCwd);
  for (const [name, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  hooks.deregister();
  await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  fs.rmSync(sandbox, { recursive: true, force: true });
});

function jsonRequest(url: string, method: string, body?: unknown) {
  return new Request(`http://127.0.0.1${url}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function read(response: Promise<Response>) {
  const settled = await response;
  const text = await settled.text();
  bodies.push(text);
  return { status: settled.status, text, json: () => JSON.parse(text) };
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const list = async () => (await read(collection.GET(new Request("http://localhost")))).json() as Connection[];
const create = (body: unknown) => read(collection.POST(jsonRequest("/api/connections", "POST", body)));
const patch = (id: string, body: unknown) => read(item.PATCH(jsonRequest(`/api/connections/${id}`, "PATCH", body), params(id)));
const remove = (id: string) => read(item.DELETE(jsonRequest(`/api/connections/${id}`, "DELETE"), params(id)));
const modelsOf = (id: string) => read(models.GET(jsonRequest(`/api/connections/${id}/models`, "GET"), params(id)));
const hide = (id: string, modelId: string, hidden: boolean) =>
  read(hiddenModels.PUT(jsonRequest(`/api/connections/${id}/hidden-models`, "PUT", { modelId, hidden }), params(id)));
const setDefaults = (body: unknown) => read(defaults.PUT(jsonRequest("/api/preferences/model", "PUT", body)));

function sql<T>(query: string, ...args: unknown[]) {
  return getDb().$client.prepare(query).get(...args) as T;
}

let openaiId = "";
let anthropicId = "";

test("a new connection lists its models with its key first, and every response shows keySet and no key", async () => {
  const from = provider.length;
  const saved = await create({ kind: "openai-compatible", label: "Local", baseUrl: `http://proxyuser:${URL_SECRET}@${providerBase.slice("http://".length)}/v1`, apiKey: OPENAI_KEY });
  assert.ok(saved.status >= 200 && saved.status < 300, `POST returned ${saved.status}: ${saved.text}`);
  const openai = saved.json() as Connection & Record<string, unknown>;
  assert.equal(openai.kind, "openai-compatible");
  assert.equal(openai.label, "Local");
  assert.equal(openai.keySet, true);
  assert.equal("apiKey" in openai, false);
  assert.equal(saved.text.includes(URL_SECRET), false, `the base URL is not masked: ${saved.text}`);
  openaiId = openai.id;
  assert.ok(provider.slice(from).some((request) => request.path === "/v1/models" && request.headers.authorization === `Bearer ${OPENAI_KEY}`), "the model list was not fetched first");

  const claude = await create({ kind: "anthropic", label: "Claude", apiKey: ANTHROPIC_KEY });
  assert.ok(claude.status >= 200 && claude.status < 300, `POST returned ${claude.status}: ${claude.text}`);
  assert.equal(claude.json().kind, "anthropic");
  anthropicId = claude.json().id;
  assert.ok(provider.some((request) => request.headers["x-api-key"] === ANTHROPIC_KEY), "the Anthropic model list was not fetched");

  const listed = await list();
  assert.deepEqual(listed.map((connection) => [connection.id, connection.kind, connection.keySet]).sort(), [
    [anthropicId, "anthropic", true],
    [openaiId, "openai-compatible", true],
  ].sort());
});

test("a provider that cannot list models is not saved", async () => {
  const before = (await list()).length;
  const refused = await create({ kind: "openai-compatible", label: "Broken", baseUrl: `${providerBase}/v1`, apiKey: "made-up-wrong-key-0001" });
  assert.equal(refused.status, 502);
  assert.equal((await list()).length, before);
});

test("the database file holds no key bytes, including the password in a saved base URL", () => {
  for (const name of ["orbit.db", "orbit.db-wal"]) {
    const file = path.join(dataDirectory(), name);
    if (!fs.existsSync(file)) continue;
    const bytes = fs.readFileSync(file);
    for (const key of [OPENAI_KEY, ANTHROPIC_KEY, URL_SECRET]) assert.equal(bytes.includes(Buffer.from(key)), false, `${name} holds ${key}`);
  }
});

test("another user's connection is not found in Community mode", async () => {
  assert.ok(saveInstance(admin.id, { hostingMode: "community" }).ok);
  asUser(TWO);
  try {
    assert.deepEqual(await list(), []);
    assert.equal((await patch(openaiId, { label: "Taken" })).status, 404);
    assert.equal((await remove(openaiId)).status, 404);
    assert.equal((await modelsOf(openaiId)).status, 404);
    assert.equal((await hide(openaiId, "fixture-model", true)).status, 404);
    assert.equal((await setDefaults({ connectionId: openaiId, model: "fixture-model", effort: "high" })).status, 404);
  } finally {
    getDb().$client.prepare("update instance_settings set hosting_mode = 'personal'").run();
    asUser(ONE);
  }
  assert.equal((await list()).find((connection) => connection.id === openaiId)?.label, "Local");
});

test("a Community member can rename an unavailable provider without checking DNS", async (t) => {
  const baseUrl = "https://provider-fixture.invalid/v1";
  assert.ok(saveInstance(admin.id, { hostingMode: "community" }).ok);
  const id = seedTestConnection(TWO, { baseUrl, apiKey: "fixture-provider-key", model: "fixture-model" });
  const db = getDb().$client;
  const savedCredentials = db.prepare("select base_url_ciphertext, api_key_ciphertext from provider_connections where id = ?");
  const before = savedCredentials.get(id);
  const lookup = t.mock.method(dns, "lookup", async () => { throw new Error("Fixture DNS unavailable"); });
  syncBuiltinESMExports();
  asUser(TWO);
  try {
    const rotated = await patch(id, { apiKey: "fixture-rotated-key" });
    assert.equal(rotated.status, 400);
    assert.deepEqual(rotated.json(), { error: "Use a public URL." });
    assert.equal(lookup.mock.callCount(), 1, "changing credentials still checks the provider");
    const moved = await patch(id, { baseUrl: "https://replacement-fixture.invalid/v1" });
    assert.equal(moved.status, 400);
    assert.equal(lookup.mock.callCount(), 1, "moving the endpoint still requires a fresh key first");

    const renamed = await patch(id, { label: "Renamed fixture" });
    assert.equal(renamed.status, 200, renamed.text);
    assert.equal(renamed.json().label, "Renamed fixture");
    assert.equal(lookup.mock.callCount(), 1, "a label edit does not resolve the provider");
    assert.deepEqual(savedCredentials.get(id), before);
  } finally {
    lookup.mock.restore();
    syncBuiltinESMExports();
    db.prepare("delete from provider_connections where id = ?").run(id);
    db.prepare("update instance_settings set hosting_mode = 'personal'").run();
    asUser(ONE);
  }
});

test("hiding a model on another user's connection writes nothing and answers not found", () => {
  const hidden = setModelHidden(member, openaiId, "fixture-model", true);
  assert.deepEqual(sql("select count(*) as n from hidden_models where user_id = ?", TWO), { n: 0 });
  assert.equal(hidden, false);
});

test("a new base URL without a key is rejected, and the saved key goes nowhere", async () => {
  const from = provider.length;
  const moved = await patch(openaiId, { baseUrl: `${elsewhereBase}/v1` });
  assert.equal(moved.status, 400);
  assert.equal(elsewhere.length, 0, "the other host got a request");
  assert.equal(provider.slice(from).some((request) => request.headers.authorization === `Bearer ${OPENAI_KEY}`), false);
  const kept = (await list()).find((connection) => connection.id === openaiId);
  assert.ok(kept?.baseUrl?.includes(providerBase.slice("http://".length)), `the saved base URL changed: ${kept?.baseUrl}`);
});

test("resending the masked base URL keeps the saved URL and key", async () => {
  const shown = (await list()).find((connection) => connection.id === openaiId);
  assert.ok(shown?.baseUrl);
  const renamed = await patch(openaiId, { label: "Renamed", baseUrl: shown.baseUrl });
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal(renamed.json().label, "Renamed");
  const from = provider.length;
  const listed = await modelsOf(openaiId);
  assert.equal(listed.status, 200, listed.text);
  assert.ok((listed.json().models as { id: string }[]).some((model) => model.id === "fixture-model"));
  assert.ok(provider.slice(from).some((request) => request.path === "/v1/models" && request.headers.authorization === `Bearer ${OPENAI_KEY}`), "the saved key and URL were not used");
});

test("a label that holds the API key is refused on create and edit, so no plain copy is stored", async () => {
  const before = await list();
  const pasted = await create({ kind: "anthropic", label: `Claude ${ANTHROPIC_KEY}`, apiKey: ANTHROPIC_KEY });
  assert.equal(pasted.status, 400, pasted.text);
  assert.equal((await list()).length, before.length, "the connection was saved");
  const renamed = await patch(openaiId, { label: `Local ${OPENAI_KEY}` });
  assert.equal(renamed.status, 400, renamed.text);
  const NEW_KEY = "made-up-anthropic-key-0002";
  const rekeyed = await patch(anthropicId, { label: `Claude ${NEW_KEY}`, apiKey: NEW_KEY });
  assert.equal(rekeyed.status, 400, rekeyed.text);
  assert.deepEqual(await list(), before, "a refused edit changed a connection");
  assert.deepEqual(sql("select count(*) as n from provider_connections where label like '%made-up%'"), { n: 0 });
});

test("an unreadable key's error does not name the connection", async () => {
  const LABEL = "Label that is not in the error";
  getDb()
    .$client.prepare("insert into provider_connections (id, user_id, kind, label, base_url_ciphertext, api_key_ciphertext, created_at) values ('conn-unreadable', ?, 'anthropic', ?, null, 'v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA.AAAA', 0)")
    .run(ONE, LABEL);
  try {
    const listed = await modelsOf("conn-unreadable");
    assert.equal(listed.status, 400, listed.text);
    assert.equal(listed.json().error, "Re-enter the API key for this connection in Settings.");
    assert.equal(listed.text.includes(LABEL), false, listed.text);
    const readable = Object.fromEntries((await list()).map((connection) => [connection.id, (connection as Connection & { keyReadable?: boolean }).keyReadable]));
    assert.deepEqual(readable, { [openaiId]: true, [anthropicId]: true, "conn-unreadable": false }, "the list marks the key that cannot be read");
  } finally {
    getDb().$client.prepare("delete from provider_connections where id = 'conn-unreadable'").run();
  }
});

test("each unreadable connection names the fields to re-enter, and re-entering them repairs it", async () => {
  const LOST = "v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA.AAAA";
  const baseUrl = `${providerBase}/v1`;
  const insert = getDb().$client.prepare("insert into provider_connections (id, user_id, kind, label, base_url_ciphertext, api_key_ciphertext, created_at) values (?, ?, 'openai-compatible', ?, ?, ?, 0)");
  insert.run("conn-key-lost", ONE, "Key lost", encryptSecret(baseUrl, BASE_URL_AAD), LOST);
  insert.run("conn-url-lost", ONE, "URL lost", LOST, encryptSecret(OPENAI_KEY));
  insert.run("conn-both-lost", ONE, "Both lost", LOST, LOST);
  const shown = async (id: string) => {
    const connection = (await list()).find((item) => item.id === id) as Connection & { keyReadable: boolean };
    return { baseUrl: connection.baseUrl, keyReadable: connection.keyReadable };
  };
  const KEY_ONLY = "Re-enter the API key for this connection in Settings.";
  const URL_AND_KEY = "Re-enter the base URL and API key for this connection in Settings.";
  try {
    for (const [id, error] of [["conn-key-lost", KEY_ONLY], ["conn-url-lost", URL_AND_KEY], ["conn-both-lost", URL_AND_KEY]]) {
      const listed = await modelsOf(id);
      assert.deepEqual([listed.status, listed.json().error], [400, error], `${id} names the wrong fields`);
    }
    assert.deepEqual(await shown("conn-key-lost"), { baseUrl, keyReadable: false });

    assert.equal((await patch("conn-key-lost", { apiKey: OPENAI_KEY })).status, 200, "re-entering the API key did not repair the connection");
    assert.equal((await modelsOf("conn-key-lost")).status, 200);

    for (const id of ["conn-url-lost", "conn-both-lost"]) {
      assert.deepEqual(await shown(id), { baseUrl: "", keyReadable: false });
      const keyOnly = await patch(id, { apiKey: OPENAI_KEY });
      assert.deepEqual([keyOnly.status, keyOnly.json().error], [400, "Enter a base URL."], `${id} accepted a key with no base URL`);
      const urlOnly = await patch(id, { baseUrl });
      assert.deepEqual([urlOnly.status, urlOnly.json().error], [400, "Base URL changed. Enter the API key for the new provider."], `${id} accepted a base URL with no key`);
      const both = await patch(id, { baseUrl, apiKey: OPENAI_KEY });
      assert.equal(both.status, 200, `re-entering the base URL and API key did not repair ${id}: ${both.text}`);
      assert.deepEqual(await shown(id), { baseUrl, keyReadable: true });
      assert.equal((await modelsOf(id)).status, 200);
    }
  } finally {
    getDb().$client.prepare("delete from provider_connections where id in ('conn-key-lost', 'conn-url-lost', 'conn-both-lost')").run();
  }
});

test("saved URL credentials remain in the redaction set when the connection key is unreadable", () => {
  const value = "fixture-url-value-17";
  const db = getDb().$client;
  db.prepare("insert into provider_connections (id, user_id, kind, label, base_url_ciphertext, api_key_ciphertext, created_at) values ('conn-url-unreadable', ?, 'openai-compatible', 'Fixture', ?, 'unreadable', 0)")
    .run(ONE, encryptSecret(`https://provider.invalid/v1?token=${value}`, BASE_URL_AAD));
  try {
    assert.equal(requestRedactor(admin).text(value), "[redacted]");
    const settings = toPublicInstance(admin.id, { ...getInstance(), searxngUrl: `https://search.invalid/${value}` });
    assert.equal(settings.searxngUrl, "https://search.invalid/[redacted]");
  } finally {
    db.prepare("delete from provider_connections where id = 'conn-url-unreadable'").run();
  }
});

test("connection label validation uses settings, stored keys, and proposed URL credentials", async (t) => {
  const provider = t.mock.method(globalThis, "fetch", async () => Response.json({ data: [{ id: "fixture-model" }] }));
  const before = await list();
  const urlValue = "fixture-url-value-18";
  for (const value of [TAVILY_KEY, ANTHROPIC_KEY, urlValue]) {
    const result = await create({
      kind: "openai-compatible", label: `Fixture ${value}`,
      baseUrl: `https://provider.invalid/v1?token=${urlValue}`, apiKey: "fixture-new-value",
    });
    assert.equal(result.status, 400);
  }
  const rotation = await patch(openaiId, { label: `Fixture ${OPENAI_KEY}`, apiKey: "fixture-rotated-value" });
  assert.equal(rotation.status, 400);
  assert.equal(provider.mock.callCount(), 0, "invalid labels are rejected before contacting the provider");
  assert.deepEqual(await list(), before);

  const writeLabel = getDb().$client.prepare("update provider_connections set label = ? where id = ?");
  const previousLabel = before.find((connection) => connection.id === openaiId)?.label;
  assert.ok(previousLabel);
  writeLabel.run(`Legacy ${TAVILY_KEY}`, openaiId);
  try {
    assert.equal((await list()).find((connection) => connection.id === openaiId)?.label, "Legacy [redacted]");
  } finally {
    writeLabel.run(previousLabel, openaiId);
  }
});

test("connection responses and URL edits agree for settings and sibling-connection credentials", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: [{ id: "fixture-model" }] }));
  for (const value of [TAVILY_KEY, ANTHROPIC_KEY]) {
    const saved = await create({
      kind: "openai-compatible", label: "Round trip", baseUrl: `https://provider.invalid/v1/${value}`, apiKey: "fixture-new-value",
    });
    assert.equal(saved.status, 201);
    const { id, baseUrl } = saved.json() as Connection;
    try {
      assert.equal(baseUrl, "https://provider.invalid/v1/[redacted]");
      assert.equal((await list()).find((connection) => connection.id === id)?.baseUrl, baseUrl);
      const renamed = await patch(id, { label: "Renamed round trip", baseUrl });
      assert.equal(renamed.status, 200);
      assert.equal(renamed.json().baseUrl, baseUrl);
    } finally {
      await remove(id);
    }
  }
});

test("a hidden model stays listed and is named in hidden until it is shown again", async () => {
  assert.equal((await hide(openaiId, "openai/gpt-5", true)).status, 200);
  const hidden = (await modelsOf(openaiId)).json() as { models: { id: string }[]; hidden: string[] };
  assert.deepEqual(hidden.hidden, ["openai/gpt-5"]);
  assert.ok(hidden.models.some((model) => model.id === "openai/gpt-5"));
  assert.equal((await hide(openaiId, "openai/gpt-5", false)).status, 200);
  assert.deepEqual(((await modelsOf(openaiId)).json() as { hidden: string[] }).hidden, []);
});

test("a model id that repeats a credential of the user is dropped before the list is cached or returned", async () => {
  const listed = await modelsOf(openaiId);
  assert.equal(listed.status, 200, listed.text);
  for (const secret of ECHOED) {
    assert.equal(listed.text.includes(secret), false, `the list returned ${secret}`);
    assert.equal(cachedCaps(openaiId, `echo-${secret}`), null, `the caps cache holds the plain id echo-${secret}`);
  }
  assert.deepEqual((listed.json().models as { id: string }[]).map((model) => model.id), ["fixture-model", "openai/gpt-5"], "a masked id would be sent back under the wrong name");
  assert.equal(cachedCaps(openaiId, "echo-[redacted]"), null, "the caps cache holds a masked id");
});

test("deleting a connection during a pending edit leaves no saved edit or cached caps", async (t) => {
  const baseUrl = "http://provider.invalid/v1";
  const started = Promise.withResolvers<void>();
  const providerReply = Promise.withResolvers<Response>();
  let hold = false;
  t.mock.method(globalThis, "fetch", async () => {
    if (!hold) return Response.json({ data: [{ id: "pending-model" }] });
    started.resolve();
    return providerReply.promise;
  });
  const created = await create({ kind: "openai-compatible", label: "Pending edit", baseUrl, apiKey: "fixture-initial" });
  assert.equal(created.status, 201);
  const { id } = created.json() as Connection;
  assert.ok(cachedCaps(id, "pending-model"));

  hold = true;
  const editing = patch(id, { apiKey: "fixture-replacement" });
  let capsAfterDelete: ReturnType<typeof cachedCaps> = null;
  try {
    await started.promise;
    assert.equal((await remove(id)).status, 200);
    capsAfterDelete = cachedCaps(id, "pending-model");
  } finally {
    providerReply.resolve(Response.json({ data: [{ id: "pending-model" }] }));
    await editing;
  }
  assert.equal((await editing).status, 404, "an edit of the deleted row reports not found");
  assert.equal(capsAfterDelete, null, "DELETE evicts existing caps");
  assert.equal(cachedCaps(id, "pending-model"), null, "an edit cannot restore deleted caps");
  assert.equal((await list()).some((connection) => connection.id === id), false);
});

test("deleting a connection clears the chats and defaults that use it, and old replies keep their model and effort", async () => {
  savePreferences(admin.id, { theme: "light", accent: "rose" });
  assert.equal((await setDefaults({ connectionId: openaiId, model: "fixture-model", effort: "high" })).status, 200);
  for (const [chatId, connectionId, model] of [["chat-uses-openai", openaiId, "fixture-model"], ["chat-uses-claude", anthropicId, "claude-opus-5-5"]]) {
    getDb()
      .$client.prepare("insert into chats (id, user_id, title, created_at, updated_at, connection_id, model, reasoning_effort) values (?, ?, 'New chat', 0, 0, ?, ?, 'high')")
      .run(chatId, ONE, connectionId, model);
  }
  getDb()
    .$client.prepare(
      "insert into messages (id, chat_id, parent_id, role, content, parts, position, created_at, connection_id, model, reasoning_effort, effort_outcome) values ('reply-old', 'chat-uses-openai', null, 'assistant', 'old reply', '[]', 0, 0, ?, 'fixture-model', 'high', 'applied')",
    )
    .run(openaiId);

  const deleted = await remove(openaiId);
  assert.ok(deleted.status >= 200 && deleted.status < 300, `DELETE returned ${deleted.status}: ${deleted.text}`);

  assert.deepEqual((await list()).map((connection) => connection.id), [anthropicId]);
  assert.deepEqual(sql("select connection_id, model, reasoning_effort from chats where id = 'chat-uses-openai'"), { connection_id: null, model: null, reasoning_effort: null });
  assert.deepEqual(sql("select connection_id, model, reasoning_effort from chats where id = 'chat-uses-claude'"), { connection_id: anthropicId, model: "claude-opus-5-5", reasoning_effort: "high" });
  assert.deepEqual(sql("select default_connection_id, default_model from user_preferences where user_id = ?", ONE), { default_connection_id: null, default_model: null });
  assert.deepEqual(sql("select connection_id, model, reasoning_effort, effort_outcome, content from messages where id = 'reply-old'"), {
    connection_id: null,
    model: "fixture-model",
    reasoning_effort: "high",
    effort_outcome: "applied",
    content: "old reply",
  });
  const appearance = getPreferences(admin.id);
  assert.equal(appearance.theme, "light");
  assert.equal(appearance.accent, "pear");
});

test("no response in this file carried a key", () => {
  assert.ok(bodies.length > 0);
  for (const body of bodies) {
    for (const secret of [OPENAI_KEY, ANTHROPIC_KEY, TAVILY_KEY, URL_SECRET]) assert.equal(body.includes(secret), false, `a response carried ${secret}: ${body}`);
  }
});

function communityFixture(t: TestContext) {
  const previous = process.env.ORBIT_PROVIDER_FIXTURE;
  t.after(() => {
    if (previous === undefined) delete process.env.ORBIT_PROVIDER_FIXTURE;
    else process.env.ORBIT_PROVIDER_FIXTURE = previous;
    getDb().$client.prepare("update instance_settings set hosting_mode = 'personal'").run();
    asUser(ONE);
  });
  process.env.ORBIT_PROVIDER_FIXTURE = "1";
  assert.ok(saveInstance(admin.id, { hostingMode: "community" }).ok);
}

test("a hosting mode switch can refuse a connection while its models are loading", async (t) => {
  communityFixture(t);
  asUser(TWO);
  const started = Promise.withResolvers<void>();
  const served = Promise.withResolvers<Response>();
  t.mock.method(globalThis, "fetch", async () => {
    started.resolve();
    return served.promise;
  });
  const creating = create({ kind: "openai-compatible", label: "Pending provider", baseUrl: `${providerBase}/v1`, apiKey: "fixture-connection-key" });
  try {
    await started.promise;
    assert.ok(saveInstance(admin.id, { hostingMode: "team" }).ok);
  } finally {
    served.resolve(Response.json({ data: [{ id: "pending-provider-model" }] }));
    await creating;
  }
  assert.equal((await creating).status, 403);
  assert.deepEqual(sql("select count(*) as n from provider_connections where user_id = ?", TWO), { n: 0 });
});

test("a provider model list cannot restore cached models after the owning account is removed", async (t) => {
  communityFixture(t);
  const removed = parseViewer({ id: "u-connections-removed", role: "member" });
  getDb().$client.prepare("insert into user (id, name, email, role) values (?, 'Fixture', 'removed@orbit.test', 'member')").run(removed.id);
  asUser(removed.id);
  const saved = await create({ kind: "openai-compatible", label: "Removed provider", baseUrl: `${providerBase}/v1`, apiKey: OPENAI_KEY });
  assert.equal(saved.status, 201);
  const { id } = saved.json() as Connection;
  assert.ok(cachedCaps(id, "fixture-model"));

  const started = Promise.withResolvers<void>();
  const served = Promise.withResolvers<Response>();
  t.mock.method(globalThis, "fetch", async () => {
    started.resolve();
    return served.promise;
  });
  const listing = modelsOf(id);
  try {
    await started.promise;
    assert.deepEqual(await removeMember(removed.id), { ok: true });
    assert.equal(cachedCaps(id, "fixture-model"), null);
  } finally {
    served.resolve(Response.json({ data: [{ id: "fixture-model" }] }));
    await listing;
  }
  assert.equal((await listing).status, 404);
  assert.equal(cachedCaps(id, "fixture-model"), null);
});
