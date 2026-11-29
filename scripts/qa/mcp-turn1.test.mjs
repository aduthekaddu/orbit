// Opt in from the repository root after npm run build:
// node --import ./scripts/test-data-dir.mjs --test scripts/qa/mcp-turn1.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { before, after, test } from "node:test";
import { createMCPClient } from "@ai-sdk/mcp";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { convertToModelMessages, jsonSchema, readUIMessageStream, stepCountIs, streamText, tool, toUIMessageStream } from "ai";
import { chromium } from "playwright";
import { eventually } from "../../src/lib/eventually.mjs";
import { startMockMcp } from "./mock-mcp.mjs";
import { echoDescription, echoSchema } from "./mock-mcp-generic.mjs";

const servers = "/api/mcp/servers";
const serverPath = (id, action = "") => `${servers}/${id}${action ? `/${action}` : ""}`;
const decisionPath = (id) => `/api/mcp/approvals/${id}/decision`;
const chatPath = (id) => `/api/chats/${id}`;
const text = (value) => ({ type: "text", text: value });
const prompt = (scenario) => ({ id: randomUUID(), role: "user", parts: [text(`[qa:${scenario}]`)] });
const bearerInput = () => ({ label: "Fixture server", url: generic.urls.bearer, authKind: "bearer", bearerToken: generic.bearer });
const noCalls = (from) => assert.equal(generic.calls.length, from, "the fixture should receive no tools/call");
const tick = { timeoutMs: 10_000, intervalMs: 25 };

let app;
let provider;
let providerUrl;
let mock;
let generic;
let owner;
let member;
let origin;

async function freePort() {
  const socket = net.createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
  return port;
}

