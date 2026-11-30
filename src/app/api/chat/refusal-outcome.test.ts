import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test, { after, before } from "node:test";
import { eq } from "drizzle-orm";
import { getDb, type OrbitDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { storedMessageIds } from "@/lib/messages";
import { seedTestConnection } from "@/lib/connection-fixture";
import { parseViewer } from "@/lib/policy";
import { releaseReplyRun, reserveReplyRun } from "@/lib/reply-runs";

const viewer = parseViewer({ id: "u-refusal-outcome", role: "admin" });
const USER_ID = viewer.id;
const SEEDED_ENV = ["ORBIT_BASE_URL", "ORBIT_API_KEY", "ORBIT_MODEL", "ORBIT_SEARXNG_URL", "ORBIT_TAVILY_API_KEY", "ORBIT_GITHUB_TOKEN"];

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-refusal-outcome-"));
const afterTasks: Promise<unknown>[] = [];
(globalThis as Record<string, unknown>).__orbitRefusalAfter = afterTasks;

// The model call throws, so a send that gets past beginTurn fails after its prompt is saved.
const stubs: Record<string, string> = {
  "@/lib/session": `exports.sessionFrom = async () => ({ user: { id: ${JSON.stringify(USER_ID)}, role: "admin" } });
exports.unauthorized = () => Response.json({ error: "Unauthorized" }, { status: 401 });`,
  "next/server": `exports.after = (task) => { globalThis.__orbitRefusalAfter.push(Promise.resolve(typeof task === "function" ? task() : task)); };`,
  "@/lib/provider": `exports.languageModelFor = () => { throw new Error("no model in this test"); };
exports.knownAdaptiveThinking = () => null;`,
};
const stubUrls = Object.fromEntries(Object.entries(stubs).map(([specifier, source], index) => {
  const file = path.join(sandbox, `stub-${index}.cjs`);
  fs.writeFileSync(file, source);
  return [specifier, pathToFileURL(file).href];
}));
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const url = stubUrls[specifier];
    if (url) return { url, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

let route: typeof import("./route");
let db: OrbitDb | undefined;
let connectionId = "";
const originalCwd = process.cwd();
const originalEnv = Object.fromEntries(["ORBIT_OLLAMA_URL", "ORBIT_SANDBOX", ...SEEDED_ENV].map((name) => [name, process.env[name]]));
const originalConsoleError = console.error;

before(async () => {
  for (const name of SEEDED_ENV) delete process.env[name];
  process.env.ORBIT_OLLAMA_URL = "http://127.0.0.1:9";
  process.env.ORBIT_SANDBOX = "off";
  fs.cpSync(path.join(originalCwd, "drizzle"), path.join(sandbox, "drizzle"), { recursive: true });
  process.chdir(sandbox);
  console.error = () => {};
  db = getDb();
  const now = new Date();
  db.insert(schema.user).values({ id: USER_ID, name: "Refusal", email: "refusal@orbit.local", emailVerified: false, createdAt: now, updatedAt: now }).run();
  connectionId = seedTestConnection(USER_ID, { apiKey: ["made-up", "provider", "key", "0001"].join("-"), model: "mock" });
  route = await import("./route");
});

after(async () => {
  await Promise.allSettled(afterTasks);
  db?.$client.close();
  console.error = originalConsoleError;
  process.chdir(originalCwd);
  for (const [name, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  hooks.deregister();
  fs.rmSync(sandbox, { recursive: true, force: true });
});

type Sent = { id: string; role: "user" | "assistant"; parts: { type: string; text?: string }[] };
const user = (id: string, text: string): Sent => ({ id, role: "user", parts: [{ type: "text", text }] });

async function post(chatId: string, messages: Sent[]) {
  const response = await route.POST(new Request("http://orbit.test/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: chatId, trigger: "submit-message", messages }),
  }));
  return { status: response.status, body: await response.json() as unknown };
}

test("a message over the limit is refused with 413 and says it saved nothing", async () => {
  const sent = await post("c-too-long", [user("p-too-long", "a".repeat(50_001))]);
  assert.deepEqual(sent, { status: 413, body: { error: "Message is too long.", saved: false } });
  assert.equal(storedMessageIds("c-too-long").size, 0);
});

test("a key the server cannot read is refused with 400 and says it saved nothing", async () => {
  const row = getDb().select({ stored: schema.providerConnections.apiKeyCiphertext }).from(schema.providerConnections)
    .where(eq(schema.providerConnections.id, connectionId)).get()!;
  const parts = row.stored.split(".");
  parts[2] = `${parts[2][0] === "A" ? "B" : "A"}${parts[2].slice(1)}`;
  const broken = () => getDb().update(schema.providerConnections).set({ apiKeyCiphertext: parts.join(".") })
    .where(eq(schema.providerConnections.id, connectionId)).run();
  const restore = () => getDb().update(schema.providerConnections).set({ apiKeyCiphertext: row.stored })
    .where(eq(schema.providerConnections.id, connectionId)).run();
  broken();
  try {
    const sent = await post("c-key", [user("p-key", "hello")]);
    assert.deepEqual(sent, { status: 400, body: { error: "Re-enter the API key for this connection in Settings.", saved: false } });
  } finally {
    restore();
  }
  assert.equal(storedMessageIds("c-key").size, 0);
});

test("a send while another reply runs is refused with 409 and says it saved nothing", async () => {
  const reserved = await reserveReplyRun("c-busy", USER_ID);
  assert.ok(reserved.ok);
  try {
    const sent = await post("c-busy", [user("p-busy", "hello")]);
    assert.deepEqual(sent, { status: 409, body: { error: "A reply is still running.", saved: false } });
  } finally {
    releaseReplyRun(reserved.run);
  }
  assert.equal(storedMessageIds("c-busy").size, 0);
});

test("a path with a prompt the chat never saved is refused with 409 and says it saved nothing", async () => {
  const sent = await post("c-stale", [user("p-refused-earlier", "too long once"), user("p-stale", "next")]);
  assert.deepEqual(sent, { status: 409, body: { error: "The chat changed. Reload and try again.", saved: false } });
  assert.equal(storedMessageIds("c-stale").size, 0);
});

test("a failure after the prompt was saved says it holds the prompt", async () => {
  const sent = await post("c-after-commit", [user("p-after-commit", "hello")]);
  assert.deepEqual(sent, { status: 502, body: { error: "The model request failed", saved: true } });
  assert.deepEqual([...storedMessageIds("c-after-commit")], ["p-after-commit"]);
});

test("a replay of a prompt the first submission saved is refused with 409 and says the chat holds it", async () => {
  const first = await post("c-replay", [user("p-replay", "hello")]);
  assert.equal(first.status, 502);
  const reserved = await reserveReplyRun("c-replay", USER_ID);
  assert.ok(reserved.ok);
  try {
    const replay = await post("c-replay", [user("p-replay", "hello")]);
    assert.deepEqual(replay, { status: 409, body: { error: "A reply is still running.", saved: true } });
  } finally {
    releaseReplyRun(reserved.run);
  }
  assert.deepEqual([...storedMessageIds("c-replay")], ["p-replay"]);
});

test("a prompt write that rolls back answers 502 and says the chat does not hold the prompt", async () => {
  const client = getDb().$client;
  client.exec("create temp trigger refuse_prompt before insert on messages begin select raise(abort, 'write refused'); end");
  try {
    const sent = await post("c-rolled-back", [user("p-rolled-back", "hello")]);
    assert.deepEqual(sent, { status: 502, body: { error: "The model request failed", saved: false } });
  } finally {
    client.exec("drop trigger refuse_prompt");
  }
  assert.equal(storedMessageIds("c-rolled-back").size, 0);
});

test("another user's chat answers 404 without saying whether it holds the prompt id", async () => {
  const db = getDb();
  const now = new Date();
  db.insert(schema.user).values({ id: "u-other", name: "Other", email: "other-refusal@orbit.local", emailVerified: false, createdAt: now, updatedAt: now }).run();
  db.insert(schema.chats).values({ id: "c-theirs", userId: "u-other", title: "Theirs", createdAt: now, updatedAt: now }).run();
  db.insert(schema.messages).values({ id: "p-theirs", chatId: "c-theirs", parentId: null, role: "user", content: "theirs", parts: JSON.stringify([{ type: "text", text: "theirs" }]), position: 0, createdAt: now }).run();
  const sent = await post("c-theirs", [user("p-theirs", "theirs")]);
  assert.deepEqual(sent, { status: 404, body: { error: "Not found", saved: false } });
});
