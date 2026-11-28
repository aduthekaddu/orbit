import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { eq } from "drizzle-orm";
import { Redactor } from "../chat-errors";
import { getDb } from "../db";
import { chats, mcpCalls, mcpServers, mcpToolPermissions, messages, user } from "../db/schema";
import { switchChatTools } from "../messages";
import { callView, claimCall, decideCall, expireCalls, recordCall, settleAbandoned, settleCall, type NewCall } from "./calls";
import { wrapOutput, MCP_FIELD_CHARS, MCP_TRUNCATED } from "./execute";
import { mcpCallText, MCP_UNKNOWN_TEXT } from "./types";

const owner = "calls-owner";
const member = "calls-member";
const server = "calls-server";
const local = "calls-local";

function chat(id: string, userId = owner) {
  const prompt = `${id}-prompt`;
  const reply = `${id}-reply`;
  const db = getDb();
  db.insert(chats).values({ id, userId, title: "Calls", createdAt: new Date(), updatedAt: new Date(), headId: reply }).run();
  db.insert(messages).values({ id: prompt, chatId: id, role: "user", content: "", parts: "[]", position: 0, createdAt: new Date() }).run();
  db.insert(messages).values({ id: reply, chatId: id, parentId: prompt, role: "assistant", content: "", parts: "[]", position: 1, createdAt: new Date() }).run();
  return { chatId: id, prompt, reply };
}

function serverRow(id: string, userId: string, url: string) {
  getDb().insert(mcpServers).values({
    id, userId, label: "Calls server", url, authKind: "none", catalogState: "ready",
    approvedDefinitions: "[]", approvedHash: "pin", createdAt: new Date(), updatedAt: new Date(),
  }).run();
}

function call(where: ReturnType<typeof chat>, input: Partial<NewCall> = {}): NewCall {
  return {
    id: randomUUID(), userId: owner, chatId: where.chatId, replyId: where.reply, toolCallId: randomUUID(), submissionId: where.prompt,
    serverId: server, serverRevision: 1, approvedHash: "pin", toolName: "delete_note", alias: "mcp_calls_delete_note", mode: "ask",
    args: '{"id":"1"}', display: JSON.stringify({ serverLabel: "Calls server", origin: "https://mcp.example", hints: { destructiveHint: true } }),
    ...input,
  };
}

const status = (id: string) => getDb().select({ status: mcpCalls.status, reason: mcpCalls.reason }).from(mcpCalls).where(eq(mcpCalls.id, id)).get();

before(() => {
  for (const id of [owner, member]) getDb().insert(user).values({ id, name: id, email: `${id}@orbit.test`, role: id === owner ? "admin" : "member" }).run();
  serverRow(server, owner, "https://mcp.example/mcp");
  serverRow(local, member, "http://127.0.0.1:65000/mcp");
});

after(() => {
  getDb().$client.close();
});

test("two claims of one allowed call give exactly one dispatch, and another process's claim reads as unknown", () => {
  const where = chat("claims");
  getDb().insert(mcpToolPermissions).values({ userId: owner, serverId: server, toolName: "echo", mode: "always", updatedAt: new Date() }).run();
  const row = recordCall(call(where, { mode: "always", toolName: "echo" }));
  assert.equal(row.status, "allowed");
  const claims = [claimCall(owner, row.id, "boot-a"), claimCall(owner, row.id, "boot-a")];
  assert.deepEqual(claims.map((claim) => claim.claimed), [true, false]);
  assert.deepEqual(claims[1], { claimed: false, state: { status: "dispatching", claimedBy: "boot-a" } });
  // A process that restarted cannot tell whether boot-a sent the request, so it never sends it again.
  assert.deepEqual(claimCall(owner, row.id, "boot-b"), { claimed: false, state: { status: "unknown" } });
  assert.equal(status(row.id)?.status, "unknown");
  assert.deepEqual(claimCall(member, row.id), { claimed: false, state: null }, "another account's id claims nothing");
  getDb().delete(mcpToolPermissions).run();
});

test("opposite answers record one decision; the same answer again reads it", () => {
  const where = chat("decide");
  const row = recordCall(call(where));
  assert.equal(row.status, "waiting");
  assert.equal(decideCall(member, row.id, true).kind, "missing", "another account cannot answer");
  const first = decideCall(owner, row.id, false);
  const second = decideCall(owner, row.id, true);
  assert.equal(first.kind, "recorded");
  assert.ok(second.kind === "refused" && second.conflict);
  assert.equal(status(row.id)?.status, "denied");
  const repeat = decideCall(owner, row.id, false);
  assert.ok(repeat.kind === "recorded");
  assert.equal(callView(repeat.row).text, "Denied");
  assert.equal(claimCall(owner, row.id).claimed, false, "a denied call is never claimed");
});

test("an answer to a call whose reply left the active path expires it as skipped", () => {
  const where = chat("branch");
  const row = recordCall(call(where));
  getDb().update(chats).set({ headId: where.prompt }).where(eq(chats.id, where.chatId)).run();
  const answer = decideCall(owner, row.id, true);
  assert.ok(answer.kind === "refused" && !answer.conflict);
  assert.equal(callView(answer.row).text, "Skipped");
});