function child(file, args, env = {}) {
  const processChild = spawn(process.execPath, [file, ...args], {
    env: { PATH: process.env.PATH, NODE_ENV: "production", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(processChild, "exit");
  let output = "";
  processChild.stdout.setEncoding("utf8").on("data", (part) => { output = (output + part).slice(-4000); });
  // The fixtures can log diagnostics. Read and discard stderr to keep any raw test traffic out of TAP.
  processChild.stderr.resume();
  return {
    read: () => output,
    running: () => processChild.exitCode === null && processChild.signalCode === null,
    async stop() {
      processChild.kill("SIGTERM");
      await exited;
    },
  };
}

async function startApp() {
  app = child("node_modules/next/dist/bin/next", ["start", "-H", "127.0.0.1", "-p", new URL(origin).port], {
    BETTER_AUTH_URL: origin,
    ORBIT_DATA_DIR: process.env.ORBIT_DATA_DIR,
    ORBIT_GITHUB_MCP_FIXTURE: "1",
    ORBIT_SANDBOX: "off",
    NEXT_TELEMETRY_DISABLED: "1",
  });
  await eventually(async () => {
    assert.ok(app.running(), "Orbit exited before /api/setup became available. Run npm run build.");
    const response = await request(null, "/api/setup").catch(() => null);
    return response?.status;
  }, (status) => status === 200, { ...tick, what: "Orbit /api/setup" });
}

async function request(account, pathname, method = "GET", input, extraHeaders = {}) {
  const headers = new Headers({ origin, ...extraHeaders });
  if (account) headers.set("cookie", account.cookie);
  if (input !== undefined) headers.set("content-type", "application/json");
  const result = await fetch(origin + pathname, {
    method, headers, redirect: "manual", body: input === undefined ? undefined : JSON.stringify(input),
    signal: AbortSignal.timeout(20_000),
  });
  const raw = await result.text();
  return { status: result.status, headers: result.headers, raw, json: () => JSON.parse(raw) };
}

function expect(response, status, description) {
  assert.equal(response.status, status, description);
  return response;
}

async function signup(name) {
  const answer = expect(await request(null, "/api/auth/sign-up/email", "POST", {
    name, email: `${name}@orbit.test`, password: randomUUID(),
  }), 200, `create the ${name} fixture account`);
  const cookie = answer.headers.getSetCookie().map((header) => header.split(";", 1)[0]).join("; ");
  assert.ok(cookie, "the real auth route issued a session");
  return { cookie };
}

before(async () => {
  assert.ok(process.env.ORBIT_DATA_DIR, "Use the scripts/test-data-dir.mjs preload.");
  mock = await startMockMcp({ generic: true });
  generic = mock.generic;
  provider = child("scripts/qa/mock-provider.mjs", []);
  providerUrl = await eventually(() => provider.read().match(/mock provider on (http:\/\/127\.0\.0\.1:\d+\/v1)/)?.[1],
    Boolean, { ...tick, what: "mock provider URL" });
  origin = `http://127.0.0.1:${await freePort()}`;
  await startApp();
  owner = await signup("owner");
  await setMode("community", { signupMode: "open" });
  member = await signup("member");
  await setMode("team");
  const connection = expect(await request(owner, "/api/connections", "POST", {
    kind: "openai-compatible", label: "Fixture provider", baseUrl: providerUrl, apiKey: randomUUID(),
  }), 201, "register loopback provider").json();
  expect(await request(owner, "/api/preferences/model", "PUT", {
    connectionId: connection.id, model: "mock-genui", effort: "low",
  }), 200, "select fixture model");
}, { timeout: 25_000 });

after(async () => {
  await Promise.all([app?.stop(), provider?.stop(), mock?.close()]);
});

async function setMode(hostingMode, extras = {}) {
  expect(await request(owner, "/api/admin/settings", "PUT", { hostingMode, ...extras }), 200, `select ${hostingMode} hosting`);
}

async function addServer(input = bearerInput()) {
  const response = expect(await request(owner, servers, "POST", input), 201, "owner adds a user-managed MCP server");
  assert.equal(response.raw.includes(generic.bearer), false, "registration returns no fixture credential");
  const { id } = response.json();
  assert.ok(id, "the owner can address the new MCP server");
  return id;
}

async function discover(id) {
  const before = generic.calls.length;
  const response = expect(await request(owner, serverPath(id, "test"), "POST"), 200, "list both fixture pages");
  noCalls(before);
  const { candidateHash, revision, tools } = response.json();
  assert.ok(candidateHash && Number.isInteger(revision) && Array.isArray(tools), "test returns a reviewable catalog and revision");
  return { candidateHash, revision, tools };
}

async function approve(id, { candidateHash, revision }) {
  expect(await request(owner, serverPath(id, "approve"), "POST", { candidateHash, revision }), 200, "publish the reviewed tool list");
}

async function reviewed(input) {
  const id = await addServer(input);
  await approve(id, await discover(id));
  return id;
}

async function permission(id, toolName, mode) {
  const { servers: rows } = expect(await request(owner, servers), 200, "read the reviewed catalog").json();
  const { approvedHash, revision } = rows.find((row) => row.id === id);
  expect(await request(owner, serverPath(id, "permissions"), "PUT", { toolName, mode, approvedHash, revision }), 200, `${toolName} is ${mode}`);
}

async function remove(id) {
  expect(await request(owner, serverPath(id), "DELETE"), 204, "disconnect the fixture server");
}

async function newChat() {
  return expect(await request(owner, "/api/chats", "POST"), 201, "new fixture chat").json().id;
}

async function turn(id, messages, options = {}) {
  const answer = expect(await request(owner, "/api/chat", "POST", { id, messages, trigger: "submit-message", ...options }),
    200, "ordinary chat entry point");
  const reply = answer.headers.get("x-resumable-stream-id");
  assert.ok(reply, "chat exposes the saved reply id");
  assert.ok(answer.raw.includes('"type":"finish"'), "chat emits a finished stream");
  return { ...answer, reply };
}

async function stored(id, reply) {
  const { messages } = expect(await request(owner, chatPath(id)), 200, "reload chat history").json();
  const saved = messages.find(({ message }) => message.id === reply)?.message;
  assert.ok(saved, "the same assistant reply is stored");
  return saved;
}

function approvals(message) {
  return message.parts.filter((part) => part.state === "approval-requested");
}

async function pending(chat = null, scenario = "mcp-delete", count = 1) {
  const id = chat ?? await newChat();
  const message = prompt(scenario);
  const original = { id, messages: [message], trigger: "submit-message" };
  const before = generic.calls.length;
  const { reply } = await turn(id, [message]);
  const saved = await stored(id, reply);
  const cards = approvals(saved);
  assert.equal(cards.length, count, "reload recovers every pending approval");
  assert.equal(new Set(cards.map((part) => part.approval.id)).size, count, "approvals have separate ids");
  noCalls(before);
  return { id, message, original, reply, cards, before };
}

function decide(card, approved, account = owner) {
  return request(account, decisionPath(card.approval.id), "POST", { approved });
}

async function resume(run) {
  const saved = await stored(run.id, run.reply);
  const { reply, raw } = await turn(run.id, [run.message, saved]);
  assert.equal(reply, run.reply, "Continue keeps the original reply id");
  return raw;
}

async function registry(id = null) {
  const chat = id ?? await newChat();
  const { reply } = await turn(chat, [prompt("mcp-registry")]);
  const saved = await stored(chat, reply);
  return JSON.parse(saved.parts.filter((part) => part.type === "text").map((part) => part.text).join(""));
}

test("baseline control: the built-in GitHub connector still calls the read-only fixture", async () => {
  expect(await request(owner, "/api/settings", "PUT", { githubToken: mock.token, githubMcpUrl: mock.url }), 200, "save the mock GitHub connector");
  try {
    const { raw } = await turn(await newChat(), [prompt("github")]);
    assert.match(raw, /github_list_issues/);
    assert.match(raw, /Migration lock/);
    assert.equal(mock.callCount(), 1);
    const call = mock.requests.find((entry) => entry.method === "tools/call");
    assert.equal(call.authorized, true);
    assert.equal(call.readonly, "true");
    assert.match(call.toolsets, /issues/);
  } finally {
    expect(await request(owner, "/api/settings", "PUT", { githubToken: null }), 200, "remove the mock GitHub connector");
  }
});

test("fixture control: two-page discovery, correct bearer and an in-memory echo work through the MCP SDK", async () => {
  const before = generic.calls.length;
  const client = await createMCPClient({ transport: { type: "http", url: generic.urls.bearer, headers: { authorization: `Bearer ${generic.bearer}` } } });
  try {
    const first = await client.listTools();
    const second = await client.listTools({ params: { cursor: first.nextCursor } });
    assert.deepEqual([...first.tools, ...second.tools].map((entry) => entry.name), ["echo", "delete_note", "inject"]);
    assert.deepEqual(first.tools[0].inputSchema, echoSchema);
    noCalls(before);
    const result = await client.callTool({ name: "echo", arguments: { text: "hello fixture" } });
    assert.deepEqual(result.structuredContent, { text: "hello fixture" });
    assert.deepEqual(generic.calls.slice(before), [{ name: "echo", args: { text: "hello fixture" } }]);
    assert.ok(generic.requests.every((entry) => entry.credentialMatched && entry.privateHeadersAbsent));
  } finally {
    await client.close();
  }
});

test("SDK control: a signed approval survives serialization and continues the same assistant reply", async () => {
  const client = await createMCPClient({ transport: { type: "http", url: generic.urls.none } });
  const before = generic.calls.length;
  try {
    const user = prompt("mcp");
    const reply = randomUUID();
    const tools = {
      mcp_fixture_echo: tool({
        description: echoDescription,
        inputSchema: jsonSchema(echoSchema),
        needsApproval: true,
        execute: (input) => client.callTool({ name: "echo", arguments: input }),
      }),
    };
    const model = createOpenAICompatible({ name: "fixture", baseURL: providerUrl }).chatModel("mock-genui");
    const settings = { model, tools, experimental_toolApprovalSecret: randomUUID(), stopWhen: stepCountIs(2) };
    async function stream(originalMessages) {
      const result = streamText({ ...settings, messages: await convertToModelMessages(originalMessages) });
      let assistant;
      const ui = toUIMessageStream({ stream: result.stream, tools, originalMessages, generateMessageId: () => reply });
      for await (const message of readUIMessageStream({ stream: ui, message: originalMessages.find(({ role }) => role === "assistant"), terminateOnError: true })) {
        assistant = message;
      }
      assert.equal(assistant?.id, reply);
      return assistant;
    }
    const pending = await stream([user]);
    const staged = path.join(process.env.ORBIT_DATA_DIR, "sdk-approval.json");
    await writeFile(staged, JSON.stringify(pending));
    const saved = JSON.parse(await readFile(staged, "utf8"));
    const [approval] = approvals(saved);
    assert.ok(approval?.approval.signature, "the SDK signed the saved part");
    noCalls(before);
    approval.state = "approval-responded";
    approval.approval.approved = true;
    const continued = await stream([user, saved]);
    assert.ok(continued.parts.some((part) => part.state === "output-available"));
    assert.deepEqual(generic.calls.slice(before), [{ name: "echo", args: { text: "hello fixture" } }]);
  } finally {
    await client.close();
  }
});

test("discovery and registry: two pages, reviewed schemas, default Ask, Off and chat-local disable", async () => {
  const before = generic.calls.length;
  const id = await addServer();
  try {
    const candidate = await discover(id);
    assert.deepEqual(candidate.tools.map((tool) => tool.name).sort(), ["delete_note", "echo", "inject"]);
    assert.deepEqual(await registry(), [], "discovery alone does not publish definitions");
    await approve(id, candidate);
    const connections = generic.requests.length;
    const definitions = await registry();
    assert.deepEqual(definitions.find((tool) => tool.description.includes(echoDescription))?.parameters, echoSchema);
    assert.equal(generic.requests.length, connections, "building a provider registry reads the pin without a connection");
    noCalls(before);
    const run = await pending(null, "mcp");
    assert.deepEqual(run.cards[0].input, { text: "hello fixture" });
    const disabled = await newChat();
    expect(await request(owner, chatPath(disabled), "PATCH", { toolsOff: [`mcp:${id}`] }), 200, "disable for one chat");
    assert.deepEqual(await registry(disabled), []);
    assert.equal((await registry()).length, 3);
    await permission(id, "echo", "off");
    assert.equal((await registry()).some((tool) => tool.description.includes(echoDescription)), false);
    noCalls(before);
  } finally {
    await remove(id);
  }
});

test("catalog boundaries: distinct aliases for similar names and whole-list rejection above 100 tools", async () => {
  const previous = generic.calls.length;
  generic.setCatalog("collisions");
  let id;
  try {
    id = await reviewed({ label: "Alias fixture", url: generic.urls.none, authKind: "none" });
    const names = (await registry()).map(({ name }) => name);
    assert.equal(names.length, 5);
    assert.equal(new Set(names).size, names.length);
    assert.ok(names.every((name) => name.startsWith("mcp_") && name.length <= 64));
    await remove(id);
    id = undefined;
    generic.setCatalog("oversized");
    id = await addServer({ label: "Limit fixture", url: generic.urls.none, authKind: "none" });
    const rejected = await request(owner, serverPath(id, "test"), "POST");
    assert.ok(!String(rejected.status).startsWith("2"), "an oversized list is rejected as a whole");
    assert.deepEqual(await registry(), []);
    noCalls(previous);
  } finally {
    generic.setCatalog("original");
    if (id) await remove(id);
  }
});

test("drift hides the pin before dispatch and a changed Always tool returns to Ask after review", async () => {
  const id = await addServer();
  const before = generic.calls.length;
  try {
    const original = await discover(id);
    await approve(id, original);
    await permission(id, "echo", "always");
    generic.setCatalog("changed");
    await turn(await newChat(), [prompt("mcp")]);
    noCalls(before);
    assert.deepEqual(await registry(), []);
    generic.setCatalog("original");
    assert.deepEqual(await registry(), [], "Changed stays latched after a revert");
    generic.setCatalog("changed");
    const stale = expect(await request(owner, serverPath(id, "approve"), "POST", {
      candidateHash: original.candidateHash, revision: original.revision,
    }), 409, "reviewing the stale pin returns the updated candidate").json();
    assert.notEqual(stale.candidateHash, original.candidateHash);
    await approve(id, stale);
    await pending(null, "mcp");
    noCalls(before);
  } finally {
    generic.setCatalog("original");
    await remove(id);
  }
});

test("decisions: reload, deny one of two calls, allow one, then continue the same reply", async () => {
  const id = await reviewed();
  generic.resetNote();
  try {
    const run = await pending(null, "mcp-pair", 2);
    const [echo, removeNote] = [run.cards.find((card) => card.input.text), run.cards.find((card) => card.input.id)];
    assert.ok(echo && removeNote);
    expect(await decide(removeNote, false), 200, "deny the deletion");
    expect(await decide(removeNote, false), 200, "a repeated denial reads the existing decision");
    noCalls(run.before);
    expect(await decide(echo, true), 200, "allow the echo");
    noCalls(run.before);
    await resume(run);
    assert.deepEqual(generic.calls.slice(run.before), [{ name: "echo", args: { text: "hello fixture" } }]);
    assert.ok(generic.note());
    assert.match(JSON.stringify(await stored(run.id, run.reply)), /denied/i);
  } finally {
    await remove(id);
  }
});

test("decision binding: unknown ID, inconsistent input, and superseded work never consent", async () => {
  const id = await reviewed();
  try {
    const run = await pending();
    expect(await request(owner, decisionPath(randomUUID()), "POST", { approved: true }), 404, "unknown approval id");
    const inconsistent = await request(owner, decisionPath(run.cards[0].approval.id), "POST", { approved: true, input: { id: "2" } });
    assert.ok(inconsistent.status >= 400 && inconsistent.status < 500, "the decision route refuses inconsistent input");
    await turn(run.id, [run.message, await stored(run.id, run.reply), prompt("plain")]);
    const stale = await decide(run.cards[0], true);
    assert.ok(stale.status === 409 || /skipped/i.test(stale.raw), "the superseded branch's outcome is terminal");
    noCalls(run.before);

    const edited = await pending();
    await turn(edited.id, [prompt("plain")], { editMessageId: edited.message.id });
    const staleBranch = await decide(edited.cards[0], true);
    assert.ok(staleBranch.status === 409 || /skipped/i.test(staleBranch.raw), "editing onto another branch expires the old card");
    noCalls(edited.before);
  } finally {
    await remove(id);
  }
});

test("duplicate dispatch: competing decisions, repeated Continue and original Send across restart", async () => {
  const id = await reviewed();
  generic.resetNote();
  try {
    const opposite = await pending();
    const outcomes = await Promise.all([decide(opposite.cards[0], false), decide(opposite.cards[0], true)]);
    assert.deepEqual(outcomes.map(({ status }) => status).sort(), [200, 409]);
    noCalls(opposite.before);

    const run = await pending();
    const accepted = await Promise.all([decide(run.cards[0], true), decide(run.cards[0], true)]);
    assert.deepEqual(accepted.map(({ status }) => status), [200, 200]);
    noCalls(run.before);
    await Promise.all([resume(run), resume(run)]);
    assert.deepEqual(generic.calls.slice(run.before), [{ name: "delete_note", args: { id: "1" } }]);
    assert.equal(generic.note(), null);
    await app.stop();
    await startApp();
    const replay = expect(await request(owner, "/api/chat", "POST", run.original), 200, "re-send the original transport submission");
    assert.equal(replay.headers.get("x-resumable-stream-id"), run.reply);
    assert.equal(generic.calls.length, run.before + 1);
    assert.ok(await stored(run.id, run.reply));
  } finally {
    await remove(id);
  }
});

async function atPreflight(start, change) {
  const gate = generic.holdList();
  const finished = start().then((value) => ({ value }), (error) => ({ error }));
  try {
    const state = await Promise.race([gate.arrived.then(() => "held"), finished.then(() => "finished")]);
    assert.equal(state, "held", "the fixture reached tools/list before any call");
    await change();
  } finally {
    gate.release();
    const outcome = await finished;
    if (outcome.error) throw outcome.error;
  }
}

test("revocation at the preflight boundary leaves stale work unsent", async (t) => {
  const changes = [
    ["Ask → Always → Ask", async (id) => {
      await permission(id, "delete_note", "always");
      await permission(id, "delete_note", "ask");
    }],
    ["Ask → Off → Ask", async (id) => {
      await permission(id, "delete_note", "off");
      await permission(id, "delete_note", "ask");
    }],
    ["chat switched off and back on", async (id, chat) => {
      expect(await request(owner, chatPath(chat), "PATCH", { toolsOff: [`mcp:${id}`] }), 200, "switch MCP off");
      expect(await request(owner, chatPath(chat), "PATCH", { toolsOn: [`mcp:${id}`] }), 200, "switch MCP on");
    }],
    ["credentials replaced", async (id) => {
      expect(await request(owner, serverPath(id), "PATCH", {
        url: generic.urls.other, authKind: "bearer", bearerToken: generic.otherBearer,
      }), 200, "replace the fixture identity");
    }],
    ["catalog changed", async () => generic.setCatalog("changed")],
    ["hosting policy changed", async () => setMode("community")],
  ];
  for (const [name, change] of changes) {
    await t.test(name, async () => {
      const id = await reviewed();
      try {
        const run = await pending();
        expect(await decide(run.cards[0], true), 200, "allow before starting preflight");
        await atPreflight(() => resume(run), () => change(id, run.id));
        noCalls(run.before);
      } finally {
        generic.setCatalog("original");
        await setMode("team");
        await remove(id);
      }
    });
  }
  await t.test("Always → Ask", async () => {
    const id = await reviewed();
    try {
      await permission(id, "delete_note", "always");
      const chat = await newChat();
      const before = generic.calls.length;
      await atPreflight(() => turn(chat, [prompt("mcp-delete")]), () => permission(id, "delete_note", "ask"));
      noCalls(before);
    } finally {
      await remove(id);
    }
  });
  await t.test("server disconnected", async () => {
    const id = await reviewed();
    let removed = false;
    try {
      const run = await pending();
      expect(await decide(run.cards[0], true), 200, "allow before starting preflight");
      await atPreflight(() => resume(run), async () => {
        await remove(id);
        removed = true;
      });
      noCalls(run.before);
      assert.match(JSON.stringify(await stored(run.id, run.reply)), /disconnected/i);
    } finally {
      if (!removed) await remove(id);
    }
  });
});

test("delivery distinguishes no send from one received deletion with an uncertain outcome", async (t) => {
  for (const [failure, count, status] of [
    ["fail-list", 0, /failed before sending/i],
    ["drop", 1, /outcome unknown/i],
    ["unauthorized-after-call", 1, /outcome unknown/i],
  ]) {
    await t.test(failure, async () => {
      const id = await reviewed();
      generic.resetNote();
      try {
        const run = await pending();
        expect(await decide(run.cards[0], true), 200, "allow one fixture deletion");
        generic.setDelivery(failure);
        await resume(run);
        await resume(run);
        expect(await request(owner, "/api/chat", "POST", run.original), 200, "replay the original Send");
        assert.equal(generic.calls.length, run.before + count);
        assert.equal(generic.note() === null, count === 1);
        assert.match(JSON.stringify(await stored(run.id, run.reply)), status);
      } finally {
        generic.setDelivery("normal");
        await remove(id);
      }
    });
  }
});

test("isolation: all routes require a session; a second account cannot see or use owner records", async () => {
  const unknown = randomUUID();
  const routes = [
    [servers, "GET"], [servers, "POST", bearerInput()],
    [serverPath(unknown), "PATCH", { label: "Fixture label" }], [serverPath(unknown), "DELETE"],
    [serverPath(unknown, "test"), "POST"], [serverPath(unknown, "approve"), "POST", { candidateHash: "0".repeat(64), revision: 1 }],
    [serverPath(unknown, "sign-in"), "POST"], [serverPath(unknown, "permissions"), "PUT", { toolName: "echo", mode: "off", approvedHash: "a".repeat(64), revision: 1 }],
    ["/api/mcp/oauth/callback", "GET"], [decisionPath(unknown), "POST", { approved: true }],
  ];
  for (const [path, method, input] of routes) {
    expect(await request(null, path, method, input), 401, `signed-out ${method} requires a session`);
  }
  expect(await request(owner, servers), 200, "signed-in owner can list their servers");
  const id = await reviewed();
  try {
    const before = generic.requests.length;
    const listing = expect(await request(member, servers), 200, "member can list their own servers");
    assert.equal(listing.raw.includes(id), false);
    assert.equal(listing.raw.includes(generic.bearer), false);
    for (const [path, method, input] of routes.filter(([path]) => path.startsWith(serverPath(unknown)))) {
      expect(await request(member, path.replace(unknown, id), method, input), 404, `foreign ${method} hides the owner server`);
    }
    assert.equal(generic.requests.length, before, "foreign server operations never reach the fixture");
    const run = await pending();
    expect(await decide(run.cards[0], true, member), 404, "foreign approval is hidden");
    expect(await request(member, "/api/chat", "POST", run.original), 404, "foreign chat cannot continue");
    noCalls(run.before);
  } finally {
    await remove(id);
  }
});

test("network and credentials: public policy blocks the loopback fixture, redirects stop, bearer stays scoped", async () => {
  const fixtureRequests = generic.requests.length;
  try {
    await setMode("community");
    const literal = await request(owner, servers, "POST", bearerInput());
    assert.ok(literal.status >= 400 && literal.status < 500 && literal.status !== 404, "community admin cannot add the literal fixture address");
    const localName = { ...bearerInput(), url: generic.urls.bearer.replace("127.0.0.1", "localhost") };
    const result = await request(owner, servers, "POST", localName);
    if (result.status === 201) {
      const hostnameId = result.json().id;
      try {
        const health = await request(owner, serverPath(hostnameId, "test"), "POST");
        assert.match(health.raw, /blocked.address/i);
      } finally {
        await remove(hostnameId);
      }
    } else {
      assert.ok(result.status >= 400 && result.status < 500 && result.status !== 404, "a hostname resolving to the fixture is also blocked");
    }
    await setMode("team");
    const asMember = await request(member, servers, "POST", bearerInput());
    assert.ok(asMember.status >= 400 && asMember.status < 500 && asMember.status !== 404, "team member cannot add the loopback fixture");
    assert.equal(generic.requests.length, fixtureRequests, "public-only requests did not contact the fixture");
    const redirect = await addServer({ ...bearerInput(), url: generic.urls.redirect });
    try {
      const failure = await request(owner, serverPath(redirect, "test"), "POST");
      assert.match(failure.raw, /redirect|blocked/i);
      assert.equal(generic.requests.slice(fixtureRequests).some((entry) => entry.endpoint === "/generic/other"), false);
    } finally {
      await remove(redirect);
    }
    const id = await addServer();
    try {
      const first = generic.requests.length;
      expect(await request(owner, serverPath(id, "test"), "POST", undefined, {
        authorization: `Bearer ${generic.otherBearer}`, "x-api-key": randomUUID(),
      }), 200, "the fixture accepts its intended credential");
      const seen = generic.requests.slice(first);
      assert.ok(seen.length > 0);
      assert.ok(seen.every((entry) => entry.credentialMatched && entry.privateHeadersAbsent));
    } finally {
      await remove(id);
    }
  } finally {
    await setMode("team");
  }
});

test("OAuth callbacks bind the session and state, exchange once, and keep fixture credentials private", async () => {
  const id = await addServer({ label: "OAuth fixture", url: generic.urls.oauth, authKind: "oauth" });
  try {
    const signed = expect(await request(owner, serverPath(id, "sign-in"), "POST"), 200, "begin fixture sign-in");
    const authorization = new URL(signed.json().authorizationUrl);
    assert.equal(authorization.origin, new URL(generic.urls.oauth).origin);
    const issuer = await fetch(authorization, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
    assert.equal(issuer.status, 302);
    const callback = new URL(issuer.headers.get("location"));
    assert.equal(callback.origin, origin);
    const path = callback.pathname + callback.search;
    const count = generic.tokenRequests();
    await request(member, path);
    assert.equal(generic.tokenRequests(), count, "the foreign session does not exchange the code");
    await request(owner, path);
    assert.equal(generic.tokenRequests(), count + 1, "the owner exchanges the code once");
    await request(owner, path);
    assert.equal(generic.tokenRequests(), count + 1, "the spent state cannot exchange a code");
    const candidate = await discover(id);
    assert.equal(candidate.tools.length, 3);
  } finally {
    await remove(id);
  }
});

test("fixture output is bounded; a model follow-up requires a new Ask", async () => {
  const id = await reviewed();
  try {
    await permission(id, "echo", "always");
    generic.setDelivery("large-output");
    const chat = await newChat();
    const { reply } = await turn(chat, [prompt("mcp")]);
    const saved = JSON.stringify(await stored(chat, reply));
    assert.match(saved, /Fixture output /);
    assert.equal(saved.includes("x".repeat(20_001)), false);
    generic.setDelivery("sensitive-output");
    const redactedChat = await newChat();
    const redactedTurn = await turn(redactedChat, [prompt("mcp")]);
    const redacted = JSON.stringify(await stored(redactedChat, redactedTurn.reply));
    assert.match(redacted, /Fixture output /);
    assert.equal(redactedTurn.raw.includes(generic.bearer), false, "the stream redacts the fixture credential");
    assert.equal(redacted.includes(generic.bearer), false, "reloaded history redacts the fixture credential");
    generic.setDelivery("normal");
    await permission(id, "inject", "always");
    const before = generic.calls.length;
    const followupChat = await newChat();
    const { reply: followup } = await turn(followupChat, [prompt("mcp-inject")]);
    const followupSaved = await stored(followupChat, followup);
    assert.match(JSON.stringify(followupSaved), /"untrusted":true/);
    const cards = approvals(followupSaved);
    assert.equal(cards.length, 1);
    assert.deepEqual(cards[0].input, { id: "1" });
    assert.deepEqual(generic.calls.slice(before).map((call) => call.name), ["inject"]);
  } finally {
    generic.setDelivery("normal");
    await remove(id);
  }
});

async function browserTest(run) {
  const browser = await chromium.launch({ executablePath: process.env.ORBIT_QA_CHROMIUM || undefined });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.context().addCookies(owner.cookie.split("; ").map((entry) => {
      const split = entry.indexOf("=");
      return { name: entry.slice(0, split), value: entry.slice(split + 1), url: origin };
    }));
    await run(page);
  } finally {
    await browser.close();
  }
}

test("Tools page presents the Add server control", async () => {
  await browserTest(async (page) => {
    const response = await page.goto(`${origin}/tools`);
    assert.equal(response.status(), 200, "the signed-in Tools page renders");
    assert.equal(new URL(page.url()).pathname, "/tools");
    assert.equal(await page.getByRole("button", { name: "Add server", exact: true }).count(), 1, "Tools exposes Add server");
  });
});

test("approval UI shows destination, arguments and terminal decision at narrow widths", async () => {
  const id = await reviewed();
  try {
    const run = await pending();
    await browserTest(async (page) => {
      await page.goto(`${origin}/c/${run.id}`);
      const deny = page.getByRole("button", { name: "Deny", exact: true });
      const allow = page.getByRole("button", { name: "Allow once", exact: true });
      await deny.waitFor({ timeout: 10_000 });
      for (const width of [360, 390]) {
        await page.setViewportSize({ width, height: width === 360 ? 740 : 844 });
        assert.ok(await page.getByText("Waiting for approval", { exact: true }).isVisible());
        assert.ok(await page.getByText(new URL(generic.urls.bearer).origin, { exact: false }).first().isVisible());
        assert.ok(await page.getByText(/"id"\s*:\s*"1"/).first().isVisible());
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await allow.focus();
        assert.ok(await allow.evaluate((button) => button === document.activeElement));
        await deny.focus();
        assert.ok(await deny.evaluate((button) => button === document.activeElement));
      }
      await deny.press("Enter");
      await page.getByText("Denied", { exact: true }).first().waitFor({ timeout: 10_000 });
      await page.reload();
      await page.getByText("Denied", { exact: true }).first().waitFor({ timeout: 10_000 });
      noCalls(run.before);
    });
  } finally {
    await remove(id);
  }
});

test("a page opened after revocation shows the stored outcome without live buttons", async () => {
  const id = await reviewed();
  try {
    const run = await pending();
    await permission(id, "delete_note", "always");
    await browserTest(async (page) => {
      await page.goto(`${origin}/c/${run.id}`);
      await page.getByText("Permission changed", { exact: true }).first().waitFor({ timeout: 10_000 });
      assert.equal(await page.getByText("Waiting for approval", { exact: true }).count(), 0, "the first render is not the stale waiting card");
      assert.equal(await page.getByRole("button", { name: "Allow once", exact: true }).count(), 0, "a revoked card has no Allow once");
    });
    noCalls(run.before);
  } finally {
    await remove(id);
  }
});
