import { isIP } from "node:net";
import { isCredentialQueryParam } from "../chat-errors";
import { guardedFetch, isBlockedAddress, makeBlocklist, PUBLIC_BLOCKLIST } from "../net-guard";
import { policyFor, type HostingMode, type Role } from "../policy";
import { MCP_LIMITS, type McpAuthKind } from "./types";

/** `private` may reach LAN and loopback hosts. `public` reaches only public HTTPS hosts. */
export type McpNetwork = "public" | "private";

/** A personal or team admin may use a LAN or loopback server. Team members and everyone in community use public HTTPS. */
export function mcpNetworkFor(mode: HostingMode, role: Role): McpNetwork {
  return policyFor(mode).guardsPrivateHosts || role !== "admin" ? "public" : "private";
}

const PRIVATE_BLOCKLIST = makeBlocklist({ allowLoopback: true, allowPrivate: true });
const BLOCKED_SOCKET = "Use a public URL.";

export const MCP_URL_ERRORS = {
  invalid: "Enter an HTTP or HTTPS URL.",
  secret: "Remove credentials and fragments from the URL.",
  public: "Use a public HTTPS URL.",
  blocked: "Blocked address",
  plainCredential: "Use HTTPS for credentials.",
} as const;

export type McpUrlCheck = { ok: true; url: string } | { ok: false; error: (typeof MCP_URL_ERRORS)[keyof typeof MCP_URL_ERRORS] };

const bare = (hostname: string) => hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
const isLocalName = (host: string) => host === "localhost" || host.endsWith(".localhost");

function isLoopback(host: string): boolean {
  if (isLocalName(host)) return true;
  const family = isIP(host);
  if (family === 4) return host.startsWith("127.");
  return family === 6 && (host === "::1" || /^::ffff:127\./.test(host));
}

/**
 * Checks a server URL for this viewer's network. It runs at save, before every connection and when a turn builds
 * its tools. It checks literal addresses only; `mcpFetch` checks resolved addresses on each socket.
 */
export function checkMcpUrl(raw: string, network: McpNetwork, authKind: McpAuthKind): McpUrlCheck {
  if (raw.length > MCP_LIMITS.url) return { ok: false, error: MCP_URL_ERRORS.invalid };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: MCP_URL_ERRORS.invalid };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, error: MCP_URL_ERRORS.invalid };
  if (url.username || url.password || raw.includes("#") || [...url.searchParams.keys()].some(isCredentialQueryParam)) {
    return { ok: false, error: MCP_URL_ERRORS.secret };
  }
  const host = bare(url.hostname);
  if (host.includes("%")) return { ok: false, error: MCP_URL_ERRORS.blocked };
  if (network === "public") {
    if (url.protocol !== "https:") return { ok: false, error: MCP_URL_ERRORS.public };
    if (isLocalName(host) || (isIP(host) !== 0 && isBlockedAddress(host, PUBLIC_BLOCKLIST))) return { ok: false, error: MCP_URL_ERRORS.blocked };
  } else {
    if (isIP(host) !== 0 && isBlockedAddress(host, PRIVATE_BLOCKLIST)) return { ok: false, error: MCP_URL_ERRORS.blocked };
    if (url.protocol === "http:" && authKind !== "none" && !isLoopback(host)) return { ok: false, error: MCP_URL_ERRORS.plainCredential };
  }
  return { ok: true, url: url.toString() };
}

/**
 * A fetch that checks the scheme and every resolved address for this network before it connects. Each call returns
 * a fetch with its own connection pool, so one MCP connection never shares a socket with another owner or server.
 */
export function mcpFetch(network: McpNetwork): typeof fetch {
  return network === "public"
    ? guardedFetch(PUBLIC_BLOCKLIST)
    : guardedFetch(PRIVATE_BLOCKLIST, { allowsHttp: () => true });
}

/** True when `mcpFetch` refused the address or scheme. The guard's error can arrive as the fetch error's cause. */
export function isBlockedFailure(error: unknown): boolean {
  for (let current = error, depth = 0; current instanceof Error && depth < 5; current = current.cause, depth++) {
    if (current.message === BLOCKED_SOCKET) return true;
  }
  return false;
}