test("a claim re-reads the saved state and expires a call it no longer allows", () => {
  const cases: [string, (where: ReturnType<typeof chat>) => void, string][] = [
    ["permission-changed", () => getDb().insert(mcpToolPermissions).values({ userId: owner, serverId: server, toolName: "delete_note", mode: "off", updatedAt: new Date() }).run(), "Permission changed"],
    ["turned-off", (where) => getDb().update(chats).set({ disabledTools: JSON.stringify([`mcp:${server}`]) }).where(eq(chats.id, where.chatId)).run(), "Turned off in this chat"],
    ["connection-changed", () => getDb().update(mcpServers).set({ revision: 2 }).where(eq(mcpServers.id, server)).run(), "Connection changed"],
    ["catalog-changed", () => getDb().update(mcpServers).set({ catalogState: "changed" }).where(eq(mcpServers.id, server)).run(), "Server tools changed"],
  ];
  for (const [reason, change, text] of cases) {
    const where = chat(`live-${reason}`);
    const row = recordCall(call(where));
    assert.equal(decideCall(owner, row.id, true).kind, "recorded", reason);
    change(where);
    assert.deepEqual(claimCall(owner, row.id), { claimed: false, state: { status: "expired", reason } }, reason);
    assert.equal(callView({ ...row, ...status(row.id)! }).text, text, reason);
    getDb().delete(mcpToolPermissions).run();
    getDb().update(mcpServers).set({ revision: 1, catalogState: "ready" }).where(eq(mcpServers.id, server)).run();
  }
});

test("a member's call to a loopback server expires under public network policy", () => {
  const where = chat("policy", member);
  getDb().insert(mcpToolPermissions).values({ userId: member, serverId: local, toolName: "echo", mode: "always", updatedAt: new Date() }).run();
  const row = recordCall(call(where, { userId: member, serverId: local, mode: "always", toolName: "echo" }));
  assert.deepEqual({ status: row.status, reason: row.reason }, { status: "expired", reason: "policy" });
  assert.equal(callView(row).text, "Blocked by hosting policy");
});

test("an abandoned dispatching claim is shown and written as unknown, and is never claimed again", () => {
  const where = chat("abandoned");
  const id = randomUUID();
  getDb().insert(mcpCalls).values({ ...call(where, { id }), status: "dispatching", claimedBy: "stopped-process", createdAt: new Date(), updatedAt: new Date() }).run();
  const row = getDb().select().from(mcpCalls).where(eq(mcpCalls.id, id)).get()!;
  assert.equal(callView(row).text, MCP_UNKNOWN_TEXT);
  assert.equal(settleAbandoned(owner, where.chatId), 1);
  assert.equal(status(id)?.status, "unknown");
  assert.equal(claimCall(owner, id).claimed, false);
  assert.equal(settleCall(owner, id, { type: "finish", isError: false })?.status, "unknown", "no outcome replaces unknown");
});

test("a chat sweep keeps the reply a turn continues, and a switch-off expires only that server in that chat", () => {
  const first = chat("sweep-a");
  const other = recordCall(call(first));
  // A regenerate moved the head to a new reply, which proposes a call of its own.
  const next = `${first.chatId}-next`;
  getDb().insert(messages).values({ id: next, chatId: first.chatId, parentId: first.prompt, role: "assistant", content: "", parts: "[]", position: 1, createdAt: new Date() }).run();
  getDb().update(chats).set({ headId: next }).where(eq(chats.id, first.chatId)).run();
  const kept = recordCall(call({ ...first, reply: next }));
  assert.equal(expireCalls({ by: "chat", userId: owner, chatId: first.chatId, except: next }, "skipped"), 1);
  assert.equal(status(kept.id)?.status, "waiting");
  assert.deepEqual(status(other.id), { status: "expired", reason: "skipped" });

  const second = chat("sweep-b");
  const elsewhere = recordCall(call(second));
  assert.equal(switchChatTools(first.chatId, owner, { off: [`mcp:${server}`], on: [] }).status, "saved");
  assert.deepEqual(status(kept.id), { status: "expired", reason: "turned-off" });
  assert.equal(status(elsewhere.id)?.status, "waiting", "another chat keeps its call");
  assert.equal(mcpCallText({ status: "expired", reason: "turned-off" }), "Turned off in this chat");
});

test("output keeps provenance, cuts long text, drops binary content and masks the owner's credential", () => {
  const bearer = "calls-bearer-credential-0001";
  const redact = new Redactor(null, { apiKey: bearer });
  const long = "x".repeat(MCP_FIELD_CHARS + 50);
  const text = wrapOutput("Calls server", "echo", { content: [{ type: "text", text: `token ${bearer} ${long}` }, { type: "image", data: "AAAA", mimeType: "image/png" }] }, redact);
  assert.deepEqual(Object.keys(text).sort(), ["content", "isError", "server", "tool", "untrusted"]);
  assert.equal(text.untrusted, true);
  assert.equal(text.content?.length, 1, "the image is dropped");
  const shown = text.content![0].text;
  assert.equal(shown.includes(bearer), false);
  assert.ok(shown.endsWith(MCP_TRUNCATED) && shown.length <= MCP_FIELD_CHARS + "[redacted]".length);
  const structured = wrapOutput("Calls server", "echo", { content: [], structuredContent: { text: bearer, nested: { long } }, isError: true }, redact);
  assert.equal(structured.isError, true);
  assert.equal(JSON.stringify(structured).includes(bearer), false);
  assert.equal(JSON.stringify(structured).includes("x".repeat(MCP_FIELD_CHARS)), false);
});
