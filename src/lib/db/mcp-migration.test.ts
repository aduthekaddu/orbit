import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { getDb } from "./index";

type ForeignKey = { id: number; seq: number; table: string; from: string; to: string; on_delete: string };

const keys = (table: string) => getDb().$client.prepare(`PRAGMA foreign_key_list(${table})`).all() as ForeignKey[];
const shape = (table: string) => keys(table).map(({ table: parent, from, to, on_delete }) => ({ parent, from, to, onDelete: on_delete }))
  .sort((a, b) => `${a.parent}.${a.from}`.localeCompare(`${b.parent}.${b.from}`));

test("the Slice 23 migration only adds tables and indexes", () => {
  const journal = JSON.parse(fs.readFileSync(path.join("drizzle", "meta", "_journal.json"), "utf8")) as { entries: { tag: string }[] };
  const owners = journal.entries.filter(({ tag }) => fs.readFileSync(path.join("drizzle", `${tag}.sql`), "utf8").includes("mcp_servers"));
  assert.equal(owners.length, 1, "one migration creates the MCP tables");
  const statements = fs.readFileSync(path.join("drizzle", `${owners[0].tag}.sql`), "utf8").split("--> statement-breakpoint").map((part) => part.trim()).filter(Boolean);
  assert.ok(statements.length > 0);
  for (const statement of statements) assert.match(statement, /^CREATE (UNIQUE )?(TABLE|INDEX) /, statement.slice(0, 80));
  assert.equal(statements.some((statement) => statement.includes("__new_")), false);
});

test("MCP rows cascade with their owner, server, or chat, and a call outlives its server", () => {
  assert.deepEqual(shape("mcp_servers"), [{ parent: "user", from: "user_id", to: "id", onDelete: "CASCADE" }]);
  assert.deepEqual(shape("mcp_tool_permissions"), [
    { parent: "mcp_servers", from: "server_id", to: "id", onDelete: "CASCADE" },
    { parent: "mcp_servers", from: "user_id", to: "user_id", onDelete: "CASCADE" },
    { parent: "user", from: "user_id", to: "id", onDelete: "CASCADE" },
  ]);
  const composite = keys("mcp_tool_permissions").filter((key) => key.table === "mcp_servers");
  assert.equal(new Set(composite.map((key) => key.id)).size, 1, "the server key is one owner-matched composite key");
  assert.deepEqual(shape("mcp_calls"), [
    { parent: "chats", from: "chat_id", to: "id", onDelete: "CASCADE" },
    { parent: "user", from: "user_id", to: "id", onDelete: "CASCADE" },
  ]);

  const sqlite = getDb().$client;
  for (const id of ["mcp-owner", "mcp-other"]) {
    sqlite.prepare("INSERT INTO user (id, name, email) VALUES (?, ?, ?)").run(id, id, `${id}@orbit.test`);
    sqlite.prepare("INSERT INTO chats (id, user_id, created_at, updated_at) VALUES (?, ?, 1, 1)").run(`${id}-chat`, id);
  }
  const server = sqlite.prepare("INSERT INTO mcp_servers (id, user_id, label, url, auth_kind, created_at, updated_at) VALUES (?, ?, 'Server', 'https://mcp.example/mcp', 'none', 1, 1)");
  server.run("server-a", "mcp-owner");
  const permission = sqlite.prepare("INSERT INTO mcp_tool_permissions (user_id, server_id, tool_name, mode, updated_at) VALUES (?, ?, ?, ?, 1)");
  permission.run("mcp-owner", "server-a", "echo", "off");
  assert.throws(() => permission.run("mcp-other", "server-a", "echo", "off"), /FOREIGN KEY/, "a permission cannot point at another owner's server");
  assert.throws(() => permission.run("mcp-owner", "server-a", "other", "ask"), /CHECK/, "Ask has no row");
  const call = sqlite.prepare(`INSERT INTO mcp_calls (id, user_id, chat_id, reply_id, tool_call_id, submission_id, server_id, server_revision, approved_hash, tool_name, alias, mode, args, status, reason, display, created_at, updated_at)
    VALUES (?, 'mcp-owner', 'mcp-owner-chat', 'reply', ?, 'prompt', 'server-a', 1, 'hash', 'echo', 'mcp_echo', ?, '{}', ?, ?, '{}', 1, 1)`);
  call.run("call-1", "tool-1", "ask", "waiting", null);
  assert.throws(() => call.run("call-2", "tool-1", "ask", "waiting", null), /UNIQUE/, "one row per reply tool call");
  assert.throws(() => call.run("call-3", "tool-3", "always", "waiting", null), /CHECK/, "an Always call never waits");
  assert.throws(() => call.run("call-4", "tool-4", "ask", "expired", null), /CHECK/, "an expired call names its reason");
  assert.throws(() => call.run("call-5", "tool-5", "ask", "denied", "skipped"), /CHECK/, "only expired and not-sent carry a reason");
  assert.throws(() => call.run("call-6", "tool-6", "ask", "dispatching", null), /CHECK/, "a dispatching call names its claim");
  assert.throws(() => server.run("server-b", "mcp-owner") && sqlite.prepare("UPDATE mcp_servers SET catalog_state = 'ready' WHERE id = 'server-b'").run(), /CHECK/, "ready needs a pin");

  sqlite.prepare("DELETE FROM mcp_servers WHERE id = 'server-a'").run();
  assert.equal(sqlite.prepare("SELECT count(*) FROM mcp_tool_permissions WHERE server_id = 'server-a'").pluck().get(), 0);
  assert.equal(sqlite.prepare("SELECT count(*) FROM mcp_calls WHERE server_id = 'server-a'").pluck().get(), 1, "the outcome stays with its chat");
  sqlite.prepare("DELETE FROM chats WHERE id = 'mcp-owner-chat'").run();
  assert.equal(sqlite.prepare("SELECT count(*) FROM mcp_calls").pluck().get(), 0);
  sqlite.prepare("DELETE FROM user WHERE id IN ('mcp-owner', 'mcp-other')").run();
  assert.equal(sqlite.prepare("SELECT count(*) FROM mcp_servers").pluck().get(), 0);
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
});
