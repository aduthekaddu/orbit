import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test, { after } from "node:test";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";

// The last migration before saved history was masked. An install that ran it may hold replies that repeated a key.
const LAST_BEFORE_MASK = 26;
const REDACTED = "[redacted]";
const repo = process.cwd();
const dbUrl = pathToFileURL(path.join(repo, "src/lib/db/index.ts")).href;
const secretsUrl = pathToFileURL(path.join(repo, "src/lib/secrets.ts")).href;
const maskUrl = pathToFileURL(path.join(repo, "src/lib/mask-saved-credentials.ts")).href;
const startupUrl = pathToFileURL(path.join(repo, "src/instrumentation.ts")).href;
const dreamUrl = pathToFileURL(path.join(repo, "scripts/dream.ts")).href;
const CLEAN_ENV = ["ORBIT_BASE_URL", "ORBIT_API_KEY", "ORBIT_MODEL", "ORBIT_SEARXNG_URL", "ORBIT_TAVILY_API_KEY", "ORBIT_GITHUB_TOKEN", "ORBIT_SECRET_KEY", "BETTER_AUTH_SECRET", "NODE_TEST_CONTEXT"];
const installs: string[] = [];

after(() => {
  for (const dir of installs) fs.rmSync(dir, { recursive: true, force: true });
});

type Keys = { providerA: string; providerB: string; githubA: string; tavily: string; mcpB: string };
type Install = { dir: string; dataDir: string; dbFile: string; keys: Keys };

// Lowercase letters and digits only, so the search index keeps each key as one token that a raw scan can see.
const fixtureKey = (name: string) => `fixture${name}${randomBytes(12).toString("hex")}`;

function copyMigrations(dir: string, lastIdx: number | null) {
  const target = path.join(dir, "drizzle");
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(path.join(repo, "drizzle"), target, { recursive: true });
  if (lastIdx === null) return;
  const journalFile = path.join(target, "meta", "_journal.json");
  const journal = JSON.parse(fs.readFileSync(journalFile, "utf8")) as { entries: { idx: number }[] };
  journal.entries = journal.entries.filter((entry) => entry.idx <= lastIdx);
  fs.writeFileSync(journalFile, JSON.stringify(journal, null, 2));
}

// The old install writes its history with the schema of that time, so it opens the database and nothing else.
const OPEN_OLD = `const { getDb } = await import(process.argv[1]);
const db = getDb();
const sqlite = db.$client;`;

// A server start: Next.js awaits register before it answers a request.
const OPEN_SERVER = `process.env.NEXT_RUNTIME = "nodejs";
const { getDb } = await import(process.argv[1]);
const { register } = await import(process.argv[4]);
const sqlite = getDb().$client;
await register();`;

const END_SERVER = "process.exit(0);";

// Each start is its own process that opens the database the way a server does.
function start(install: Install, script = "", open = OPEN_SERVER, end = END_SERVER) {
  const env: NodeJS.ProcessEnv = { ...process.env, ORBIT_DATA_DIR: install.dataDir, FIXTURE_KEYS: JSON.stringify(install.keys) };
  for (const name of CLEAN_ENV) delete env[name];
  const code = `process.chdir(process.argv[3]);
const { createRequire } = await import("node:module");
const require = createRequire(process.argv[1]);
const fs = require("node:fs");
${open}
const keys = JSON.parse(process.env.FIXTURE_KEYS);
${script}
${end}`;
  return new Promise<{ status: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", "-e", code, dbUrl, secretsUrl, install.dir, startupUrl, maskUrl], { cwd: repo, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (status, signal) => resolve({ status, signal, stdout, stderr }));
  });
}

async function started(install: Install, script = "", open?: string, end?: string) {
  const result = await start(install, script, open, end);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}

