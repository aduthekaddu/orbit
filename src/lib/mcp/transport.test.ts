import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { startMockMcp, type GenericMockMcp, type MockMcp } from "../../../scripts/qa/mock-mcp.mjs";
import { discoverCatalog, openServer } from "./discover";
import { listAllTools, McpTransportError, openMcpConnection } from "./transport";

let mock: MockMcp & { generic: GenericMockMcp };
let generic: GenericMockMcp;
const budget = () => 5_000;

before(async () => {
  mock = await startMockMcp({ generic: true });
  generic = mock.generic;
});

after(async () => {
  await mock?.close();
});

test("each request carries protocol headers and this server's own headers only", async () => {
  const seen = generic.requests.length;
  const connection = openMcpConnection({
    url: generic.urls.bearer,
    headers: { Authorization: `Bearer ${generic.bearer}` },
    setupMs: 5_000,
    // A fetch that adds what a careless caller might pass along. None of it may reach the server.
    fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      assert.equal(headers.has("user-agent"), false);
      assert.equal(headers.has("x-mcp-readonly"), false);
      return globalThis.fetch(input, init);
    },
  });
  try {
    const client = await connection.ready;
    const listed = await listAllTools(client, { timeoutMs: budget });
    assert.deepEqual(listed.tools.map((tool) => tool.name), ["echo", "delete_note", "inject"]);
  } finally {
    await connection.close();
  }
  const requests = generic.requests.slice(seen);
  assert.ok(requests.length > 0);
  assert.ok(requests.every((entry) => entry.credentialMatched && entry.privateHeadersAbsent));
  assert.ok(requests.every((entry) => entry.headers.every((name) => ["accept", "authorization", "content-type", "mcp-protocol-version", "mcp-session-id"].includes(name))));
});

test("a redirect is refused and its target never hears from Orbit", async () => {
  const seen = generic.requests.length;
  const connection = openMcpConnection({ url: generic.urls.redirect, headers: { Authorization: `Bearer ${generic.bearer}` }, setupMs: 5_000 });
  await assert.rejects(connection.ready);
  await connection.close();
  assert.deepEqual(connection.failure(), { kind: "redirect" });
  assert.equal(generic.requests.slice(seen).some((entry) => entry.endpoint === "/generic/other"), false);
});

test("a response over the cap stops while it is read", async () => {
  const connection = openMcpConnection({ url: generic.urls.none, headers: {}, setupMs: 5_000, maxResponseBytes: 200 });
  await assert.rejects(connection.ready);
  await connection.close();
  assert.deepEqual(connection.failure(), { kind: "too-large" });
});

test("a list past its page limit fails as a whole", async () => {
  const connection = openMcpConnection({ url: generic.urls.none, headers: {}, setupMs: 5_000 });
  try {
    const client = await connection.ready;
    await assert.rejects(listAllTools(client, { timeoutMs: budget, maxPages: 1 }), (error: unknown) => error instanceof McpTransportError && error.failure.kind === "pages");
    assert.equal((await listAllTools(client, { timeoutMs: budget, maxPages: 2 })).tools.length, 3);
  } finally {
    await connection.close();
  }
});

test("a request the hook refuses never leaves Orbit", async () => {
  const seen = generic.requests.length;
  const methods: (string | undefined)[] = [];
  const connection = openServer({
    url: generic.urls.none, headers: {}, network: "private",
    onRequest: ({ method }) => {
      methods.push(method);
      if (method === "tools/list") throw new Error("Failed before sending");
    },
  });
  try {
    const client = await connection.ready;
    await assert.rejects(listAllTools(client, { timeoutMs: budget }));
  } finally {
    await connection.close();
  }
  assert.ok(methods.includes("initialize") && methods.includes("tools/list"));
  assert.equal(generic.requests.slice(seen).some((entry) => entry.method === "tools/list"), false);
});

test("discovery maps each failure to one fixed code and closes the connection", async () => {
  const server = (url: string, authKind: "none" | "bearer" = "none") => ({ id: "server", userId: "user", url, authKind, auth: null, revision: 1 });
  assert.deepEqual(await discoverCatalog(server(generic.urls.bearer), "private"), { ok: false, code: "credentials" });
  assert.deepEqual(await discoverCatalog(server(generic.urls.bearer, "bearer"), "private"), { ok: false, code: "credentials" }, "an unreadable saved token");
  assert.deepEqual(await discoverCatalog(server(generic.urls.none), "public"), { ok: false, code: "blocked" });
  assert.deepEqual(await discoverCatalog(server("http://127.0.0.1:65000/mcp"), "private"), { ok: false, code: "unreachable" });
  generic.setDelivery("fail-list");
  try {
    assert.deepEqual(await discoverCatalog(server(generic.urls.none), "private"), { ok: false, code: "unreachable" });
  } finally {
    generic.setDelivery("normal");
  }
  generic.setCatalog("oversized");
  try {
    assert.deepEqual(await discoverCatalog(server(generic.urls.none), "private"), { ok: false, code: "too-many" });
  } finally {
    generic.setCatalog("original");
  }
  const found = await discoverCatalog(server(generic.urls.none), "private");
  assert.ok(found.ok);
  assert.deepEqual(found.tools.map((tool) => tool.name), ["delete_note", "echo", "inject"]);
  assert.equal(mock.openSessions(), 0);
});
