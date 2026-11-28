import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test, { after, before } from "node:test";
import { eq } from "drizzle-orm";
import { startMockMcp, type GenericMockMcp, type MockMcp } from "../../../../scripts/qa/mock-mcp.mjs";
import { seedTestConnection } from "@/lib/connection-fixture";
import { getDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { eventually } from "@/lib/eventually.mjs";
import { discoverCatalog } from "@/lib/mcp/discover";
import { approveCatalog, createServer, getServer, setToolMode } from "@/lib/mcp/store";
import type { McpCallPart } from "@/lib/mcp/types";
import { parseViewer } from "@/lib/policy";
import { savePreferences } from "@/lib/preferences";

// Drives the real chat, history and decision routes against the QA mock provider and the generic MCP fixture:
// one Ask call from proposal to dispatch, the retries that must recover the same reply, and the writes that
// supersede or switch off a waiting call.

const viewer = parseViewer({ id: "u-mcp-flow", role: "admin" });
const USER_ID = viewer.id;
const home = fs.mkdtempSync(path.join(process.env.ORBIT_DATA_DIR!, "mcp-flow-"));
const stubs: Record<string, string> = {
  "@/lib/session": `exports.sessionFrom = async () => ({ user: { id: ${JSON.stringify(USER_ID)}, role: "admin" } });
exports.unauthorized = () => Response.json({ error: "Unauthorized" }, { status: 401 });`,
  "next/server": `exports.after = (task) => { globalThis.__orbitMcpFlowAfter.push(Promise.resolve(typeof task === "function" ? task() : task)); };`,
};
const stubUrls = Object.fromEntries(Object.entries(stubs).map(([specifier, source], index) => {
  const file = path.join(home, `stub-${index}.cjs`);
  fs.writeFileSync(file, source);
  return [specifier, pathToFileURL(file).href];
}));
const afterTasks: Promise<unknown>[] = [];
(globalThis as { __orbitMcpFlowAfter?: Promise<unknown>[] }).__orbitMcpFlowAfter = afterTasks;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const url = stubUrls[specifier];
    return url ? { url, shortCircuit: true } : nextResolve(specifier, context);
  },
});
const savedEnv = { ORBIT_OLLAMA_URL: process.env.ORBIT_OLLAMA_URL };

type Routes = {
  chat: typeof import("./route");
  history: typeof import("../chats/[id]/route");
  decision: typeof import("../mcp/approvals/[id]/decision/route");
};
let routes: Routes;
let mock: MockMcp & { generic: GenericMockMcp };
let generic: GenericMockMcp;
let provider: { stop: () => Promise<void> };
let serverId: string;

type Message = { id: string; role: string; parts: Record<string, unknown>[] };
const prompt = (scenario: string): Message => ({ id: randomUUID(), role: "user", parts: [{ type: "text", text: `[qa:${scenario}]` }] });

before(async () => {
  process.env.ORBIT_OLLAMA_URL = "http://127.0.0.1:9";
  mock = await startMockMcp({ generic: true });
  generic = mock.generic;
  const child = spawn(process.execPath, ["scripts/qa/mock-provider.mjs"], {
    env: { PATH: process.env.PATH, NODE_ENV: "test", MOCK_REQUEST_LOG: path.join(home, "provider-requests.jsonl") },
    stdio: ["ignore", "pipe", "ignore"],
  });
  const exited = once(child, "exit");
  provider = { stop: async () => { child.kill("SIGTERM"); await exited; } };
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (part: string) => { output += part; });
  const providerUrl = await eventually(() => /mock provider on (http:\/\/127\.0\.0\.1:\d+\/v1)/.exec(output)?.[1], Boolean, { timeoutMs: 10_000, what: "mock provider URL" });

  const now = new Date();
  getDb().insert(schema.user).values({ id: USER_ID, name: "Flow", email: "flow@orbit.test", role: "admin", createdAt: now, updatedAt: now }).run();
  seedTestConnection(USER_ID, { baseUrl: providerUrl, apiKey: randomUUID(), model: "mock-genui", effort: "low" });
  savePreferences(USER_ID, { memory: "off" });
  const created = createServer(USER_ID, "private", { label: "Flow fixture", url: generic.urls.bearer, authKind: "bearer", bearerToken: generic.bearer });
  assert.ok(created.ok);
  serverId = created.server.id;
  const record = getServer(USER_ID, serverId)!;
  const listed = await discoverCatalog(record, "private");
  assert.ok(listed.ok);
  const approved = approveCatalog(USER_ID, serverId, record.revision, { candidateHash: listed.hash, revision: record.revision }, listed);
  assert.equal(approved.kind, "approved");

  routes = {
    chat: await import("./route"),
    history: await import("../chats/[id]/route"),
    decision: await import("../mcp/approvals/[id]/decision/route"),
  };
});