// Two accounts that store the fixture credentials, and helpers to write rows the way a server before masking did.
const OLD_ACCOUNTS = `const { encryptSecret, GITHUB_AAD, TAVILY_AAD } = await import(process.argv[2]);
const run = (statement, ...values) => sqlite.prepare(statement).run(...values);
run("insert into user (id, name, email, role) values ('u-a', 'A', 'a@orbit.local', 'admin'), ('u-b', 'B', 'b@orbit.local', 'member')");
run("insert into provider_connections (id, user_id, kind, label, base_url, api_key_ciphertext, created_at) values ('c-a', 'u-a', 'openai-compatible', 'Mock', 'http://127.0.0.1:9/v1', ?, 0)", encryptSecret(keys.providerA));
run("insert into provider_connections (id, user_id, kind, label, base_url, api_key_ciphertext, created_at) values ('c-b', 'u-b', 'openai-compatible', 'Mock', 'http://127.0.0.1:9/v1', ?, 0)", encryptSecret(keys.providerB));
run("insert into user_github (user_id, token_ciphertext, updated_at) values ('u-a', ?, 0)", encryptSecret(keys.githubA, GITHUB_AAD));
run("update instance_settings set tavily_key_ciphertext = ? where id = 1", encryptSecret(keys.tavily, TAVILY_AAD));
run("insert into mcp_servers (id, user_id, label, url, auth_kind, auth, created_at, updated_at) values ('mcp-b', 'u-b', 'Tools', 'https://mcp.invalid/mcp', 'bearer', ?, 0, 0)",
  encryptSecret(JSON.stringify({ bearer: keys.mcpB }), "mcp_servers.auth:u-b:mcp-b"));
const chat = (id, userId, title) => run("insert into chats (id, user_id, head_id, title, created_at, updated_at) values (?, ?, null, ?, 0, 0)", id, userId, title);
const message = (id, chatId, parentId, role, position, parts, content, model = null) =>
  run("insert into messages (id, chat_id, parent_id, role, content, parts, position, created_at, model) values (?, ?, ?, ?, ?, ?, ?, 0, ?)", id, chatId, parentId, role, content, JSON.stringify(parts), position, model);
const text = (value) => ({ type: "text", text: value });
`;

// Rows an install saved before masking: each account has chats, a branch, memories, a share and an artifact,
// where replies, prompts, titles and memories repeated the provider keys, the GitHub token and the Tavily key.
const WRITE_OLD_HISTORY = OLD_ACCOUNTS + `chat("chat-a", "u-a", "Setup with " + keys.providerA);
message("a-q", "chat-a", null, "user", 0, [text("my key is " + keys.providerA + " ok")], "my key is " + keys.providerA + " ok");
message("a-r1", "chat-a", "a-q", "assistant", 1,
  [text("Saved. Tavily " + keys.tavily + " and token " + keys.githubA + " work nearbyword."), { type: "reasoning", text: "plain thought" },
   { type: "tool-web_search", toolCallId: "t1", state: "output-error", input: { query: "q" }, errorText: "Search failed for " + keys.tavily }],
  "Saved. Tavily " + keys.tavily + " and token " + keys.githubA + " work nearbyword. Search failed for " + keys.tavily, "mock-model");
message("a-r2", "chat-a", "a-q", "assistant", 1, [text("A sibling reply with nothing secret.")], "A sibling reply with nothing secret.");
message("a-split", "chat-a", "a-r1", "assistant", 2, [text("left " + keys.providerA.slice(0, 10)), text(keys.providerA.slice(10) + " right")], "left " + keys.providerA + " right");
const basic = Buffer.from("user:" + keys.providerA).toString("base64");
message("a-basic", "chat-a", "a-split", "assistant", 3, [text("Header Basic " + basic)], "Header Basic " + basic);
run("update chats set head_id = 'a-basic' where id = 'chat-a'");
chat("chat-b", "u-b", "B chat");
message("b-q", "chat-b", null, "user", 0, [text("use " + keys.providerB + " and " + keys.githubA)], "use " + keys.providerB + " and " + keys.githubA);
message("b-r", "chat-b", "b-q", "assistant", 1, [text("Done with " + keys.mcpB)], "Done with " + keys.mcpB, "gpt-" + keys.providerB);
chat("chat-b2", "u-b", "Nothing secret");
message("b2-q", "chat-b2", null, "user", 0, [text("hello")], "hello");
const memory = (id, userId, value) =>
  run("insert into memories (id, user_id, kind, text, text_norm, source, created_at) values (?, ?, 'fact', ?, ?, 'dream', 0)", id, userId, value, value.toLowerCase());
memory("m-a-token", "u-a", "GitHub token is " + keys.githubA);
memory("m-a-tea", "u-a", "Likes green tea");
memory("m-a-masked", "u-a", "Token [redacted] noted");
memory("m-a-dup", "u-a", "Token " + keys.githubA + " noted");
memory("m-b-key", "u-b", "Uses " + keys.providerB + " daily");
const vector = Buffer.from(new Float32Array(768).fill(0.5).buffer);
for (const row of sqlite.prepare("select seq, user_id from memories").all()) run("insert into memories_vec(rowid, user_id, embedding) values (cast(? as integer), ?, ?)", row.seq, row.user_id, vector);
const snapshot = { version: 1, title: "Setup with " + keys.providerA, messages: [{ id: "a-q", role: "user", parts: [text("my key is " + keys.providerA + " ok")] }], artifacts: [] };
run("insert into shares (id, user_id, chat_id, token, title, snapshot, created_at, updated_at) values ('s-a', 'u-a', 'chat-a', 'share-token', ?, ?, 0, 0)", snapshot.title, JSON.stringify(snapshot));
run("insert into artifacts (id, user_id, chat_id, message_id, text_ordinal, block_index, kind, language, code, derived_title, lineage_id, created_at, updated_at) values ('art-a', 'u-a', 'chat-a', 'a-r1', 0, 0, 'html', 'html', ?, ?, 'lin-a', 0, 0)", "<p>" + keys.tavily + "</p>", "Page " + keys.tavily);`;

