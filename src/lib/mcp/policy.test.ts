import assert from "node:assert/strict";
import test from "node:test";
import type { HostingMode, Role } from "../policy";
import { checkMcpUrl, isBlockedFailure, mcpFetch, mcpNetworkFor, type McpNetwork } from "./policy";

const modes: [HostingMode, Role, McpNetwork][] = [
  [{ kind: "personal" }, "admin", "private"],
  [{ kind: "personal" }, "member", "public"],
  [{ kind: "team" }, "admin", "private"],
  [{ kind: "team" }, "member", "public"],
  [{ kind: "community", signup: "open" }, "admin", "public"],
  [{ kind: "community", signup: "invite" }, "member", "public"],
];

test("personal and team admins may reach LAN and loopback; team members and community use public HTTPS", () => {
  for (const [mode, role, network] of modes) assert.equal(mcpNetworkFor(mode, role), network, `${mode.kind} ${role}`);
});

test("a URL is refused at save for its scheme, userinfo, fragment, credential parameter, length or address", () => {
  const refused: [string, McpNetwork, string][] = [
    ["ftp://mcp.example/mcp", "private", "Enter an HTTP or HTTPS URL."],
    ["not a url", "private", "Enter an HTTP or HTTPS URL."],
    ["https://user:pass@mcp.example/mcp", "private", "Remove credentials and fragments from the URL."],
    ["https://mcp.example/mcp#section", "private", "Remove credentials and fragments from the URL."],
    ["https://mcp.example/mcp#", "private", "Remove credentials and fragments from the URL."],
    ["https://mcp.example/mcp?api_key=abc", "private", "Remove credentials and fragments from the URL."],
    ["https://mcp.example/mcp?access-token=abc", "private", "Remove credentials and fragments from the URL."],
    [`https://mcp.example/${"a".repeat(2000)}`, "private", "Enter an HTTP or HTTPS URL."],
    ["http://mcp.example/mcp", "public", "Use a public HTTPS URL."],
    ["https://127.0.0.1/mcp", "public", "Blocked address"],
    ["https://2130706433/mcp", "public", "Blocked address"],
    ["https://[::ffff:127.0.0.1]/mcp", "public", "Blocked address"],
    ["https://10.0.0.5/mcp", "public", "Blocked address"],
    ["https://localhost/mcp", "public", "Blocked address"],
    ["https://mcp.localhost/mcp", "public", "Blocked address"],
    ["http://169.254.169.254/latest", "private", "Blocked address"],
    ["http://0.0.0.0:8080/mcp", "private", "Blocked address"],
    ["http://[fe80::1]/mcp", "private", "Blocked address"],
    ["http://[fd00:ec2::254]/mcp", "private", "Blocked address"],
    ["http://100.100.100.200/mcp", "private", "Blocked address"],
    ["http://[::ffff:169.254.169.254]/mcp", "private", "Blocked address"],
  ];
  for (const [url, network, error] of refused) {
    assert.deepEqual(checkMcpUrl(url, network, "none"), { ok: false, error }, `${network} ${url}`);
  }
});

test("private access allows LAN and loopback, and credentials over HTTP only to loopback", () => {
  for (const url of ["http://127.0.0.1:3000/mcp", "http://localhost:3000/mcp", "http://[::1]:3000/mcp", "http://192.168.1.10/mcp", "http://10.1.2.3/mcp", "http://[fd12::1]/mcp", "https://mcp.example/mcp?cursor=1"]) {
    assert.equal(checkMcpUrl(url, "private", "none").ok, true, url);
  }
  assert.equal(checkMcpUrl("http://127.0.0.1:3000/mcp", "private", "bearer").ok, true);
  assert.deepEqual(checkMcpUrl("http://192.168.1.10/mcp", "private", "bearer"), { ok: false, error: "Use HTTPS for credentials." });
  assert.deepEqual(checkMcpUrl("http://mcp.example/mcp", "private", "oauth"), { ok: false, error: "Use HTTPS for credentials." });
  assert.deepEqual(checkMcpUrl("https://mcp.example/mcp", "public", "bearer"), { ok: true, url: "https://mcp.example/mcp" });
});

test("the public socket guard refuses a name that resolves to loopback before it connects", async () => {
  const error = await mcpFetch("public")("https://localhost:65000/mcp").then(() => null, (failure: unknown) => failure);
  assert.ok(isBlockedFailure(error), String(error));
  const http = await mcpFetch("public")("http://127.0.0.1:65000/mcp").then(() => null, (failure: unknown) => failure);
  assert.ok(isBlockedFailure(http), String(http));
  const metadata = await mcpFetch("private")("http://169.254.169.254/latest").then(() => null, (failure: unknown) => failure);
  assert.ok(isBlockedFailure(metadata), String(metadata));
});
