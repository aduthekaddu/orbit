import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { McpCandidateView, McpCatalogDiff, McpServerView, McpToolDefinition } from "@/lib/mcp/types";
import { createMcpServers, type McpServersStore } from "./mcp-servers-store";
import { ALWAYS_SENTENCE, McpServers, McpServersView } from "./mcp-servers";
import { mcpSheetTools, needsReview } from "./mcp-view";

const AT = "2026-11-28T10:00:00.000Z";
const HASH = "a".repeat(64);
const FRESH = "b".repeat(64);

const echo: McpToolDefinition = {
  name: "echo", description: "Echo text back.", annotations: { readOnlyHint: true },
  inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
};
const removeNote: McpToolDefinition = {
  name: "remove_note", description: "Remove a note.", annotations: { destructiveHint: true },
  inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
};

const candidate = (tools: McpToolDefinition[], diff: McpCatalogDiff = { added: tools.map((tool) => tool.name), changed: [], removed: [] }, hash = HASH): McpCandidateView => ({
  candidateHash: hash, revision: 1, tools, diff,
});

const fresh: McpServerView = {
  id: "s1", label: "Fixture server", url: "http://127.0.0.1:43123/mcp", origin: "http://127.0.0.1:43123", authKind: "bearer",
  authSet: true, revision: 1, catalogState: "new", approvedHash: null, lastCheckedAt: null, lastOkAt: null, error: null, tools: [], candidate: null,
  createdAt: AT, updatedAt: AT,
};
const tested: McpServerView = { ...fresh, lastCheckedAt: AT, lastOkAt: AT, candidate: candidate([echo, removeNote]) };
const ready: McpServerView = {
  ...tested, catalogState: "ready", approvedHash: HASH, candidate: candidate([echo, removeNote], { added: [], changed: [], removed: [] }),
  tools: [{ ...echo, alias: "mcp_ab12cd34_echo", mode: "ask" }, { ...removeNote, alias: "mcp_ab12cd34_remove_note", mode: "ask" }],
};