const SCAN_FILES = `const found = Object.entries(keys).filter(([, key]) => ["orbit.db", "orbit.db-wal"].some((name) => {
  const file = process.env.ORBIT_DATA_DIR + "/" + name;
  return fs.existsSync(file) && fs.readFileSync(file).includes(key);
})).map(([name]) => name);
console.log("scan " + JSON.stringify(found));`;

async function oldInstall(name: string, write = WRITE_OLD_HISTORY): Promise<Install & { oldScan: string }> {
  const dir = fs.mkdtempSync(path.join(process.env.ORBIT_DATA_DIR!, `${name}-`));
  installs.push(dir);
  const keys = { providerA: fixtureKey("a"), providerB: fixtureKey("b"), githubA: fixtureKey("gh"), tavily: fixtureKey("tv"), mcpB: fixtureKey("mcp") };
  const install = { dir, dataDir: path.join(dir, "data"), dbFile: path.join(dir, "data", "orbit.db"), keys };
  copyMigrations(dir, LAST_BEFORE_MASK);
  const oldScan = await started(install, write + SCAN_FILES, OPEN_OLD, "");
  copyMigrations(dir, null);
  return { ...install, oldScan };
}

function withDb<T>(install: Install, read: (db: Database.Database) => T): T {
  const db = new Database(install.dbFile);
  sqliteVec.load(db);
  try {
    return read(db);
  } finally {
    db.close();
  }
}

type Row = Record<string, unknown>;
const TABLES = {
  chats: "select * from chats order by id",
  messages: "select * from messages order by id",
  memories: "select * from memories order by id",
  shares: "select * from shares order by id",
  artifacts: "select * from artifacts order by id",
} as const;

function readTables(db: Database.Database) {
  return Object.fromEntries(Object.entries(TABLES).map(([table, statement]) => [table, db.prepare(statement).all() as Row[]])) as Record<keyof typeof TABLES, Row[]>;
}

function masked(row: Row, keys: Keys): Row {
  return Object.fromEntries(Object.entries(row).map(([column, value]) => [
    column,
    typeof value === "string" ? Object.values(keys).reduce((text, key) => text.replaceAll(key, REDACTED), value) : value,
  ]));
}

function searchHits(db: Database.Database, table: "messages_fts" | "memories_fts" | "artifacts_fts", term: string) {
  return db.prepare(`select rowid from ${table} where ${table} match ?`).pluck().all(`"${term}"`);
}

