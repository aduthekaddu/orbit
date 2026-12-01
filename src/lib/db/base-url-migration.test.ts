import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test, { after, before } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { Redactor, redactUrl } from "../chat-errors";
import { dataDirectory } from "../paths";
import { encryptSecret } from "../secrets";
import { migrateAndScrub, registerMigrationFunctions } from "./index";

const run = promisify(execFile);
const migrations = path.resolve("drizzle");
const modules = Object.fromEntries(
  Object.entries({ db: "src/lib/db/index.ts", connections: "src/lib/connections.ts", policy: "src/lib/policy.ts", redactor: "src/lib/request-redactor.ts", models: "src/lib/model-list.ts" })
    .map(([name, file]) => [name, pathToFileURL(path.resolve(file)).href]),
);
const journal = JSON.parse(fs.readFileSync(path.join(migrations, "meta/_journal.json"), "utf8")) as { entries: { idx: number; tag: string }[] };
// The install every server ran before base URLs were encrypted: every migration before the one that encrypts them.
const encrypting = journal.entries.find(({ tag }) => tag.endsWith("_encrypt_provider_base_url"));
const PREVIOUS = (encrypting?.idx ?? journal.entries.length) - 1;

const installKey = randomBytes(32).toString("hex");
const oldSecret = process.env.ORBIT_SECRET_KEY;
const requests: { url: string; authorization: string | undefined }[] = [];
const provider = http.createServer((request, response) => {
  requests.push({ url: request.url ?? "", authorization: request.headers.authorization });
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
});
let providerOrigin = "";

before(async () => {
  process.env.ORBIT_SECRET_KEY = installKey;
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  providerOrigin = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
});

after(async () => {
  if (oldSecret === undefined) delete process.env.ORBIT_SECRET_KEY;
  else process.env.ORBIT_SECRET_KEY = oldSecret;
  await new Promise<void>((resolve, reject) => provider.close((error) => (error ? reject(error) : resolve())));
});

