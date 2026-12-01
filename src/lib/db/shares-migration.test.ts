import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as sqliteVec from "sqlite-vec";
import { dataDirectory } from "../paths";
import { registerMigrationFunctions } from "./index";

test("the shares and share revision migrations preserve chats and existing publications", () => {
  const work = mkdtempSync(join(dataDirectory(), "shares-migration-"));
  const sqlite = new Database(join(work, "orbit.db"));
  try {
    const previous = join(work, "previous");
    cpSync("drizzle", previous, { recursive: true });
    const journalPath = join(previous, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8"));
    const sharesAt = journal.entries.findIndex(({ tag }: { tag: string }) => tag.endsWith("_shares"));
    assert.ok(sharesAt > 0);
    assert.match(journal.entries[sharesAt - 1].tag, /_mcp_servers$/);
    writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.slice(0, sharesAt) }));

    sqlite.pragma("foreign_keys = ON");
    sqliteVec.load(sqlite);
    registerMigrationFunctions(sqlite);
    const db = drizzle(sqlite);
    migrate(db, { migrationsFolder: previous });
    sqlite.exec(`
      INSERT INTO user (id, name, email) VALUES ('legacy', 'Legacy', 'legacy@orbit.test');
      INSERT INTO chats (id, user_id, head_id, title, created_at, updated_at)
        VALUES ('chat', 'legacy', 'reply', 'Legacy chat', 1, 2);
      INSERT INTO messages (id, chat_id, role, content, parts, position, created_at)
        VALUES ('reply', 'chat', 'assistant', 'Legacy reply', '[{"type":"text","text":"Legacy reply"}]', 0, 2);
      INSERT INTO artifacts (id, user_id, chat_id, message_id, text_ordinal, block_index, kind, language, code, derived_title, lineage_id, created_at, updated_at)
        VALUES ('artifact', 'legacy', 'chat', 'reply', 0, 0, 'html', 'html', '<p>Legacy artifact</p>', 'Artifact', 'artifact', 2, 2);
      INSERT INTO attachments (id, user_id, upload_key, name, kind, media_type, size, sha256, text_chars, created_at, state)
        VALUES ('attachment', 'legacy', 'upload', 'legacy.txt', 'text', 'text/plain', 1, 'digest', 1, 2, 'pending');
      INSERT INTO mcp_servers (id, user_id, label, url, auth_kind, created_at, updated_at)
        VALUES ('server', 'legacy', 'Legacy MCP', 'https://mcp.example/mcp', 'none', 2, 2);
    `);
    const legacyRows = () => ["user", "chats", "messages", "artifacts", "attachments", "mcp_servers"].map((table) =>
      sqlite.prepare<[], Record<string, unknown>>(`SELECT * FROM ${table}`).all(),
    );
    const before = legacyRows();
    assert.ok(before.every((rows) => rows.length === 1));

    writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.slice(0, sharesAt + 1) }));
    migrate(db, { migrationsFolder: previous });
    assert.deepEqual(legacyRows(), before);
    assert.deepEqual(sqlite.prepare("SELECT * FROM shares").all(), []);
    sqlite.exec(`
      INSERT INTO shares (id, user_id, chat_id, token, title, snapshot, created_at, updated_at)
        VALUES ('share', 'legacy', 'chat', 'legacy-token', 'Legacy chat', '{}', 2, 2);
    `);
    const published = sqlite.prepare("SELECT * FROM shares").all();

    migrate(db, { migrationsFolder: "drizzle" });
    const after = legacyRows();
    assert.deepEqual(after, before.map((rows, index) => index === 1
      ? rows.map((row) => ({ ...row, share_revision: 0 }))
      : rows));
    assert.deepEqual(sqlite.prepare("SELECT * FROM shares").all(), published);
    assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
    assert.equal(sqlite.pragma("integrity_check", { simple: true }), "ok");
  } finally {
    sqlite.close();
    rmSync(work, { recursive: true, force: true });
  }
});