function partTexts(row: Row) {
  return (JSON.parse(String(row.parts)) as { text?: string }[]).map((part) => part.text ?? "");
}

test("a start after the upgrade masks every saved key and leaves every other byte, the branches and search as they were", async () => {
  const install = await oldInstall("upgrade");
  const { keys } = install;
  const before = withDb(install, (db) => ({
    tables: readTables(db),
    hits: Object.values(keys).map((key) => searchHits(db, "messages_fts", key).length + searchHits(db, "memories_fts", key).length + searchHits(db, "artifacts_fts", key).length),
  }));
  assert.ok(before.hits.every((count) => count > 0), "the old search index holds every key");
  assert.match(install.oldScan, /scan \["providerA","providerB","githubA","tavily","mcpB"\]/, "the old files hold every key");

  const upgraded = await started(install, SCAN_FILES);

  const after = withDb(install, (db) => ({
    tables: readTables(db),
    hits: Object.values(keys).flatMap((key) => [...searchHits(db, "messages_fts", key), ...searchHits(db, "memories_fts", key), ...searchHits(db, "artifacts_fts", key)]),
    nearby: db.prepare("select messages.id from messages_fts join messages on messages.rowid = messages_fts.rowid where messages_fts match 'nearbyword'").pluck().all(),
    tea: db.prepare("select memories.id from memories_fts join memories on memories.rowid = memories_fts.rowid where memories_fts match 'tea'").pluck().all(),
    vectors: db.prepare("select memories.id from memories_vec join memories on memories.seq = memories_vec.rowid order by memories.id").pluck().all(),
    integrity: db.prepare("pragma integrity_check").pluck().get(),
  }));

  const special = new Set(["a-split", "a-basic"]);
  assert.deepEqual(
    after.tables.messages.filter((row) => !special.has(String(row.id))),
    before.tables.messages.filter((row) => !special.has(String(row.id))).map((row) => masked(row, keys)),
  );
  const split = after.tables.messages.find((row) => row.id === "a-split")!;
  assert.equal(partTexts(split).join(""), `left ${REDACTED} right`);
  assert.equal(split.content, `left ${REDACTED} right`);
  const basic = after.tables.messages.find((row) => row.id === "a-basic")!;
  const payload = Buffer.from(`user:${keys.providerA}`).toString("base64");
  assert.ok(partTexts(basic)[0].startsWith("Header Basic "), "the text around the encoded key stays");
  assert.ok(!String(basic.parts).includes(payload) && !String(basic.content).includes(payload), "the Base64 form of the key is still saved");
  for (const id of special) {
    const [old, now] = [before, after].map((side) => side.tables.messages.find((row) => row.id === id)!);
    assert.deepEqual({ ...now, parts: null, content: null }, { ...old, parts: null, content: null }, `${id} kept its ids and branch`);
  }

  // A start also runs the migration that adds chats.share_revision, which the old install lacks.
  assert.deepEqual(after.tables.chats, before.tables.chats.map((row) => ({ ...masked(row, keys), share_revision: 0 })));
  assert.deepEqual(after.tables.shares, before.tables.shares.map((row) => masked(row, keys)));
  assert.deepEqual(after.tables.artifacts, before.tables.artifacts.map((row) => masked(row, keys)));
  // The duplicate a mask makes of a memory that already says the same is dropped, as saving the same text twice keeps one.
  assert.deepEqual(after.tables.memories, before.tables.memories.filter((row) => row.id !== "m-a-dup").map((row) => masked(row, keys)));
  assert.deepEqual(after.vectors, ["m-a-masked", "m-a-tea"], "a memory whose text changed waits to be embedded again");

  assert.deepEqual(after.hits, [], "search still finds a key");
  assert.deepEqual(after.nearby, ["a-r1"], "search finds a word next to a masked key");
  assert.deepEqual(after.tea, ["m-a-tea"]);
  assert.equal(after.integrity, "ok");
  assert.match(upgraded, /scan \[\]/, "the database file or its WAL still holds a key while the upgraded server runs");

  const again = await started(install);
  assert.doesNotMatch(again, /masked saved credentials/, "a second start ran the pass again");
  assert.deepEqual(withDb(install, readTables), after.tables, "a second start changed saved rows");
});

