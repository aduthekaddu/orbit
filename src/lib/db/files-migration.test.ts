import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as sqliteVec from "sqlite-vec";
import { registerMigrationFunctions } from "./index";

type Journal = { entries: { tag: string }[] };

const repo = process.cwd();
const work = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-files-migration-"));
let db: Database.Database;
let fresh: Database.Database;

// Every journal entry before the first one that creates `attachments` is what an install had before Slice 20.
function migrations(name: string, upTo: "before-files" | "all") {
  const target = path.join(work, name);
  fs.cpSync(path.join(repo, "drizzle"), target, { recursive: true });
  if (upTo === "before-files") {
    const journalFile = path.join(target, "meta", "_journal.json");
    const journal = JSON.parse(fs.readFileSync(journalFile, "utf8")) as Journal;
    const first = journal.entries.findIndex((entry) => /CREATE TABLE `attachments`/.test(fs.readFileSync(path.join(target, `${entry.tag}.sql`), "utf8")));
    assert.ok(first > 0, "a migration creates the attachments table");
    fs.writeFileSync(journalFile, JSON.stringify({ ...journal, entries: journal.entries.slice(0, first) }, null, 2));
  }
  return target;
}

function open(file: string) {
  const sqlite = new Database(path.join(work, file));
  // The same connection setup as getDb in ./index.ts, so foreign key actions run during the migration.
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqliteVec.load(sqlite);
  registerMigrationFunctions(sqlite);
  return sqlite;
}

before(() => {
  db = open("upgraded.db");
  migrate(drizzle(db), { migrationsFolder: migrations("before-files", "before-files") });
  db.prepare("INSERT INTO user (id, name, email, role) VALUES ('admin', 'Admin', 'admin@orbit.test', 'admin')").run();
  db.prepare("INSERT INTO chats (id, user_id, title, created_at, updated_at) VALUES ('old-chat', 'admin', 'Screenshots', 1, 2)").run();
  db.prepare(`INSERT INTO messages (id, chat_id, role, content, parts, position, created_at)
    VALUES ('old-prompt', 'old-chat', 'user', 'look', '[{"type":"text","text":"look"},{"type":"file","url":"https://example.test/a.png","mediaType":"image/png"}]', 0, 1)`).run();
  migrate(drizzle(db), { migrationsFolder: migrations("after", "all") });
  fresh = open("fresh.db");
  migrate(drizzle(fresh), { migrationsFolder: migrations("fresh", "all") });
});

after(() => {
  db?.close();
  fresh?.close();
  fs.rmSync(work, { recursive: true, force: true });
});

const insert = (sqlite: Database.Database, values: { id: string; state: string; chat: string | null; message: string | null; kind?: string; chars?: number | null; size?: number }) =>
  sqlite.prepare(`INSERT INTO attachments (id, user_id, upload_key, name, kind, media_type, size, sha256, text_chars, created_at, state, chat_id, message_id)
    VALUES (?, 'admin', ?, 'fixture.txt', ?, 'text/plain', ?, ?, ?, 1, ?, ?, ?)`)
    .run(values.id, `key-${values.id}`, values.kind ?? "text", values.size ?? 1, "a".repeat(64), values.chars === undefined ? 1 : values.chars, values.state, values.chat, values.message);

test("an upgraded install keeps its chats and legacy parts, and both databases get the same attachments table", () => {
  assert.deepEqual(db.prepare("SELECT id, title FROM chats").all(), [{ id: "old-chat", title: "Screenshots" }]);
  assert.match(db.prepare("SELECT parts FROM messages WHERE id = 'old-prompt'").pluck().get() as string, /example\.test/);
  const columns = (sqlite: Database.Database) => sqlite.pragma("table_info(attachments)");
  assert.deepEqual(columns(db), columns(fresh));
  const indexes = (sqlite: Database.Database) => sqlite.prepare("SELECT name, sql FROM sqlite_schema WHERE tbl_name = 'attachments' ORDER BY name").all();
  assert.deepEqual(indexes(db), indexes(fresh));
});

test("the state decides the chat and message columns, and the kind decides the text length", () => {
  insert(db, { id: "pending", state: "pending", chat: null, message: null });
  insert(db, { id: "sent", state: "sent", chat: "old-chat", message: "old-prompt" });
  for (const bad of [
    { id: "pending-in-chat", state: "pending", chat: "old-chat", message: "old-prompt" },
    { id: "sent-alone", state: "sent", chat: null, message: null },
    { id: "half", state: "deleted", chat: "old-chat", message: null },
    { id: "unknown", state: "archived", chat: null, message: null },
    { id: "image-chars", state: "pending", chat: null, message: null, kind: "image", chars: 3 },
    { id: "text-no-chars", state: "pending", chat: null, message: null, chars: null },
    { id: "empty", state: "pending", chat: null, message: null, size: 0 },
  ]) {
    assert.throws(() => insert(db, bad), /CHECK constraint failed/, bad.id);
  }
  assert.throws(() => db.prepare(`INSERT INTO attachments (id, user_id, upload_key, name, kind, media_type, size, sha256, text_chars, created_at, state)
    VALUES ('again', 'admin', 'key-pending', 'again.txt', 'text', 'text/plain', 1, ?, 1, 1, 'pending')`).run("b".repeat(64)), /UNIQUE/, "an owner's upload key names one upload");
});

test("a chat delete cascades its sent rows and leaves the owner's pending upload", () => {
  db.prepare("DELETE FROM chats WHERE id = 'old-chat'").run();
  assert.deepEqual(db.prepare("SELECT id, state FROM attachments ORDER BY id").all(), [{ id: "pending", state: "pending" }]);
  db.prepare("DELETE FROM user WHERE id = 'admin'").run();
  assert.equal(db.prepare("SELECT count(*) FROM attachments").pluck().get(), 0);
  assert.deepEqual(db.pragma("foreign_key_check"), []);
});
