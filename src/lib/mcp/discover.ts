import { authHeaders, authSecrets, McpAuthError, OAuthRequestError, type McpAuthTarget } from "./auth";
import { parseCatalog } from "./definitions";
import { checkMcpUrl, isBlockedFailure, mcpFetch, type McpNetwork } from "./policy";
import { listAllTools, McpTransportError, openMcpConnection, type McpConnection, type McpRequest, type TransportFailure } from "./transport";
import { MCP_LIMITS, type McpAuthKind, type McpErrorCode, type McpToolDefinition } from "./types";

// Opens a user server through the network guard with only its own credential, and lists its catalog. A connection
// test, an approval and a turn's preflight all use this, so they see the same list and the same fixed errors.

export const MCP_SETUP_MS = 15_000;

export type McpServerTarget = McpAuthTarget;

export type Discovery = { ok: true; tools: McpToolDefinition[]; hash: string } | { ok: false; code: McpErrorCode };

export function requestMcpCredentials(server: McpServerTarget, headers: Record<string, string>): string[] {
  const accessToken = headers.Authorization?.slice("Bearer ".length);
  return [...authSecrets(server), ...(accessToken ? [accessToken] : [])];
}

/** Opens the server for this viewer's network. Resolve `headers` first with `authHeaders`. */
export function openServer(input: {
  url: string;
  headers: Record<string, string>;
  network: McpNetwork;
  setupMs?: number;
  signal?: AbortSignal;
  onRequest?: (request: McpRequest) => void | Promise<void>;
}): McpConnection {
  return openMcpConnection({
    url: input.url,
    headers: input.headers,
    setupMs: input.setupMs ?? MCP_SETUP_MS,
    signal: input.signal,
    fetch: mcpFetch(input.network),
    name: "MCP server",
    maxResponseBytes: MCP_LIMITS.responseBytes,
    onRequest: input.onRequest,
  });
}

function failureCode(failure: TransportFailure, authKind: McpAuthKind): McpErrorCode {
  switch (failure.kind) {
    case "redirect": return "redirect";
    case "too-large":
    case "pages": return "too-many";
    case "cursor": return "invalid";
    case "timeout": return "timeout";
    case "status":
      if (failure.status === 401 || failure.status === 403) return authKind === "oauth" ? "sign-in" : "credentials";
      return "unreachable";
    case "network":
      return isBlockedFailure(failure.error) ? "blocked" : timedOut(failure.error) ? "timeout" : "unreachable";
  }
}

function timedOut(error: unknown): boolean {
  for (let current = error, depth = 0; current instanceof Error && depth < 5; current = current.cause, depth++) {
    if (current.name === "TimeoutError" || /timed out/i.test(current.message)) return true;
  }
  return false;
}

/** The fixed error for a failed connection or list. `listing` is true once initialize finished. */
export function connectionErrorCode(error: unknown, connection: McpConnection, authKind: McpAuthKind, listing: boolean): McpErrorCode {
  if (error instanceof McpAuthError || error instanceof OAuthRequestError) return error.code;
  if (error instanceof McpTransportError) return failureCode(error.failure, authKind);
  const seen = connection.failure();
  if (seen) return failureCode(seen, authKind);
  if (isBlockedFailure(error)) return "blocked";
  if (timedOut(error)) return "timeout";
  // Initialize worked, so a list the SDK could not parse or the server refused is the list's fault.
  return listing ? "invalid" : "unreachable";
}

/**
 * Lists every tool the server offers, within 15 seconds and 10 pages, and accepts or rejects the list as a whole.
 * It never calls a tool. An abort of `signal` throws; every other failure returns its fixed code.
 */
export async function discoverCatalog(server: McpServerTarget, network: McpNetwork, signal?: AbortSignal): Promise<Discovery> {
  if (!checkMcpUrl(server.url, network, server.authKind).ok) return { ok: false, code: "blocked" };
  let headers: Record<string, string>;
  try {
    headers = await authHeaders(server, network, signal);
  } catch (error) {
    if (error instanceof McpAuthError || error instanceof OAuthRequestError) return { ok: false, code: error.code };
    throw error;
  }
  const started = Date.now();
  const timeoutMs = () => Math.max(1, MCP_SETUP_MS - (Date.now() - started));
  const connection = openServer({ url: server.url, headers, network, setupMs: MCP_SETUP_MS, signal });
  let listing = false;
  try {
    const client = await connection.ready;
    listing = true;
    const listed = await listAllTools(client, { signal, timeoutMs, maxPages: MCP_LIMITS.pages });
    const parsed = parseCatalog(listed.tools, requestMcpCredentials(server, headers));
    return parsed.ok ? { ok: true, tools: parsed.tools, hash: parsed.hash } : { ok: false, code: parsed.error };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { ok: false, code: connectionErrorCode(error, connection, server.authKind, listing) };
  } finally {
    await connection.close();
  }
}

const TEST_WAIT_MS = 10_000;
type TestSlots = { running: Set<string>; started: Map<string, number> };
// Route handlers load separate copies of this module, so the slots live on globalThis.
const globalTests = globalThis as typeof globalThis & { __orbitMcpTests?: TestSlots };
const tests = globalTests.__orbitMcpTests ??= { running: new Set(), started: new Map() };

export type TestClaim = { ok: true; release: () => void } | { ok: false; retryAfter: number };

/**
 * Claims a connection test: one at a time per owner, and one start per owner and server connection every 10
 * seconds. A replaced URL or credential is a new connection and can be tested at once. Call `release` when done.
 */
export function claimConnectionTest(userId: string, serverId: string, revision: number, now = Date.now()): TestClaim {
  const key = `${userId}:${serverId}:${revision}`;
  const last = tests.started.get(key);
  if (tests.running.has(userId) || (last !== undefined && now - last < TEST_WAIT_MS)) {
    return { ok: false, retryAfter: Math.max(1, Math.ceil(((last ?? now) + TEST_WAIT_MS - now) / 1_000)) };
  }
  for (const [old, at] of tests.started) if (now - at >= TEST_WAIT_MS) tests.started.delete(old);
  tests.running.add(userId);
  tests.started.set(key, now);
  return { ok: true, release: () => { tests.running.delete(userId); } };
}