test("two servers that start together on an old install mask its history once", async () => {
  const install = await oldInstall("together");
  const [first, second] = await Promise.all([start(install), start(install)]);
  for (const result of [first, second]) assert.equal(result.status, 0, result.stderr || result.stdout);
  const runs = [first, second].filter((result) => /masked saved credentials/.test(result.stdout));
  assert.equal(runs.length, 1, `the pass ran in ${runs.length} of the two servers`);
  const { keys } = install;
  withDb(install, (db) => {
    const text = JSON.stringify(readTables(db));
    for (const [name, key] of Object.entries(keys)) assert.equal(text.includes(key), false, `${name} is still saved`);
  });
});

// Runs the migrations and the pass the way getDb does, then dies like a crashed server before the scrub.
const MASK_THEN_CRASH = `const Database = require("better-sqlite3");
const { drizzle } = require("drizzle-orm/better-sqlite3");
const { migrate } = require("drizzle-orm/better-sqlite3/migrator");
const { registerMigrationFunctions } = await import(process.argv[1]);
const { maskSavedCredentials } = await import(process.argv[5]);
const sqlite = new Database(process.env.ORBIT_DATA_DIR + "/orbit.db");
sqlite.pragma("journal_mode = WAL");
require("sqlite-vec").load(sqlite);
registerMigrationFunctions(sqlite);
const db = drizzle(sqlite);
migrate(db, { migrationsFolder: "drizzle" });
if (maskSavedCredentials(db)) console.log("masked saved credentials");
process.kill(process.pid, "SIGKILL");`;

test("a server that dies after the pass commits leaves no saved key in its files once it opens the database again", async () => {
  const install = await oldInstall("crash");
  const crashed = await start(install, "", MASK_THEN_CRASH, "");
  assert.equal(crashed.signal, "SIGKILL", crashed.stderr || crashed.stdout);
  assert.match(crashed.stdout, /masked saved credentials/);
  const reopened = await started(install, SCAN_FILES);
  assert.doesNotMatch(reopened, /masked saved credentials/, "the reopened server ran the pass again");
  assert.match(reopened, /scan \[\]/, "the reopened server still holds a key in its files");
});

// A server killed while the pass rewrites rows, before its transaction commits.
const DIE_MID_REWRITE = `process.env.NEXT_RUNTIME = "nodejs";
const { getDb } = await import(process.argv[1]);
const { register } = await import(process.argv[4]);
const sqlite = getDb().$client;
sqlite.function("orbit_die", () => process.kill(process.pid, "SIGKILL"));
sqlite.exec("CREATE TEMP TRIGGER orbit_die_on_rewrite AFTER UPDATE ON main.messages BEGIN SELECT orbit_die(); END");
await register();`;

test("a server killed while the pass rewrites rows keeps the old rows, and the next start masks them and finishes cleanly", async () => {
  const install = await oldInstall("midcrash");
  const crashed = await start(install, "", DIE_MID_REWRITE, "");
  assert.equal(crashed.signal, "SIGKILL", crashed.stderr || crashed.stdout);
  withDb(install, (db) => {
    assert.equal(db.prepare("select count(*) from startup_passes").pluck().get(), 0, "the killed pass left its marker");
    assert.ok(JSON.stringify(readTables(db)).includes(install.keys.providerA), "the killed pass left rows half rewritten");
  });
  const restarted = await start(install, SCAN_FILES);
  assert.equal(restarted.status, 0, restarted.stderr || restarted.stdout);
  assert.match(restarted.stdout, /masked saved credentials/);
  assert.match(restarted.stdout, /scan \[\]/, "the restarted server still holds a key in its files");
  withDb(install, (db) => {
    const text = JSON.stringify(readTables(db));
    for (const [name, key] of Object.entries(install.keys)) assert.equal(text.includes(key), false, `${name} is still saved`);
    assert.equal(db.prepare("pragma integrity_check").pluck().get(), "ok");
  });
});

