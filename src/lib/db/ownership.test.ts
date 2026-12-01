import assert from "node:assert/strict";
import test from "node:test";
import { getDb } from "./index";

const direct = ["account", "artifacts", "chats", "hidden_models", "mcp_calls", "mcp_servers", "mcp_tool_permissions", "memories", "memory_runs", "provider_connections", "session", "shares", "tool_status", "user_github", "user_preferences"];
const derived = [
  "artifacts_fts", "artifacts_fts_config", "artifacts_fts_data", "artifacts_fts_docsize", "artifacts_fts_idx",
  "memories_fts", "memories_fts_config", "memories_fts_data", "memories_fts_docsize", "memories_fts_idx",
  "memories_vec", "memories_vec_chunks", "memories_vec_info", "memories_vec_rowids", "memories_vec_vector_chunks00",
  "messages_fts", "messages_fts_config", "messages_fts_data", "messages_fts_docsize", "messages_fts_idx",
];
const instance = ["__drizzle_migrations", "instance_settings", "pending_connection", "sqlite_sequence", "startup_passes", "verification"];

test("every SQLite table has an owner or a documented instance purpose, and user rows cascade", async (t) => {
  const sqlite = getDb().$client;
  try {
    const tables = sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").pluck().all();
    const attachedTable = tables.includes("attachments") ? ["attachments"] : [];
    assert.deepEqual(tables.sort(), [...direct, ...attachedTable, ...derived, ...instance, "invites", "messages", "user"].sort());
    const cascade = (table: string, column: string, owner: string) => {
      const info = sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string; notnull: number }[];
      assert.equal(info.find((row) => row.name === column)?.notnull, 1, `${table}.${column}`);
      const keys = sqlite.prepare(`PRAGMA foreign_key_list(${table})`).all() as { from: string; table: string; to: string; on_delete: string }[];
      assert.ok(keys.some((key) => key.from === column && key.table === owner && key.to === "id" && key.on_delete === "CASCADE"), table);
    };
    for (const table of direct) cascade(table, "user_id", "user");
    cascade("invites", "created_by", "user");
    cascade("messages", "chat_id", "chats");
    cascade("shares", "chat_id", "chats");

    for (const [id, role] of [["alpha", "admin"], ["beta", "member"]]) {
      sqlite.prepare("INSERT INTO user (id, name, email, role) VALUES (?, ?, ?, ?)").run(id, id, `${id}@orbit.test`, role);
      sqlite.prepare("INSERT INTO account (id, account_id, provider_id, user_id) VALUES (?, ?, 'credential', ?)").run(id, id, id);
      sqlite.prepare("INSERT INTO session (id, token, expires_at, user_id) VALUES (?, ?, 1, ?)").run(id, id, id);
      sqlite.prepare("INSERT INTO provider_connections (id, user_id, kind, label, base_url_ciphertext, api_key_ciphertext, created_at) VALUES (?, ?, 'openai-compatible', 'Provider', 'https://provider.example/v1', '', 1)").run(id, id);
      sqlite.prepare("INSERT INTO hidden_models (user_id, connection_id, model_id) VALUES (?, ?, 'model')").run(id, id);
      sqlite.prepare("INSERT INTO user_preferences (user_id, default_connection_id, updated_at) VALUES (?, ?, 1)").run(id, id);
      sqlite.prepare("INSERT INTO user_github (user_id, updated_at) VALUES (?, 1)").run(id);
      sqlite.prepare("INSERT INTO tool_status (user_id, tool_id, last_ok_at) VALUES (?, 'web_search', 1)").run(id);
      sqlite.prepare("INSERT INTO chats (id, user_id, created_at, updated_at) VALUES (?, ?, 1, 1)").run(id, id);
      sqlite.prepare("INSERT INTO shares (id, user_id, chat_id, token, title, snapshot, created_at, updated_at) VALUES (?, ?, ?, ?, 'Shared chat', '{}', 1, 1)")
        .run(id, id, id, id.padEnd(43, "_"));
      sqlite.prepare("INSERT INTO messages (id, chat_id, role, content, parts, position, created_at) VALUES (?, ?, 'user', ?, '[]', 0, 1)").run(id, id, `${id}message`);
      sqlite.prepare(`INSERT INTO artifacts (id, user_id, chat_id, message_id, text_ordinal, block_index, kind, language, code, derived_title, user_title, lineage_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, 0, 0, 'html', 'html', ?, 'Page', ?, ?, 1, 1)`).run(id, id, id, id, `<p>${id}artifact</p>`, `${id}title`, id);
      const memory = sqlite.prepare("INSERT INTO memories (id, user_id, kind, text, text_norm, source_chat_id, source_message_id, created_at) VALUES (?, ?, 'fact', ?, ?, ?, ?, 1)")
        .run(id, id, `${id}memory`, `${id}memory`, id, id);
      sqlite.prepare("INSERT INTO memories_vec (rowid, user_id, embedding) VALUES (cast(? AS integer), ?, ?)")
        .run(memory.lastInsertRowid, id, Buffer.from(Float32Array.from({ length: 768 }, () => 1).buffer));
      sqlite.prepare("INSERT INTO memory_runs (user_id, date, state, started_at, chat_ids, done_chat_ids, retry_chat_ids, added, merged) VALUES (?, '2026-11-27', 'done', 1, '[]', '[]', '[]', 1, 0)").run(id);
      sqlite.prepare("INSERT INTO mcp_servers (id, user_id, label, url, auth_kind, created_at, updated_at) VALUES (?, ?, 'Server', 'https://mcp.example/mcp', 'none', 1, 1)").run(id, id);
      sqlite.prepare("INSERT INTO mcp_tool_permissions (user_id, server_id, tool_name, mode, updated_at) VALUES (?, ?, 'echo', 'off', 1)").run(id, id);
      sqlite.prepare(`INSERT INTO mcp_calls (id, user_id, chat_id, reply_id, tool_call_id, submission_id, server_id, server_revision, approved_hash, tool_name, alias, mode, args, status, display, created_at, updated_at)
        VALUES (?, ?, ?, 'reply', 'call', 'prompt', ?, 1, 'hash', 'echo', 'mcp_echo', 'ask', '{}', 'waiting', '{}', 1, 1)`).run(id, id, id, id);
    }
    const needle = (table: "artifacts_fts" | "memories_fts" | "messages_fts", word: string) =>
      sqlite.prepare(`SELECT count(*) FROM ${table} WHERE ${table} MATCH ?`).pluck().get(word);
    assert.equal(needle("memories_fts", "alphamemory"), 1);
    assert.equal(needle("messages_fts", "alphamessage"), 1);
    assert.equal(needle("artifacts_fts", "alphaartifact"), 1);
    assert.equal(needle("artifacts_fts", "betatitle"), 1);
    assert.equal(sqlite.prepare("SELECT count(*) FROM memories_vec WHERE user_id = 'alpha'").pluck().get(), 1);
    assert.throws(() => sqlite.exec("UPDATE user SET role = 'admin' WHERE id = 'beta'"), /UNIQUE/);

    sqlite.exec(`
      INSERT INTO invites (id, token_hash, created_by, created_at, expires_at, used_at, used_by)
      VALUES ('invite', 'synthetic-hash', 'alpha', 1, 100, 3, 'beta');
      DELETE FROM user WHERE id = 'beta';
    `);
    assert.deepEqual(sqlite.prepare("SELECT used_at, used_by FROM invites").get(), { used_at: 3, used_by: null });
    for (const table of [...direct, "memories_vec"]) {
      assert.deepEqual(sqlite.prepare(`SELECT user_id FROM ${table}`).pluck().all(), ["alpha"], table);
    }
    assert.deepEqual(sqlite.prepare("SELECT chat_id FROM messages").pluck().all(), ["alpha"]);
    assert.deepEqual(sqlite.prepare("SELECT id FROM user").pluck().all(), ["alpha"]);
    assert.equal(needle("memories_fts", "betamemory"), 0);
    assert.equal(needle("messages_fts", "betamessage"), 0);
    assert.equal(needle("memories_fts", "alphamemory"), 1);
    assert.equal(needle("messages_fts", "alphamessage"), 1);
    assert.equal(needle("artifacts_fts", "betaartifact"), 0);
    assert.equal(needle("artifacts_fts", "betatitle"), 0);
    assert.equal(needle("artifacts_fts", "alphaartifact"), 1);
    sqlite.exec("INSERT INTO artifacts_fts(artifacts_fts, rank) VALUES ('integrity-check', 1)");
    assert.equal(sqlite.prepare("SELECT count(*) FROM instance_settings").pluck().get(), 1);
    assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
    const counts = Object.fromEntries([...direct, "memories_vec"].map((table) => [
      table, sqlite.prepare(`SELECT count(*) FROM ${table} WHERE user_id = 'beta'`).pluck().get(),
    ]));
    t.diagnostic(`Removed member rows ${JSON.stringify({
      ...counts,
      user: sqlite.prepare("SELECT count(*) FROM user WHERE id = 'beta'").pluck().get(),
      messages: sqlite.prepare("SELECT count(*) FROM messages WHERE chat_id = 'beta'").pluck().get(),
      messages_fts: needle("messages_fts", "betamessage"),
      memories_fts: needle("memories_fts", "betamemory"),
      artifacts_fts: needle("artifacts_fts", "betaartifact"),
    })}`);

    await t.test("pending attachments and sent or deleted references cascade with their actual owner and source", () => {
      const keys = sqlite.pragma("foreign_key_list(attachments)") as Array<{ from: string; table: string; on_delete: string }>;
      for (const [column, table] of [["user_id", "user"], ["chat_id", "chats"], ["message_id", "messages"]]) {
        assert.ok(keys.some((key) => key.from === column && key.table === table && key.on_delete === "CASCADE"),
          `attachments.${column} must reference ${table} with ON DELETE CASCADE`);
      }
      const ownerColumn = (sqlite.pragma("table_info(attachments)") as Array<{ name: string; notnull: number }>).find(({ name }) => name === "user_id");
      assert.equal(ownerColumn?.notnull, 1);

      const row = sqlite.prepare(`INSERT INTO attachments
        (id, user_id, upload_key, name, kind, media_type, size, sha256, text_chars, created_at, state, chat_id, message_id)
        VALUES (?, ?, ?, 'owner-fixture.txt', 'text', 'text/plain', 1, ?, 1, 1, ?, ?, ?)`);
      const sha = "a".repeat(64);
      const fixture = sqlite.transaction(() => {
        for (const owner of ["files-alpha", "files-beta"]) {
          sqlite.prepare("INSERT INTO user (id, name, email, role) VALUES (?, ?, ?, 'member')").run(owner, owner, `${owner}@orbit.test`);
          sqlite.prepare("INSERT INTO chats (id, user_id, created_at, updated_at) VALUES (?, ?, 1, 1)").run(owner, owner);
          sqlite.prepare("INSERT INTO messages (id, chat_id, role, content, parts, position, created_at) VALUES (?, ?, 'user', '', '[]', 0, 1)").run(owner, owner);
          for (const state of ["pending", "sent", "deleted"]) {
            const source = state === "pending" ? null : owner;
            row.run(`${owner}-${state}`, owner, state, sha, state, source, source);
          }
        }
        const states = (owner: string) => sqlite.prepare("SELECT state FROM attachments WHERE user_id = ? ORDER BY state").pluck().all(owner);
        assert.deepEqual(states("files-alpha"), ["deleted", "pending", "sent"]);
        sqlite.prepare("DELETE FROM chats WHERE id = ?").run("files-alpha");
        assert.deepEqual(states("files-alpha"), ["pending"]);
        assert.deepEqual(states("files-beta"), ["deleted", "pending", "sent"]);
        sqlite.prepare("DELETE FROM user WHERE id = ?").run("files-beta");
        assert.deepEqual(states("files-beta"), []);
        assert.deepEqual(states("files-alpha"), ["pending"]);
        assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
      });
      try {
        fixture();
      } finally {
        sqlite.prepare("DELETE FROM user WHERE id IN ('files-alpha', 'files-beta')").run();
      }
    });
  } finally {
    sqlite.close();
  }
});