const decode = (text: string) => text.replaceAll("&quot;", '"').replaceAll("&#x27;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
const textOf = (html: string) => decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const buttonTexts = (html: string) => [...html.matchAll(/<button\b[^>]*>(.*?)<\/button>/gs)].map((match) => textOf(match[1]));
const paint = (store: McpServersStore) => renderToStaticMarkup(<McpServersView store={store} />);

type Sent = { path: string; method: string; body: unknown };

const realFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

// Answers each request from `routes`, keyed "METHOD /path", and records what was sent.
function serve(routes: Record<string, () => Response>) {
  const sent: Sent[] = [];
  globalThis.fetch = async (input, init) => {
    const path = new URL(String(input), "http://orbit.test").pathname;
    const method = init?.method ?? "GET";
    sent.push({ path, method, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    const route = routes[`${method} ${path}`];
    return route ? route() : Response.json({ error: "Not found" }, { status: 404 });
  };
  return sent;
}

test("Tools has exactly one Add server button, and a saved server's row reads New with Test connection", () => {
  assert.deepEqual(buttonTexts(paint(createMcpServers([]))), ["Add server"]);
  const html = paint(createMcpServers([fresh]));
  assert.equal(buttonTexts(html).filter((text) => text === "Add server").length, 1);
  const row = /<li [^>]*data-mcp-server="s1"[^>]*>.*<\/li>/s.exec(html)?.[0] ?? "";
  assert.match(textOf(row), /^Fixture server New Test connection$/);
});

test("an OAuth server that is not signed in offers Sign in, and sign-in leaves for the issuer", async () => {
  const oauth: McpServerView = { ...fresh, authKind: "oauth", authSet: false };
  const visited: string[] = [];
  const store = createMcpServers([oauth], (url) => visited.push(url));
  assert.ok(buttonTexts(paint(store)).includes("Sign in"));
  serve({ "POST /api/mcp/servers/s1/sign-in": () => Response.json({ authorizationUrl: "https://issuer.test/authorize?state=x" }) });
  await store.signIn("s1");
  assert.deepEqual(visited, ["https://issuer.test/authorize?state=x"]);
  assert.equal(store.getSnapshot().rows[0].action, "signing-in", "the row stays busy while the page leaves");
});

test("Test connection lists the tools for review with origin, auth, hints, descriptions and full schemas", async () => {
  const store = createMcpServers([fresh]);
  const sent = serve({
    "POST /api/mcp/servers/s1/test": () => Response.json(tested.candidate),
    "GET /api/mcp/servers": () => Response.json({ servers: [tested] }),
  });
  await store.test("s1");
  assert.deepEqual(sent.map((request) => `${request.method} ${request.path}`), ["POST /api/mcp/servers/s1/test", "GET /api/mcp/servers"]);
  const row = store.getSnapshot().rows[0];
  assert.equal(row.open, true);
  assert.equal(row.result.kind, "passed");
  const html = paint(store);
  const text = textOf(html);
  for (const expected of ["2 tools", "Destination", "http://127.0.0.1:43123", "Bearer token", "echo", "Read-only", "remove_note", "Destructive", "Echo text back.", "Approve tool list"]) {
    assert.ok(text.includes(expected), expected);
  }
  assert.ok(decode(html).includes('"required"'), "the review shows the schema");
  assert.equal([...html.matchAll(/<details[^>]*>\s*<summary/g)].length, 2, "each schema can be opened on demand");
  assert.ok(!text.includes(ALWAYS_SENTENCE), "no selector before approval");
});

test("a permission request sends the revision and hash of the displayed catalog", async () => {
  const old = { ...ready, approvedHash: HASH };
  const changed = { ...ready, revision: 2, approvedHash: FRESH };
  const store = createMcpServers([old]);
  const sent = serve({
    "PUT /api/mcp/servers/s1/permissions": () => Response.json({ error: "Server tools changed" }, { status: 409 }),
    "GET /api/mcp/servers": () => Response.json({ servers: [changed] }),
  });
  await store.setMode("s1", "echo", "always");
  assert.deepEqual(sent[0].body, { toolName: "echo", mode: "always", approvedHash: HASH, revision: 1 });
  assert.equal(store.getSnapshot().rows[0].server.revision, 2);
  assert.equal(store.getSnapshot().rows[0].server.tools[0].mode, "ask");
  assert.equal(store.getSnapshot().rows[0].modeError, "Server tools changed");
  assert.deepEqual(sent.map((entry) => entry.method), ["PUT", "GET"]);
});

test("a failed test shows the fixed error and the server's saved state", async () => {
  const store = createMcpServers([fresh]);
  serve({
    "POST /api/mcp/servers/s1/test": () => Response.json({ error: "Credentials rejected" }, { status: 401 }),
    "GET /api/mcp/servers": () => Response.json({ servers: [{ ...fresh, lastCheckedAt: AT, error: "Credentials rejected" }] }),
  });
  await store.test("s1");
  const html = paint(store);
  assert.match(html, /role="alert"[^>]*>.*Credentials rejected/s);
  assert.equal(store.getSnapshot().rows[0].action, "idle");
});

test("a reviewed server shows Failing as soon as Test connection fails and after reload, until a retry passes", async () => {
  const failed = { ...ready, error: "Unreachable" };
  const store = createMcpServers([ready]);
  let immediate = "";
  serve({
    "POST /api/mcp/servers/s1/test": () => Response.json({ error: failed.error }, { status: 502 }),
    "GET /api/mcp/servers": () => {
      immediate = textOf(paint(store));
      return Response.json({ servers: [failed] });
    },
  });
  await store.test("s1");
  for (const text of [immediate, textOf(paint(store)), textOf(paint(createMcpServers([failed])))]) {
    assert.match(text, /Fixture server Failing Test connection Unreachable/);
    assert.doesNotMatch(text, /Ready/);
  }
  serve({
    "POST /api/mcp/servers/s1/test": () => Response.json(ready.candidate),
    "GET /api/mcp/servers": () => Response.json({ servers: [ready] }),
  });
  await store.test("s1");
  assert.match(textOf(paint(store)), /Fixture server Ready Test connection/);
  assert.doesNotMatch(textOf(paint(store)), /Failing|Unreachable/);
});

test("approval sends the reviewed hash and revision, then shows Off, Ask and Always with the Always sentence", async () => {
  const store = createMcpServers([tested]);
  store.toggle("s1");
  const sent = serve({ "POST /api/mcp/servers/s1/approve": () => Response.json({ server: ready }) });
  await store.approve("s1");
  assert.deepEqual(sent[0].body, { candidateHash: HASH, revision: 1 });
  const html = paint(store);
  const text = textOf(html);
  assert.ok(text.includes(ALWAYS_SENTENCE));
  assert.equal(text.split(ALWAYS_SENTENCE).length, 2, "the sentence shows once");
  assert.equal([...html.matchAll(/role="radiogroup"/g)].length, 2, "one selector per tool");
  assert.deepEqual([...html.matchAll(/role="radio"[^>]*aria-checked="true"[^>]*>([^<]*)</g)].map((match) => match[1]), ["Ask", "Ask"]);
  assert.ok(!text.includes("Approve tool list"));
  assert.match(textOf(/<li [^>]*data-mcp-server="s1"[^>]*>.*?<\/button>/s.exec(html)?.[0] ?? ""), /Ready/);
});

test("a list that changed since review answers 409, and the page reads the server's fresh list", async () => {
  const store = createMcpServers([tested]);
  const moved = candidate([echo], { added: ["echo"], changed: [], removed: [] }, FRESH);
  const sent = serve({
    "POST /api/mcp/servers/s1/approve": () => Response.json({ error: "Server tools changed", ...moved }, { status: 409 }),
    "GET /api/mcp/servers": () => Response.json({ servers: [{ ...tested, candidate: moved }] }),
  });
  await store.approve("s1");
  assert.deepEqual(sent.map((request) => request.method), ["POST", "GET"]);
  const row = store.getSnapshot().rows[0];
  assert.equal(row.server.candidate?.candidateHash, FRESH);
  assert.deepEqual(row.result, { kind: "failed", error: "Server tools changed" });
});

test("a mode change shows at once, saves the server's answer, and goes back with an error when refused", async () => {
  const store = createMcpServers([ready]);
  const always = { ...ready, tools: [{ ...ready.tools[0], mode: "always" as const }, ready.tools[1]] };
  let answer = () => Response.json({ server: always });
  const sent = serve({ "PUT /api/mcp/servers/s1/permissions": () => answer() });
  const saving = store.setMode("s1", "echo", "always");
  assert.equal(store.getSnapshot().rows[0].saving.get("echo"), "always");
  await saving;
  assert.deepEqual(sent[0].body, { toolName: "echo", mode: "always", approvedHash: HASH, revision: 1 });
  assert.equal(store.getSnapshot().rows[0].server.tools[0].mode, "always");
  answer = () => Response.json({ error: "Not found" }, { status: 404 });
  await store.setMode("s1", "remove_note", "off");
  const row = store.getSnapshot().rows[0];
  assert.equal(row.server.tools[1].mode, "ask");
  assert.equal(row.saving.size, 0);
  assert.equal(row.modeError, "Not found");
});

test("needsReview and the composer switches follow the server's catalog state", () => {
  assert.equal(needsReview(fresh), false, "nothing tested yet");
  assert.equal(needsReview(tested), true);
  assert.equal(needsReview(ready), false);
  assert.equal(needsReview({ ...ready, candidate: candidate([echo], { added: [], changed: [], removed: ["remove_note"] }) }), true);
  assert.deepEqual(mcpSheetTools([fresh, { ...ready, id: "s2", label: "Docs" }, { ...ready, id: "s3", catalogState: "changed" }]), [{ id: "mcp:s2", label: "Docs" }]);
});

test("returning from OAuth opens the signed-in server and shows a failed sign-in", () => {
  const oauth: McpServerView = { ...fresh, authKind: "oauth", authSet: false };
  const failed = renderToStaticMarkup(<McpServers initial={[oauth]} signIn={{ result: "failed", serverId: oauth.id }} />);
  assert.match(failed, /role="alert"[^>]*>.*Sign-in failed\. Try again\./s);
  assert.match(failed, /aria-expanded="true"/);
  assert.deepEqual(buttonTexts(failed).filter((text) => text === "Sign in"), ["Sign in"]);

  const done = renderToStaticMarkup(<McpServers initial={[{ ...oauth, authSet: true }]} signIn={{ result: "done", serverId: oauth.id }} />);
  assert.doesNotMatch(done, /Sign-in failed/);
  assert.match(done, /aria-expanded="true"/);

  const foreign = renderToStaticMarkup(<McpServers initial={[oauth]} signIn={{ result: "failed", serverId: null }} />);
  assert.match(foreign, /Sign-in failed\. Try again\./);
  assert.doesNotMatch(foreign, /aria-expanded="true"/);
});