const WRITE_DELETED_ONLY = OLD_ACCOUNTS + `chat("chat-a", "u-a", "Setup");
message("gone", "chat-a", null, "user", 0, [text("my key is " + keys.providerA)], "my key is " + keys.providerA);
message("kept", "chat-a", "gone", "assistant", 1, [text("nothing secret here")], "nothing secret here");
run("update messages set parent_id = null, position = 0 where id = 'kept'");
run("update chats set head_id = 'kept' where id = 'chat-a'");
run("delete from messages where id = 'gone'");`;

test("a key that only a deleted message held does not stay in the search index of the file", async () => {
  const install = await oldInstall("deleted", WRITE_DELETED_ONLY);
  assert.match(install.oldScan, /providerA/, "the old file holds the key of the deleted message");
  withDb(install, (db) => assert.equal(searchHits(db, "messages_fts", install.keys.providerA).length, 0, "search finds the deleted message"));
  const upgraded = await started(install, SCAN_FILES);
  assert.match(upgraded, /scan \[\]/, "the file still holds the key of a deleted message");
});

const NESTED_DEPTH = 20_000;
const WRITE_DEEP = OLD_ACCOUNTS + `const deep = (inner) => "[".repeat(${NESTED_DEPTH}) + JSON.stringify(inner) + "]".repeat(${NESTED_DEPTH});
const row = (id, parentId, position, parts, content) =>
  run("insert into messages (id, chat_id, parent_id, role, content, parts, position, created_at) values (?, 'chat-a', ?, 'assistant', ?, ?, ?, 0)", id, parentId, content, parts, position);
chat("chat-a", "u-a", "Deep");
row("deep-key", null, 0, '[{"type":"text","text":"before ' + keys.providerA + ' after"},{"type":"tool-run","toolCallId":"t1","state":"output-available","output":' + deep("holds " + keys.providerA) + '}]', "before " + keys.providerA + " after");
row("deep-plain", "deep-key", 1, '[{"type":"tool-run","output":' + deep("nothing secret") + '}]', "plain");
row("after-deep", "deep-plain", 2, JSON.stringify([text("reply with " + keys.githubA)]), "reply with " + keys.githubA);
run("update chats set head_id = 'after-deep' where id = 'chat-a'");`;

test("a reply nested too deeply for recursion is masked, kept byte for byte otherwise, and never stops the start", async () => {
  const install = await oldInstall("deep", WRITE_DEEP);
  const before = withDb(install, (db) => Object.fromEntries((db.prepare("select id, parts, content from messages").all() as Row[]).map((row) => [String(row.id), row])));
  const upgraded = await start(install, SCAN_FILES);
  assert.equal(upgraded.status, 0, upgraded.stderr || upgraded.stdout);
  assert.match(upgraded.stdout, /scan \[\]/);
  const after = withDb(install, (db) => Object.fromEntries((db.prepare("select id, parts, content from messages").all() as Row[]).map((row) => [String(row.id), row])));
  for (const id of ["deep-key", "deep-plain", "after-deep"]) {
    assert.deepEqual(after[id], masked(before[id], install.keys), `${id} changed more than its keys`);
  }
  assert.equal(after["deep-key"].parts, String(before["deep-key"].parts).replaceAll(install.keys.providerA, REDACTED));
  assert.equal(after["deep-plain"].parts, before["deep-plain"].parts);
  assert.ok(String(after["after-deep"].parts).includes(REDACTED), "the reply after the deep one is masked");
  const again = await start(install);
  assert.equal(again.status, 0, again.stderr || again.stdout);
  assert.doesNotMatch(again.stdout, /masked saved credentials/, "the pass ran again");
});