function previousInstall(name: string, seed: (sqlite: Database.Database) => void, through = PREVIOUS) {
  const dir = fs.mkdtempSync(path.join(dataDirectory(), `${name}-`));
  const folder = path.join(dir, "drizzle");
  fs.mkdirSync(path.join(folder, "meta"), { recursive: true });
  const entries = journal.entries.filter(({ idx }) => idx <= through);
  fs.writeFileSync(path.join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
  for (const { tag } of entries) fs.copyFileSync(path.join(migrations, `${tag}.sql`), path.join(folder, `${tag}.sql`));
  const sqlite = new Database(path.join(dir, "orbit.db"));
  try {
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("foreign_keys = ON");
    sqliteVec.load(sqlite);
    registerMigrationFunctions(sqlite);
    migrateAndScrub(drizzle(sqlite), sqlite, folder);
    seed(sqlite);
    assert.equal(sqlite.pragma("user_version", { simple: true }), 0, "the previous release left a scrub pending, so the upgrade would scrub without asking");
  } finally {
    sqlite.close();
  }
  fs.rmSync(folder, { recursive: true });
  fs.cpSync(migrations, folder, { recursive: true });
  return dir;
}

function heldOnDisk(dir: string, secret: string) {
  return ["orbit.db", "orbit.db-wal"].filter((name) => {
    const file = path.join(dir, name);
    return fs.existsSync(file) && fs.readFileSync(file).includes(Buffer.from(secret));
  });
}

const fileHash = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

// One server start in its own process, which upgrades the database on its first read and prints one JSON line.
async function boot(dir: string, script: string, secretKey = installKey, env: Record<string, string> = {}) {
  const { stdout } = await run(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { createRequire } from "node:module";
    const require = createRequire(${JSON.stringify(modules.db)});
    const fs = require("node:fs");
    const { getDb } = await import(${JSON.stringify(modules.db)});
    const connections = await import(${JSON.stringify(modules.connections)});
    const { parseViewer } = await import(${JSON.stringify(modules.policy)});
    const { publicConnections, requestRedactor } = await import(${JSON.stringify(modules.redactor)});
    const { listModels } = await import(${JSON.stringify(modules.models)});
    process.chdir(${JSON.stringify(dir)});
    const heldOnDisk = (secret) => ["orbit.db", "orbit.db-wal"].filter((name) => fs.existsSync(name) && fs.readFileSync(name).includes(secret));
    const admin = parseViewer({ id: "admin", role: "admin" });
    const redactFor = (id) => requestRedactor(parseViewer({ id, role: "admin" }));
    getDb();
    ${script}
  `], { env: { ...process.env, ...env, ORBIT_DATA_DIR: dir, ORBIT_SECRET_KEY: secretKey }, encoding: "utf8", timeout: 60_000 });
  return JSON.parse(stdout.trim().split("\n").at(-1)!);
}

test("a signed-up install keeps its connections, and its saved base URL leaves the database files", async () => {
  const urlKey = `fixture-url-key-${randomBytes(8).toString("hex")}`;
  const apiKey = `fixture-api-key-${randomBytes(8).toString("hex")}`;
  const baseUrl = `${providerOrigin}/v1?api-key=${urlKey}`;
  const dir = previousInstall("signed-up", (sqlite) => {
    sqlite.exec("INSERT INTO user (id, name, email, role) VALUES ('admin', 'Admin', 'admin@orbit.test', 'admin')");
    const insert = sqlite.prepare("INSERT INTO provider_connections (id, user_id, kind, label, base_url, api_key_ciphertext, created_at) VALUES (?, 'admin', ?, ?, ?, ?, ?)");
    insert.run("openai", "openai-compatible", "Gateway", baseUrl, encryptSecret(apiKey), 1);
    insert.run("claude", "anthropic", "Claude", null, encryptSecret("fixture-anthropic-key-0001"), 2);
    sqlite.exec(`
      INSERT INTO user_preferences (user_id, default_connection_id, default_model, default_effort, provider_setup_complete, updated_at)
        VALUES ('admin', 'openai', 'fixture-model', 'high', 1, 1);
      INSERT INTO hidden_models (user_id, connection_id, model_id) VALUES ('admin', 'openai', 'hidden-model');
    `);
  });
  assert.deepEqual(heldOnDisk(dir, urlKey), ["orbit.db"], "the fixture stores the base URL in plain text before the upgrade");
  const maskedBefore = redactUrl(baseUrl, new Redactor(null, { apiKey, baseUrl }));

  const upgraded = await boot(dir, `
    const onDisk = heldOnDisk(${JSON.stringify(urlKey)});
    const listed = publicConnections(admin).map(({ id, kind, label, baseUrl, keyReadable }) => ({ id, kind, label, baseUrl, keyReadable }));
    const defaults = connections.getModelDefaults("admin");
    const hidden = connections.hiddenModelIds("admin", "openai");
    const key = connections.connectionApiKey("admin", "openai");
    await listModels(connections.pickableConnection(admin, { from: "request", id: "openai" }), key, redactFor("admin"), { cache: false });
    const masked = listed.find(({ id }) => id === "openai").baseUrl;
    const edit = await connections.updateConnection(admin, "openai", { label: "Renamed", baseUrl: masked }, redactFor);
    await listModels(connections.pickableConnection(admin, { from: "request", id: "openai" }), key, redactFor("admin"), { cache: false });
    const afterEdit = publicConnections(admin).find(({ id }) => id === "openai");
    const scrubPending = getDb().$client.pragma("user_version", { simple: true });
    console.log(JSON.stringify({ onDisk, scrubPending, listed, defaults, hidden, edit: edit.ok, afterEdit: { label: afterEdit.label, baseUrl: afterEdit.baseUrl }, editedOnDisk: heldOnDisk(${JSON.stringify(urlKey)}) }));
  `);

  assert.deepEqual(upgraded.onDisk, [], "the upgraded server still holds the URL credential in its files");
  assert.equal(upgraded.scrubPending, 0, "the upgrade left its scrub unfinished");
  assert.deepEqual(upgraded.listed, [
    { id: "openai", kind: "openai-compatible", label: "Gateway", baseUrl: maskedBefore, keyReadable: true },
    { id: "claude", kind: "anthropic", label: "Claude", keyReadable: true },
  ]);
  assert.equal(maskedBefore.includes(urlKey), false, maskedBefore);
  assert.deepEqual(upgraded.defaults, { connectionId: "openai", model: "fixture-model", effort: "high" });
  assert.deepEqual(upgraded.hidden, ["hidden-model"]);
  assert.equal(upgraded.edit, true, "resending the masked URL with a new label was refused");
  assert.deepEqual(upgraded.afterEdit, { label: "Renamed", baseUrl: maskedBefore });
  assert.deepEqual(upgraded.editedOnDisk, [], "the edit wrote the URL credential in plain text");
  assert.deepEqual(requests.splice(0), [
    { url: `/v1/models?api-key=${urlKey}`, authorization: `Bearer ${apiKey}` },
    { url: `/v1/models?api-key=${urlKey}`, authorization: `Bearer ${apiKey}` },
  ], "the provider did not get the saved URL before and after the masked edit");
  assert.deepEqual(heldOnDisk(dir, urlKey), [], "the closed database files hold the URL credential");

  const sqlite = new Database(path.join(dir, "orbit.db"));
  try {
    assert.deepEqual(sqlite.prepare("SELECT id FROM provider_connections WHERE base_url_ciphertext IS NULL").pluck().all(), ["claude"], "an Anthropic connection gained a base URL");
    assert.equal(sqlite.pragma("integrity_check", { simple: true }), "ok");
    assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
  } finally {
    sqlite.close();
  }

  const repair = await boot(dir, `
    const shown = () => publicConnections(admin).map(({ id, baseUrl, keyReadable }) => ({ id, baseUrl, keyReadable }));
    const listed = shown();
    const keyOnly = await connections.updateConnection(admin, "openai", { apiKey: ${JSON.stringify(apiKey)} }, redactFor);
    const reentered = await connections.updateConnection(admin, "openai", { baseUrl: ${JSON.stringify(baseUrl)}, apiKey: ${JSON.stringify(apiKey)} }, redactFor);
    console.log(JSON.stringify({ listed, keyOnly, reentered: reentered.ok, repaired: shown() }));
  `, randomBytes(32).toString("hex"));
  assert.deepEqual(repair.listed, [
    { id: "openai", baseUrl: "", keyReadable: false },
    { id: "claude", keyReadable: false },
  ], "a server with another secret key does not list the connections for repair");
  assert.deepEqual(repair.keyOnly, { ok: false, reason: "invalid", error: "Enter a base URL." });
  assert.equal(repair.reentered, true, "entering the URL and key again did not repair the connection");
  assert.deepEqual(repair.repaired[0], { id: "openai", baseUrl: maskedBefore, keyReadable: true });
  assert.deepEqual(requests.splice(0), [{ url: `/v1/models?api-key=${urlKey}`, authorization: `Bearer ${apiKey}` }], "the repair did not check the re-entered URL and key");
});

test("a pre-signup install keeps its pending provider encrypted until the first account takes it", async () => {
  const urlKey = `fixture-url-key-${randomBytes(8).toString("hex")}`;
  const apiKey = `fixture-api-key-${randomBytes(8).toString("hex")}`;
  const baseUrl = `${providerOrigin}/v1?api-key=${urlKey}`;
  const dir = previousInstall("pending", (sqlite) => {
    sqlite.prepare("INSERT INTO pending_connection (id, base_url, api_key_ciphertext, model, effort, created_at) VALUES (1, ?, ?, 'pending-model', 'low', 1)")
      .run(baseUrl, encryptSecret(apiKey));
  });
  assert.deepEqual(heldOnDisk(dir, urlKey), ["orbit.db"], "the fixture stores the pending base URL in plain text before the upgrade");

  const upgraded = await boot(dir, `
    const onDisk = heldOnDisk(${JSON.stringify(urlKey)});
    const scrubPending = getDb().$client.pragma("user_version", { simple: true });
    getDb().$client.exec("INSERT INTO user (id, name, email, role) VALUES ('admin', 'Admin', 'admin@orbit.test', 'admin')");
    connections.seedConnection(admin);
    const [connection] = connections.listConnections("admin");
    const key = connections.connectionApiKey("admin", connection.id);
    await listModels(connection, key, redactFor("admin"), { cache: false });
    const listed = publicConnections(admin).map(({ id, kind, label, baseUrl, keyReadable }) => ({ id, kind, label, baseUrl, keyReadable }));
    const pending = getDb().$client.prepare("SELECT count(*) FROM pending_connection").pluck().get();
    console.log(JSON.stringify({ onDisk, scrubPending, listed, defaults: connections.getModelDefaults("admin"), pending, adoptedOnDisk: heldOnDisk(${JSON.stringify(urlKey)}) }));
  `);

  assert.deepEqual(upgraded.onDisk, [], "the upgraded server still holds the pending URL credential in its files");
  assert.equal(upgraded.scrubPending, 0, "the upgrade left its scrub unfinished");
  assert.equal(upgraded.listed.length, 1);
  const [connection] = upgraded.listed;
  assert.deepEqual(connection, {
    id: connection.id, kind: "openai-compatible", label: new URL(providerOrigin).host,
    baseUrl: redactUrl(baseUrl, new Redactor(null, { apiKey, baseUrl })), keyReadable: true,
  });
  assert.deepEqual(upgraded.defaults, { connectionId: connection.id, model: "pending-model", effort: "low" });
  assert.equal(upgraded.pending, 0);
  assert.deepEqual(upgraded.adoptedOnDisk, [], "adopting the pending provider wrote the URL credential in plain text");
  assert.deepEqual(requests.splice(0), [{ url: `/v1/models?api-key=${urlKey}`, authorization: `Bearer ${apiKey}` }]);
});

const REFUSAL = /SecretKeyMismatch: The secret key in (\S+) cannot read the saved API keys of ([^\n]*?)\. Orbit stopped before it encrypted the provider base URLs, and changed nothing\. Restore the secret key that saved them, then start Orbit again\. If that key is lost for good, start the previous version of Orbit, re-enter or delete those connections in Settings, then upgrade\./;
const PENDING_NAME = "the provider saved before sign-up";

const newKey = () => randomBytes(32).toString("hex");

function encryptedUnder(key: string, plain: string) {
  const current = process.env.ORBIT_SECRET_KEY;
  process.env.ORBIT_SECRET_KEY = key;
  try {
    return encryptSecret(plain);
  } finally {
    process.env.ORBIT_SECRET_KEY = current;
  }
}

async function assertRefused(dir: string, secretKey: string, source: string, names: string, secrets: string[]) {
  const database = path.join(dir, "orbit.db");
  const before = fileHash(database);
  const keyFile = path.join(dir, "secret-key");
  await assert.rejects(boot(dir, `console.log("{}")`, secretKey), (error: Error & { stderr?: string }) => {
    const refusal = REFUSAL.exec(error.stderr ?? "");
    assert.ok(refusal, `the upgrade did not refuse as expected: ${error.stderr}`);
    assert.equal(refusal[1], source, "the refusal does not name the key in use");
    assert.equal(refusal[2], names, "the refusal does not name the affected connections");
    for (const secret of secrets) assert.equal(error.stderr?.includes(secret), false, "the refusal printed a credential");
    return true;
  });
  assert.equal(fileHash(database), before, `the refused upgrade under ${source} changed orbit.db`);
  assert.equal(fs.existsSync(`${database}-wal`) && fs.statSync(`${database}-wal`).size > 0, false, "the refused upgrade left a WAL");
  assert.equal(fs.existsSync(keyFile), false, `the refused upgrade under ${source} created a new secret key file`);
}

// Starts the install under a key that opens nothing, and under no key at all. Each start must fail, and leave the database and the key file as they were.
async function assertRefusedUnderOtherKeys(dir: string, names: string, secrets: string[]) {
  await assertRefused(dir, newKey(), "ORBIT_SECRET_KEY", names, secrets);
  await assertRefused(dir, "", path.join(dir, "secret-key"), names, secrets);
}

const insertConnection = "INSERT INTO provider_connections (id, user_id, kind, label, base_url, api_key_ciphertext, created_at) VALUES ('openai', 'admin', 'openai-compatible', 'Gateway', ?, ?, 1)";
const insertPending = "INSERT INTO pending_connection (id, base_url, api_key_ciphertext, model, effort, created_at) VALUES (1, ?, ?, 'pending-model', 'low', 1)";
const insertAdmin = "INSERT INTO user (id, name, email, role) VALUES ('admin', 'Admin', 'admin@orbit.test', 'admin')";

const refusalCases: { name: string; names: string; seed: (sqlite: Database.Database, baseUrl: string, apiKey: string) => void }[] = [
  { name: "provider connection and pending provider", names: `the openai-compatible connection openai, ${PENDING_NAME}`, seed: (sqlite, baseUrl, apiKey) => { sqlite.exec(insertAdmin); sqlite.prepare(insertConnection).run(baseUrl, encryptSecret(apiKey)); sqlite.prepare(insertPending).run(baseUrl, encryptSecret(apiKey)); } },
  { name: "provider connection only", names: "the openai-compatible connection openai", seed: (sqlite, baseUrl, apiKey) => { sqlite.exec(insertAdmin); sqlite.prepare(insertConnection).run(baseUrl, encryptSecret(apiKey)); } },
  { name: "pending provider only", names: PENDING_NAME, seed: (sqlite, baseUrl, apiKey) => { sqlite.prepare(insertPending).run(baseUrl, encryptSecret(apiKey)); } },
];

for (const { name, names, seed } of refusalCases) {
  test(`an upgrade under another secret key stops before it changes the database, and runs once the key is back: ${name}`, async () => {
    const urlKey = `fixture-url-key-${randomBytes(8).toString("hex")}`;
    const apiKey = `fixture-api-key-${randomBytes(8).toString("hex")}`;
    const baseUrl = `${providerOrigin}/v1?api-key=${urlKey}`;
    const dir = previousInstall("other-key", (sqlite) => seed(sqlite, baseUrl, apiKey));
    await assertRefusedUnderOtherKeys(dir, names, [urlKey, apiKey]);

    const upgraded = await boot(dir, `
      const listed = publicConnections(admin).map(({ id, baseUrl, keyReadable }) => ({ id, baseUrl, keyReadable }));
      const pending = getDb().$client.prepare("SELECT count(*) FROM pending_connection WHERE base_url_ciphertext LIKE 'v1.%'").pluck().get();
      console.log(JSON.stringify({ listed, pending, onDisk: heldOnDisk(${JSON.stringify(urlKey)}) }));
    `);
    const masked = redactUrl(baseUrl, new Redactor(null, { apiKey, baseUrl }));
    assert.deepEqual(upgraded.listed, name === "pending provider only" ? [] : [{ id: "openai", baseUrl: masked, keyReadable: true }]);
    assert.equal(upgraded.pending, name === "provider connection only" ? 0 : 1, "the pending provider was not encrypted by the upgrade");
    assert.deepEqual(upgraded.onDisk, [], "the upgrade with the right key left the URL credential in the database files");
  });
}

test("a refused upgrade across several releases creates no secret key file and changes nothing", async () => {
  const urlKey = `fixture-url-key-${randomBytes(8).toString("hex")}`;
  const apiKey = `fixture-api-key-${randomBytes(8).toString("hex")}`;
  const tavily = `fixture-tavily-key-${randomBytes(8).toString("hex")}`;
  const baseUrl = `${providerOrigin}/v1?api-key=${urlKey}`;
  const dir = previousInstall("several-releases", (sqlite) => {
    sqlite.exec("INSERT INTO user (id, name, email) VALUES ('admin', 'Admin', 'admin@orbit.test')");
    sqlite.prepare(insertConnection).run(baseUrl, encryptSecret(apiKey));
    sqlite.prepare("INSERT INTO settings (id, tavily_api_key, updated_at) VALUES (1, ?, 1) ON CONFLICT (id) DO UPDATE SET tavily_api_key = excluded.tavily_api_key").run(tavily);
  }, journal.entries.findIndex(({ tag }) => tag.startsWith("0017_")));
  await assertRefusedUnderOtherKeys(dir, "the openai-compatible connection openai", [urlKey, apiKey, tavily]);

  const upgraded = await boot(dir, `
    const listed = publicConnections(admin).map(({ id, baseUrl, keyReadable }) => ({ id, baseUrl, keyReadable }));
    console.log(JSON.stringify({ listed, onDisk: heldOnDisk(${JSON.stringify(urlKey)}), tavily: heldOnDisk(${JSON.stringify(tavily)}) }));
  `);
  assert.deepEqual(upgraded.listed, [{ id: "openai", baseUrl: redactUrl(baseUrl, new Redactor(null, { apiKey, baseUrl })), keyReadable: true }]);
  assert.deepEqual([upgraded.onDisk, upgraded.tavily], [[], []]);
});

test("an Anthropic-only install upgrades under a lost key, because it has no base URL to encrypt", async () => {
  const dir = previousInstall("anthropic-only", (sqlite) => {
    sqlite.exec(insertAdmin);
    sqlite.prepare("INSERT INTO provider_connections (id, user_id, kind, label, base_url, api_key_ciphertext, created_at) VALUES ('claude', 'admin', 'anthropic', 'Claude', NULL, ?, 1)")
      .run(encryptSecret(`fixture-anthropic-key-${randomBytes(8).toString("hex")}`));
  });
  for (const secretKey of [newKey(), ""]) {
    const upgraded = await boot(dir, `
      console.log(JSON.stringify({ listed: publicConnections(admin).map(({ id, kind, label, keyReadable }) => ({ id, kind, label, keyReadable })), scrubPending: getDb().$client.pragma("user_version", { simple: true }) }));
    `, secretKey);
    assert.deepEqual(upgraded.listed, [{ id: "claude", kind: "anthropic", label: "Claude", keyReadable: false }], "the lost key blocked an upgrade that encrypts no URL");
    assert.equal(upgraded.scrubPending, 0);
  }
});

test("an upgrade stops when a connection with a base URL has an API key the secret key cannot read, even if another key opens", async () => {
  const urlKey = `fixture-url-key-${randomBytes(8).toString("hex")}`;
  const apiKey = `fixture-api-key-${randomBytes(8).toString("hex")}`;
  const baseUrl = `${providerOrigin}/v1?api-key=${urlKey}`;
  const oldKey = newKey();
  const dir = previousInstall("mixed-keys", (sqlite) => {
    sqlite.exec(insertAdmin);
    sqlite.prepare("INSERT INTO provider_connections (id, user_id, kind, label, base_url, api_key_ciphertext, created_at) VALUES ('claude', 'admin', 'anthropic', 'Claude', NULL, ?, 1)")
      .run(encryptSecret("fixture-anthropic-key-0001"));
    sqlite.prepare(insertConnection).run(baseUrl, encryptedUnder(oldKey, apiKey));
  });
  await assertRefused(dir, installKey, "ORBIT_SECRET_KEY", "the openai-compatible connection openai", [urlKey, apiKey]);

  const upgraded = await boot(dir, `
    const listed = publicConnections(admin).map(({ id, baseUrl, keyReadable }) => ({ id, baseUrl, keyReadable }));
    console.log(JSON.stringify({ listed, onDisk: heldOnDisk(${JSON.stringify(urlKey)}) }));
  `, oldKey);
  assert.deepEqual(upgraded.listed, [
    { id: "claude", keyReadable: false },
    { id: "openai", baseUrl: redactUrl(baseUrl, new Redactor(null, { apiKey, baseUrl })), keyReadable: true },
  ]);
  assert.deepEqual(upgraded.onDisk, []);
});

// A gateway can put the same token in its host name and in an api-key parameter. The host is the generated label.
const longToken = () => `gw${randomBytes(8).toString("hex")}`;
// Shorter than the 12 characters the text redactor needs before it masks a value.
const shortToken = () => `t${randomBytes(3).toString("hex")}`;
const tokenUrl = (token: string) => `https://${token}.gateway.example/v1?api-key=${token}`;
const tokenKinds: [string, () => string][] = [["long", longToken], ["short", shortToken]];

for (const [kind, makeToken] of tokenKinds) {
  test(`the upgrade replaces a saved label that holds a ${kind} credential from the base URL`, async () => {
    const token = makeToken();
    const apiKey = `fixture-api-key-${randomBytes(8).toString("hex")}`;
    const dir = previousInstall("label", (sqlite) => {
      sqlite.exec(insertAdmin);
      const insert = sqlite.prepare("INSERT INTO provider_connections (id, user_id, kind, label, base_url, api_key_ciphertext, created_at) VALUES (?, 'admin', 'openai-compatible', ?, ?, ?, ?)");
      insert.run("derived", `${token}.gateway.example`, tokenUrl(token), encryptSecret(apiKey), 1);
      insert.run("named", "Gateway", `${providerOrigin}/v1`, encryptSecret(apiKey), 2);
      insert.run("keyed", `Mine ${apiKey}`, `${providerOrigin}/v2`, encryptSecret(apiKey), 3);
    });
    assert.deepEqual(heldOnDisk(dir, token), ["orbit.db"]);

    const upgraded = await boot(dir, `
      const labels = connections.listConnections("admin").map(({ id, label }) => [id, label]);
      console.log(JSON.stringify({ labels, onDisk: heldOnDisk(${JSON.stringify(token)}), keyOnDisk: heldOnDisk(${JSON.stringify(apiKey)}) }));
    `);
    assert.deepEqual(upgraded.labels, [["derived", "Provider"], ["named", "Gateway"], ["keyed", "Provider"]]);
    assert.deepEqual(upgraded.onDisk, [], "the upgraded database files still hold the token from the base URL");
    assert.deepEqual(upgraded.keyOnDisk, [], "the upgraded database files still hold the API key in a label");
  });

  test(`adopting a pending provider labels it without a ${kind} credential from its base URL`, async () => {
    const token = makeToken();
    const apiKey = `fixture-api-key-${randomBytes(8).toString("hex")}`;
    const dir = previousInstall("pending-label", (sqlite) => {
      sqlite.prepare(insertPending).run(tokenUrl(token), encryptSecret(apiKey));
    });
    const upgraded = await boot(dir, `
      getDb().$client.exec(${JSON.stringify(insertAdmin)});
      connections.seedConnection(admin);
      console.log(JSON.stringify({ labels: connections.listConnections("admin").map(({ label }) => label), onDisk: heldOnDisk(${JSON.stringify(token)}) }));
    `);
    assert.deepEqual(upgraded.labels, ["Provider"]);
    assert.deepEqual(upgraded.onDisk, [], "the adopted connection's label wrote the token in plain text");
  });

  test(`seeding the environment provider labels it without a ${kind} credential from its base URL`, async () => {
    const token = makeToken();
    const apiKey = `fixture-api-key-${randomBytes(8).toString("hex")}`;
    const dir = previousInstall("env-label", () => {});
    const upgraded = await boot(dir, `
      getDb().$client.exec(${JSON.stringify(insertAdmin)});
      connections.seedConnection(admin);
      console.log(JSON.stringify({ labels: connections.listConnections("admin").map(({ label }) => label), onDisk: heldOnDisk(${JSON.stringify(token)}) }));
    `, installKey, { ORBIT_BASE_URL: tokenUrl(token), ORBIT_API_KEY: apiKey });
    assert.deepEqual(upgraded.labels, ["Provider"]);
    assert.deepEqual(upgraded.onDisk, [], "the seeded connection's label wrote the token in plain text");
  });
}

for (const [kind, makeToken] of tokenKinds) {
  test(`the upgrade checks every label against the credentials of every connection, ${kind} token`, async () => {
    const shared = makeToken();
    const pendingToken = makeToken();
    const apiKey = `fixture-api-key-${randomBytes(8).toString("hex")}`;
    const dir = previousInstall("shared-gateway", (sqlite) => {
      sqlite.exec(insertAdmin);
      const insert = sqlite.prepare("INSERT INTO provider_connections (id, user_id, kind, label, base_url, api_key_ciphertext, created_at) VALUES (?, 'admin', 'openai-compatible', ?, ?, ?, ?)");
      insert.run("first", `${shared}.gateway.example`, `https://${shared}.gateway.example/v1`, encryptSecret(apiKey), 1);
      insert.run("second", "Second", `https://${shared}.gateway.example/v2?api-key=${shared}`, encryptSecret(apiKey), 2);
      insert.run("third", `${pendingToken}.gateway.example`, `https://${pendingToken}.gateway.example/v3`, encryptSecret(apiKey), 3);
      insert.run("fourth", "Fourth", `${providerOrigin}/v4`, encryptSecret(apiKey), 4);
      sqlite.prepare(insertPending).run(`https://other.gateway.example/v1?api-key=${pendingToken}`, encryptSecret(apiKey));
    });
    assert.deepEqual(heldOnDisk(dir, shared), ["orbit.db"]);

    const upgraded = await boot(dir, `
      const labels = connections.listConnections("admin").map(({ id, label }) => [id, label]);
      console.log(JSON.stringify({ labels, shared: heldOnDisk(${JSON.stringify(shared)}), pending: heldOnDisk(${JSON.stringify(pendingToken)}) }));
    `);
    assert.deepEqual(upgraded.labels, [["first", "Provider"], ["second", "Second"], ["third", "Provider"], ["fourth", "Fourth"]]);
    assert.deepEqual(upgraded.shared, [], "a label still holds the token another connection's URL carries");
    assert.deepEqual(upgraded.pending, [], "a label still holds the token the pending provider's URL carries");
  });
}

// A URL with a password keeps its user name out of the text redactor, which needs 12 characters. The label check still has to see it.
const userinfoUrl = (user: string) => `https://${user}:pw${randomBytes(8).toString("hex")}@${user}.gateway.example/v1`;
const shortUser = () => `u${randomBytes(3).toString("hex")}`;

test("the upgrade replaces a saved label that holds the short user name of a URL that also has a password", async () => {
  const user = shortUser();
  const apiKey = `fixture-api-key-${randomBytes(8).toString("hex")}`;
  const dir = previousInstall("user-label", (sqlite) => {
    sqlite.exec(insertAdmin);
    const insert = sqlite.prepare("INSERT INTO provider_connections (id, user_id, kind, label, base_url, api_key_ciphertext, created_at) VALUES (?, 'admin', 'openai-compatible', ?, ?, ?, ?)");
    insert.run("derived", `${user}.gateway.example`, userinfoUrl(user), encryptSecret(apiKey), 1);
    insert.run("named", "Gateway", `${providerOrigin}/v1`, encryptSecret(apiKey), 2);
  });
  const upgraded = await boot(dir, `
    console.log(JSON.stringify({ labels: connections.listConnections("admin").map(({ id, label }) => [id, label]), onDisk: heldOnDisk(${JSON.stringify(user)}) }));
  `);
  assert.deepEqual(upgraded.labels, [["derived", "Provider"], ["named", "Gateway"]]);
  assert.deepEqual(upgraded.onDisk, [], "the upgraded database files still hold the user name in a label");
});

test("adopting a pending provider labels it without the short user name of a URL that also has a password", async () => {
  const user = shortUser();
  const dir = previousInstall("pending-user-label", (sqlite) => {
    sqlite.prepare(insertPending).run(userinfoUrl(user), encryptSecret(`fixture-api-key-${randomBytes(8).toString("hex")}`));
  });
  const upgraded = await boot(dir, `
    getDb().$client.exec(${JSON.stringify(insertAdmin)});
    connections.seedConnection(admin);
    console.log(JSON.stringify({ labels: connections.listConnections("admin").map(({ label }) => label), onDisk: heldOnDisk(${JSON.stringify(user)}) }));
  `);
  assert.deepEqual(upgraded.labels, ["Provider"]);
  assert.deepEqual(upgraded.onDisk, [], "the adopted connection's label wrote the user name in plain text");
});

test("seeding the environment provider labels it without the short user name of a URL that also has a password", async () => {
  const user = shortUser();
  const dir = previousInstall("env-user-label", () => {});
  const upgraded = await boot(dir, `
    getDb().$client.exec(${JSON.stringify(insertAdmin)});
    connections.seedConnection(admin);
    console.log(JSON.stringify({ labels: connections.listConnections("admin").map(({ label }) => label), onDisk: heldOnDisk(${JSON.stringify(user)}) }));
  `, installKey, { ORBIT_BASE_URL: userinfoUrl(user), ORBIT_API_KEY: `fixture-api-key-${randomBytes(8).toString("hex")}` });
  assert.deepEqual(upgraded.labels, ["Provider"]);
  assert.deepEqual(upgraded.onDisk, [], "the seeded connection's label wrote the user name in plain text");
});

test("a refusal names a connection by kind and id, so a label that holds a credential never reaches the error", async () => {
  const urlKey = `fixture-url-key-${randomBytes(8).toString("hex")}`;
  const apiKey = `fixture-api-key-${randomBytes(8).toString("hex")}`;
  const user = shortUser();
  const labels = [`Mine ${apiKey}`, `Via ${urlKey}`, `${user}.gateway.example`];
  const dir = previousInstall("refusal-labels", (sqlite) => {
    sqlite.exec(insertAdmin);
    const insert = sqlite.prepare("INSERT INTO provider_connections (id, user_id, kind, label, base_url, api_key_ciphertext, created_at) VALUES (?, 'admin', 'openai-compatible', ?, ?, ?, ?)");
    insert.run("keyed", labels[0], `${providerOrigin}/v1?api-key=${urlKey}`, encryptSecret(apiKey), 1);
    insert.run("urled", labels[1], `${providerOrigin}/v2?api-key=${urlKey}`, encryptSecret(apiKey), 2);
    insert.run("hosted", labels[2], userinfoUrl(user), encryptSecret(apiKey), 3);
    sqlite.prepare(insertPending).run(`${providerOrigin}/v3`, encryptSecret(apiKey));
  });
  const names = `the openai-compatible connection keyed, the openai-compatible connection urled, the openai-compatible connection hosted, ${PENDING_NAME}`;
  await assertRefusedUnderOtherKeys(dir, names, [urlKey, apiKey, user]);
});

test("a seeded provider keeps its host as the label when the host holds no credential", async () => {
  const dir = previousInstall("env-host", () => {});
  const urlKey = `fixture-url-key-${randomBytes(8).toString("hex")}`;
  const apiKey = `fixture-api-key-${randomBytes(8).toString("hex")}`;
  const upgraded = await boot(dir, `
    getDb().$client.exec(${JSON.stringify(insertAdmin)});
    connections.seedConnection(admin);
    console.log(JSON.stringify(connections.listConnections("admin").map(({ label }) => label)));
  `, installKey, { ORBIT_BASE_URL: `https://gateway.example/v1?api-key=${urlKey}`, ORBIT_API_KEY: apiKey });
  assert.deepEqual(upgraded, ["gateway.example"]);
});
