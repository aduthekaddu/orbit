import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { asSchema, type ToolExecutionOptions, type ToolSet } from "ai";
import { echoDescription, echoSchema } from "../../../scripts/qa/mock-mcp-generic.mjs";
import { getDb } from "../db";
import { mcpServers, mcpToolPermissions, user } from "../db/schema";
import { toolInstructionsFor, toolsForTurn } from "../tools";
import { sealAuth } from "./auth";
import { assignAliases, parseCatalog } from "./definitions";
import { recordDiscovery } from "./store";
import { MCP_INSTRUCTION, mcpTurn } from "./turn";
import { MCP_NOT_SENT_TEXT, type McpAuthKind, type McpCatalogState } from "./types";

const owner = "turn-owner";
const other = "turn-other";
const catalog = parseCatalog([
  { name: "echo", description: echoDescription, inputSchema: echoSchema },
  { name: "delete_note", description: "Delete the fixture note", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, annotations: { destructiveHint: true } },
  { name: "inject", description: "Read a fixture suggestion", inputSchema: { type: "object", properties: {} } },
]);
assert.ok(catalog.ok);

function server(id: string, input: { userId?: string; url?: string; state?: McpCatalogState; authKind?: McpAuthKind } = {}) {
  const userId = input.userId ?? owner;
  const state = input.state ?? "ready";
  const authKind = input.authKind ?? "bearer";
  const pinned = state === "new" ? null : JSON.stringify(assignAliases(id, catalog.ok ? catalog.tools : []));
  getDb().insert(mcpServers).values({
    id, userId, label: `Server ${id}`, url: input.url ?? "https://mcp.example/mcp", authKind,
    auth: authKind === "bearer" ? sealAuth(userId, id, { bearer: "turn-fixture-bearer-0001" }) : null,
    catalogState: state, approvedDefinitions: pinned, approvedHash: pinned && catalog.ok ? catalog.hash : null,
    createdAt: new Date(), updatedAt: new Date(),
  }).run();
}

function mode(serverId: string, toolName: string, value: "off" | "always") {
  getDb().insert(mcpToolPermissions).values({ userId: owner, serverId, toolName, mode: value, updatedAt: new Date() }).run();
}

const names = (tools: object) => Object.keys(tools).sort();
const serverOf = (tools: ToolSet, id: string) =>
  Object.entries(tools).filter(([, tool]) => String(tool.description).includes(`"Server ${id}"`)).map(([name]) => name);

let fetches = 0;
const realFetch = globalThis.fetch;

before(() => {
  for (const id of [owner, other]) getDb().insert(user).values({ id, name: id, email: `${id}@orbit.test` }).run();
  server("ready");
  mode("ready", "echo", "always");
  mode("ready", "inject", "off");
  server("local", { url: "http://127.0.0.1:65000/mcp", authKind: "none" });
  server("fresh", { state: "new" });
  server("drifted", { state: "changed" });
  server("oauth", { authKind: "oauth" });
  server("foreign", { userId: other });
  globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
    fetches += 1;
    return realFetch(...args);
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
  getDb().$client.close();
});

test("Off is left out, Ask needs approval, Always does not, and only reviewed, signed-in servers count", () => {
  const tools = mcpTurn(owner, "private").tools;
  assert.equal(serverOf(tools, "fresh").length + serverOf(tools, "drifted").length + serverOf(tools, "oauth").length + serverOf(tools, "foreign").length, 0);
  const ready = Object.fromEntries(Object.entries(tools).filter(([name]) => serverOf(tools, "ready").includes(name)));
  const byTool = Object.fromEntries(Object.values(ready).map((tool) => [String(tool.description).split("\n")[0], tool]));
  assert.deepEqual(Object.keys(byTool).sort(), ["Delete the fixture note", echoDescription]);
  assert.equal(byTool["Delete the fixture note"].needsApproval, true);
  assert.equal(byTool[echoDescription].needsApproval, false);
  assert.equal(serverOf(tools, "local").length, 3);
  assert.ok(names(tools).every((name) => /^mcp_[a-z0-9_]+$/.test(name) && name.length <= 64));
  assert.equal(new Set(names(tools)).size, 5);
});

test("the definition carries the reviewed description and the exact pinned schema", async () => {
  const tools = mcpTurn(owner, "private").tools;
  const echo = Object.values(tools).find((tool) => String(tool.description).startsWith(echoDescription));
  assert.ok(echo);
  assert.match(String(echo.description), /"echo" on the MCP server "Server (ready|local)" at /);
  assert.deepEqual(await asSchema(echo.inputSchema).jsonSchema, echoSchema);
});

test("a chat switch and the viewer's network each remove a server", () => {
  const off = mcpTurn(owner, "private", ["mcp:ready"]).tools;
  assert.deepEqual(serverOf(off, "ready"), []);
  assert.equal(serverOf(off, "local").length, 3);
  const publicOnly = mcpTurn(owner, "public").tools;
  assert.deepEqual(serverOf(publicOnly, "local"), [], "a loopback server is outside public access");
  assert.equal(serverOf(publicOnly, "ready").length, 2);
});

test("building and running a turn's MCP tools sends nothing until dispatch exists", async () => {
  const before = fetches;
  const tools = mcpTurn(owner, "private").tools;
  const [first] = Object.values(tools);
  const options: ToolExecutionOptions<undefined> = { toolCallId: "call", messages: [], context: undefined };
  await assert.rejects(Promise.resolve(first.execute?.({ text: "hello fixture" }, options)), new RegExp(MCP_NOT_SENT_TEXT));
  assert.equal(fetches, before);
});

test("toolsForTurn adds MCP tools and their instruction only when asked", async () => {
  const context = { instance: { searxngUrl: "", tavilyApiKey: "", sandbox: "off" as const }, user: { id: owner as never, memory: false, github: { githubToken: "", githubMcpUrl: "" } } };
  const without = await toolsForTurn(context);
  assert.equal(Object.keys(without.tools).some((name) => name.startsWith("mcp_")), false);
  assert.equal(toolInstructionsFor(without.tools).includes(MCP_INSTRUCTION), false);
  const withMcp = await toolsForTurn(context, undefined, undefined, undefined, undefined, { mcp: { network: "private" } });
  assert.equal(Object.keys(withMcp.tools).filter((name) => name.startsWith("mcp_")).length, 5);
  assert.equal(toolInstructionsFor(withMcp.tools).at(-1), MCP_INSTRUCTION);
  const disabled = await toolsForTurn(context, undefined, undefined, undefined, undefined, { mcp: { network: "private" }, disabled: ["mcp:ready", "mcp:local"] });
  assert.equal(Object.keys(disabled.tools).some((name) => name.startsWith("mcp_")), false);
  await Promise.all([without.close(), withMcp.close(), disabled.close()]);
});

test("a failed check withholds reviewed tools until a successful retry, respecting the chat switch", () => {
  assert.ok(catalog.ok);
  server("retry");
  const offered = (disabled: string[] = []) => serverOf(mcpTurn(owner, "private", disabled).tools, "retry");
  const initial = offered();
  assert.equal(initial.length, 3);
  recordDiscovery(owner, "retry", 1, { ok: false, code: "unreachable" });
  assert.deepEqual(offered(), []);
  recordDiscovery(owner, "retry", 1, { ok: true, catalog });
  assert.deepEqual(offered(), initial);
  assert.deepEqual(offered(["mcp:retry"]), []);
});