after(async () => {
  await Promise.allSettled(afterTasks);
  await Promise.all([provider?.stop(), mock?.close()]);
  getDb().$client.close();
  hooks.deregister();
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const json = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function send(body: Record<string, unknown>) {
  const response = await routes.chat.POST(new Request("http://127.0.0.1/api/chat", json({ trigger: "submit-message", ...body })));
  const raw = await response.text();
  await Promise.allSettled(afterTasks);
  return { status: response.status, reply: response.headers.get("x-resumable-stream-id"), raw };
}

async function history(chatId: string): Promise<Message[]> {
  const response = await routes.history.GET(new Request(`http://127.0.0.1/api/chats/${chatId}`), { params: Promise.resolve({ id: chatId }) });
  assert.equal(response.status, 200);
  const body = await response.json() as { messages: { message: Message }[] };
  return body.messages.map(({ message }) => message);
}

async function reply(chatId: string, replyId: string): Promise<Message> {
  const saved = (await history(chatId)).find((message) => message.id === replyId);
  assert.ok(saved, "the reply is saved under its streamed id");
  return saved;
}

const cards = (message: Message) => message.parts.filter((part) => part.type === "data-mcp-call") as unknown as McpCallPart[];
const toolParts = (message: Message) => message.parts.filter((part) => typeof part.type === "string" && part.type.startsWith("tool-mcp_"));

async function decide(approvalId: string, approved: boolean) {
  const response = await routes.decision.POST(new Request(`http://127.0.0.1/api/mcp/approvals/${approvalId}/decision`, json({ approved })), { params: Promise.resolve({ id: approvalId }) });
  return { status: response.status, body: await response.json() as { call: McpCallPart["data"]; error?: string } };
}

async function patchChat(chatId: string, body: Record<string, unknown>) {
  const response = await routes.history.PATCH(new Request(`http://127.0.0.1/api/chats/${chatId}`, { ...json(body), method: "PATCH" }), { params: Promise.resolve({ id: chatId }) });
  assert.equal(response.status, 200);
}

/** A new chat whose reply proposed one Ask call and stopped to wait for it. */
async function waitingCall(scenario = "mcp-delete") {
  const chatId = randomUUID();
  const user = prompt(scenario);
  const before = generic.calls.length;
  const first = await send({ id: chatId, messages: [user] });
  assert.equal(first.status, 200);
  assert.ok(first.reply);
  const saved = await reply(chatId, first.reply);
  const [card] = cards(saved);
  assert.ok(card?.data.approvalId, "the saved reply carries the call's card");
  assert.equal(generic.calls.length, before, "nothing is sent before Allow");
  return { chatId, user, replyId: first.reply, card: card.data, before };
}

test("an Ask call waits on a stored card, sends once after Allow, and retried requests recover the same reply", async () => {
  generic.resetNote();
  const run = await waitingCall();
  assert.equal(run.card.text, "Waiting for approval");
  assert.equal(run.card.toolName, "delete_note");
  assert.equal(run.card.origin, new URL(generic.urls.bearer).origin);
  assert.deepEqual(toolParts(await reply(run.chatId, run.replyId)).map((part) => part.state), ["approval-requested"]);

  const allowed = await decide(run.card.approvalId!, true);
  assert.equal(allowed.status, 200);
  assert.equal(allowed.body.call.text, "Allowed");
  assert.equal(cards(await reply(run.chatId, run.replyId))[0].data.text, "Allowed", "history reads the stored decision");

  const resumed = await send({ id: run.chatId, messages: [run.user, await reply(run.chatId, run.replyId)] });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.reply, run.replyId, "Continue keeps the reply id");
  assert.deepEqual(generic.calls.slice(run.before), [{ name: "delete_note", args: { id: "1" } }]);
  assert.equal(generic.note(), null);
  const done = await reply(run.chatId, run.replyId);
  assert.equal(cards(done)[0].data.text, "Succeeded");
  assert.deepEqual(toolParts(done).map((part) => part.state), ["output-available"]);
  assert.match(JSON.stringify(toolParts(done)[0].output), /"untrusted":true/);

  // The transport sends the same Continue again, then the original Send: both answer the saved reply.
  for (const body of [{ id: run.chatId, messages: [run.user, done] }, { id: run.chatId, messages: [run.user] }]) {
    const retried = await send(body);
    assert.equal(retried.status, 200);
    assert.equal(retried.reply, run.replyId);
    assert.ok(retried.raw.includes('"type":"finish"'));
  }
  assert.equal(generic.calls.length, run.before + 1, "a retry never starts another model turn or call");
});

test("two Continues of one reply at the same time share one run and one dispatch", async () => {
  generic.resetNote();
  const run = await waitingCall();
  assert.equal((await decide(run.card.approvalId!, true)).status, 200);
  const saved = await reply(run.chatId, run.replyId);
  const answers = await Promise.all([0, 1].map(() => send({ id: run.chatId, messages: [run.user, saved] })));
  assert.deepEqual(answers.map(({ status, reply: id }) => [status, id]), [[200, run.replyId], [200, run.replyId]]);
  assert.equal(generic.calls.length, run.before + 1);
});

test("a Continue while the call still waits is refused and sends nothing", async () => {
  const run = await waitingCall();
  const early = await send({ id: run.chatId, messages: [run.user, await reply(run.chatId, run.replyId)] });
  assert.equal(early.status, 409);
  assert.match(early.raw, /Approval still waiting/);
  assert.equal(generic.calls.length, run.before);
});

test("a new message, an edit and a regenerate each supersede the waiting call", async () => {
  const superseders: [string, (run: Awaited<ReturnType<typeof waitingCall>>) => Promise<{ status: number }>][] = [
    ["new message", async (run) => send({ id: run.chatId, messages: [run.user, await reply(run.chatId, run.replyId), prompt("plain")] })],
    ["edit", (run) => send({ id: run.chatId, messages: [prompt("plain")], editMessageId: run.user.id })],
    ["regenerate", (run) => send({ id: run.chatId, messages: [run.user], trigger: "regenerate-message" })],
  ];
  for (const [name, supersede] of superseders) {
    const run = await waitingCall();
    assert.equal((await supersede(run)).status, 200, name);
    const answer = await decide(run.card.approvalId!, true);
    assert.equal(answer.status, 409, name);
    assert.equal(answer.body.call.text, "Skipped", name);
    assert.equal(cards(await reply(run.chatId, run.replyId))[0].data.text, "Skipped", name);
    assert.equal(generic.calls.length, run.before, name);
  }
});

test("switching the server off in one chat expires its waiting call there", async () => {
  const run = await waitingCall();
  await patchChat(run.chatId, { toolsOff: [`mcp:${serverId}`] });
  assert.equal(cards(await reply(run.chatId, run.replyId))[0].data.text, "Turned off in this chat");
  assert.equal((await decide(run.card.approvalId!, true)).status, 409);
  await patchChat(run.chatId, { toolsOn: [`mcp:${serverId}`] });
  assert.equal(cards(await reply(run.chatId, run.replyId))[0].data.text, "Turned off in this chat", "switching back never revives the card");
});

test("a dropped response after the server got the call is outcome unknown, and a claim from a stopped process reads unknown", async () => {
  generic.resetNote();
  const run = await waitingCall();
  assert.equal((await decide(run.card.approvalId!, true)).status, 200);
  generic.setDelivery("drop");
  try {
    await send({ id: run.chatId, messages: [run.user, await reply(run.chatId, run.replyId)] });
  } finally {
    generic.setDelivery("normal");
  }
  assert.equal(generic.calls.length, run.before + 1);
  const done = await reply(run.chatId, run.replyId);
  assert.equal(cards(done)[0].data.text, "Outcome unknown — check the remote service before trying again");
  assert.match(JSON.stringify(toolParts(done)), /Outcome unknown/);

  const other = await waitingCall();
  getDb().update(schema.mcpCalls).set({ status: "dispatching", claimedBy: "stopped-process", decidedAt: new Date() })
    .where(eq(schema.mcpCalls.id, other.card.callId)).run();
  assert.equal(cards(await reply(other.chatId, other.replyId))[0].data.state.status, "unknown");
  assert.equal(getDb().select({ status: schema.mcpCalls.status }).from(schema.mcpCalls).where(eq(schema.mcpCalls.id, other.card.callId)).get()?.status, "unknown");
});

test("a bearer token echoed in an Always result reaches neither the stream nor the saved reply", async () => {
  assert.equal(setToolMode(USER_ID, serverId, "echo", "always").kind, "saved");
  generic.setDelivery("sensitive-output");
  try {
    const chatId = randomUUID();
    const before = generic.calls.length;
    const turn = await send({ id: chatId, messages: [prompt("mcp")] });
    assert.equal(turn.status, 200);
    assert.equal(generic.calls.length, before + 1);
    assert.equal(turn.raw.includes(generic.bearer), false);
    const saved = JSON.stringify(await reply(chatId, turn.reply!));
    assert.match(saved, /Fixture output \[redacted\]/);
    assert.equal(saved.includes(generic.bearer), false);
    assert.match(saved, /"mode":"always"/);
  } finally {
    generic.setDelivery("normal");
    setToolMode(USER_ID, serverId, "echo", "ask");
  }
});