const WRITE_STRUCTURE = OLD_ACCOUNTS + `const mcp = (id, bearer) => run("insert into mcp_servers (id, user_id, label, url, auth_kind, auth, created_at, updated_at) values (?, 'u-a', ?, 'https://mcp.invalid/' || ?, 'bearer', ?, 0, 0)",
  id, id, id, encryptSecret(JSON.stringify({ bearer }), "mcp_servers.auth:u-a:" + id));
mcp("mcp-state", "output-available");
mcp("mcp-type", "tool-web_search");
chat("chat-a", "u-a", "Structure");
sqlite.prepare("insert into messages (id, chat_id, parent_id, role, content, parts, position, created_at) values ('s1', 'chat-a', null, 'assistant', 'ok', ?, 0, 0)").run(
  '[{"type":"tool-web_search","toolCallId":"call-1","state":"output-available","input":{"query":"output-available"},"output":{"note":"tool-web_search done","' + keys.providerA + '":"one","' + keys.githubA + '":"two","kept":[1,2.5,true,null,{"a":{}},[]]}},{"type":"text","text":"tool-web_search"}]');
run("update chats set head_id = 's1' where id = 'chat-a'");`;

test("a saved tool part keeps its type, state, ids, property names and values; only credential strings in values change", async () => {
  const install = await oldInstall("structure", WRITE_STRUCTURE);
  const { providerA, githubA } = install.keys;
  const before = withDb(install, (db) => String(db.prepare("select parts from messages where id = 's1'").pluck().get()));
  await started(install);
  const after = withDb(install, (db) => String(db.prepare("select parts from messages where id = 's1'").pluck().get()));
  const expected = before
    .replace('"query":"output-available"', `"query":"${REDACTED}"`)
    .replace('"note":"tool-web_search done"', `"note":"${REDACTED} done"`)
    .replace('"text":"tool-web_search"', `"text":"${REDACTED}"`);
  assert.equal(after, expected);
  const output = (JSON.parse(after) as { output: Record<string, unknown> }[])[0].output;
  assert.deepEqual(Object.keys(output), ["note", providerA, githubA, "kept"], "a property was renamed or dropped");
  assert.deepEqual([output[providerA], output[githubA]], ["one", "two"]);
});

const WRITE_UPPERCASE_MEMORY = OLD_ACCOUNTS + `const insert = (id, text) => run("insert into memories (id, user_id, kind, text, text_norm, source, created_at) values (?, 'u-a', 'fact', ?, ?, 'dream', 0)", id, text, text.toLowerCase());
insert("m-upper", "TOKEN " + keys.githubA.toUpperCase() + " NOTED");
insert("m-lower", "Likes green tea");`;

test("a memory's dedupe text holds no credential once the pass has run, also when only its lowercase form spells one", async () => {
  const install = await oldInstall("norm", WRITE_UPPERCASE_MEMORY);
  const { githubA } = install.keys;
  withDb(install, (db) => {
    const row = db.prepare("select text, text_norm from memories where id = 'm-upper'").get() as { text: string; text_norm: string };
    assert.equal(row.text.includes(githubA), false, "the fixture text spells the key only in capitals");
    assert.ok(row.text_norm.includes(githubA), "the old dedupe text spells the key");
  });
  await started(install);
  withDb(install, (db) => {
    const rows = db.prepare("select id, text_norm from memories order by id").all() as { id: string; text_norm: string }[];
    assert.deepEqual(rows, [{ id: "m-lower", text_norm: "likes green tea" }, { id: "m-upper", text_norm: `token ${REDACTED} noted` }]);
  });
});

test("npm run dream masks saved history before it reads any", async () => {
  const install = await oldInstall("dream");
  const env: NodeJS.ProcessEnv = { ...process.env, ORBIT_DATA_DIR: install.dataDir };
  for (const name of CLEAN_ENV) delete env[name];
  const code = `process.chdir(${JSON.stringify(install.dir)});
process.argv = [process.argv[0], "--user", "a@orbit.local"];
await import(${JSON.stringify(dreamUrl)});`;
  const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", "-e", code], { cwd: repo, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
  assert.match(result.stderr, /masked saved credentials/, result.stdout);
  assert.doesNotMatch(result.stdout, /masked saved credentials/, "the command printed its log where its JSON lines go");
  const files = ["orbit.db", "orbit.db-wal"].filter((name) => fs.existsSync(path.join(install.dataDir, name)));
  for (const name of files) {
    const bytes = fs.readFileSync(path.join(install.dataDir, name));
    for (const [what, key] of Object.entries(install.keys)) assert.equal(bytes.includes(key), false, `${name} still holds ${what} after the dream command ran`);
  }
});
