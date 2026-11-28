import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { z } from "zod";
import { resolveAuthBaseUrl } from "../auth-origins";
import { getDb } from "../db";
import { mcpServers } from "../db/schema";
import { readEnv } from "../env";
import {
  CLIENT_AUTH_METHODS, McpAuthError, OAuthRequestError, oauthSender, openOAuth, requestTokens, sealAuth,
  type McpAuthRow, type OAuthBlob, type OAuthClient, type OAuthGrant, type OAuthSend,
} from "./auth";
import { checkMcpUrl, type McpNetwork } from "./policy";
import { MCP_ERROR_TEXT, MCP_LIMITS } from "./types";

// OAuth sign-in for a user's MCP server: authorization code with PKCE (S256) and dynamic client registration.
// Begin: discover the server's protected-resource metadata and its authorization server, check every discovered
// URL against the viewer's network, register (or reuse) a client, and save the verifier with a random state. The
// row keeps only a hash of the state, bound to the browser session, so a different session or account finds
// nothing to spend. Complete: consume that state in one UPDATE, exchange the code once and save the tokens, bound
// to the resource and the server URL. Every request goes through `oauthSender`; none runs inside a transaction.

export const OAUTH_CALLBACK_PATH = "/api/mcp/oauth/callback";
/** How long a sign-in may take between Begin and the issuer's callback. */
export const OAUTH_STATE_MS = 10 * 60_000;
const PROTOCOL_VERSION = "2025-11-25";
const CHALLENGE_CHARS = 8 * 1024;

export const SIGN_IN_UNSUPPORTED = "Sign-in not supported";
/** The /tools query flag the callback sets: `done` after sign-in, `failed` when the callback saved no tokens. */
export const SIGN_IN_FLAG = "mcpSignIn";

export type SignInServer = McpAuthRow & { url: string; revision: number };

export type SignInStart =
  | { kind: "started"; authorizationUrl: string }
  | { kind: "failed"; error: string }
  | { kind: "stale" };

export type SignInEnd = { kind: "signed-in"; serverId: string } | { kind: "failed"; serverId?: string };

/** A path on Orbit's own origin, from the auth base URL, so the callback and the return to Tools agree. */
export function orbitUrl(pathname: string): URL {
  return new URL(pathname, resolveAuthBaseUrl({ BETTER_AUTH_URL: readEnv("BETTER_AUTH_URL"), ORBIT_PUBLIC_URL: readEnv("ORBIT_PUBLIC_URL") }));
}

/** The callback the issuer returns to. */
export function oauthCallbackUrl(): string {
  return orbitUrl(OAUTH_CALLBACK_PATH).href;
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

/**
 * The stored form of a state. It includes the session that began the sign-in, so the same state from another
 * session, or another account, hashes to a value no row holds.
 */
export function stateHash(state: string, sessionId: string): string {
  return createHash("sha256").update(`orbit.mcp.oauth-state\u0000${sessionId}\u0000${state}`).digest("hex");
}

class Unsupported extends Error {}

const url = z.string().min(1).max(MCP_LIMITS.url);
const names = z.array(z.string().max(200)).max(100);
const resourceSchema = z.looseObject({
  resource: url,
  authorization_servers: z.array(url).min(1).max(20),
  scopes_supported: names.optional(),
});
const issuerSchema = z.looseObject({
  issuer: url,
  authorization_endpoint: url,
  token_endpoint: url,
  registration_endpoint: url.optional(),
  response_types_supported: names.optional(),
  grant_types_supported: names.optional(),
  code_challenge_methods_supported: names.optional(),
  token_endpoint_auth_methods_supported: names.optional(),
  authorization_response_iss_parameter_supported: z.boolean().optional(),
});
const registrationSchema = z.looseObject({
  client_id: z.string().min(1).max(4096),
  client_secret: z.string().min(1).max(4096).optional(),
  token_endpoint_auth_method: z.string().max(100).optional(),
});

type IssuerMetadata = z.infer<typeof issuerSchema>;

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

const trimSlash = (value: string) => value.replace(/\/$/, "");

/** The `resource_metadata` and `scope` parameters of a Bearer challenge. */
function challenge(header: string | null): { resourceMetadata?: string; scope?: string } {
  if (!header || header.length > CHALLENGE_CHARS) return {};
  const params = new Map<string, string>();
  for (const match of header.matchAll(/([A-Za-z_][\w-]*)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,"]+))/g)) {
    const name = match[1].toLowerCase();
    if (!params.has(name)) params.set(name, match[2] !== undefined ? match[2].replace(/\\(.)/g, "$1") : match[3]);
  }
  return { resourceMetadata: params.get("resource_metadata"), scope: params.get("scope") };
}

// The metadata names a resource that covers the server URL: the same origin, and the server's path or a parent.
function covers(resource: string, serverUrl: string): boolean {
  const parsed = parseUrl(resource);
  const server = new URL(serverUrl);
  if (!parsed || parsed.hash || parsed.search || parsed.origin !== server.origin) return false;
  const base = trimSlash(parsed.pathname);
  const path = trimSlash(server.pathname);
  return path === base || path.startsWith(`${base}/`);
}

async function protectedResource(send: OAuthSend, serverUrl: string): Promise<{ resource: string; issuer: string; scope?: string }> {
  // An unauthenticated initialize draws the server's challenge, which can name its metadata document.
  const probe = await send(serverUrl, {
    method: "POST",
    headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "Orbit", version: "1" } } }),
    discardBody: true,
  });
  const hint = probe.status === 401 ? challenge(probe.headers.get("www-authenticate")) : {};
  const server = new URL(serverUrl);
  const root = `${server.origin}/.well-known/oauth-protected-resource`;
  const path = trimSlash(server.pathname);
  const candidates = hint.resourceMetadata ? [hint.resourceMetadata] : path ? [root + path, root] : [root];
  for (const candidate of candidates) {
    const response = await send(candidate, { headers: { accept: "application/json" } });
    if (response.status !== 200) continue;
    const parsed = resourceSchema.safeParse(response.body);
    if (!parsed.success || !covers(parsed.data.resource, serverUrl)) throw new Unsupported();
    const scope = hint.scope ?? parsed.data.scopes_supported?.join(" ");
    return { resource: parsed.data.resource, issuer: parsed.data.authorization_servers[0], ...(scope ? { scope } : {}) };
  }
  throw new Unsupported();
}

async function authorizationServer(send: OAuthSend, issuer: string, network: McpNetwork): Promise<IssuerMetadata> {
  const parsedIssuer = parseUrl(issuer);
  if (!parsedIssuer || parsedIssuer.search || parsedIssuer.hash) throw new Unsupported();
  const { origin } = parsedIssuer;
  const path = trimSlash(parsedIssuer.pathname);
  const candidates = path
    ? [`${origin}/.well-known/oauth-authorization-server${path}`, `${origin}/.well-known/openid-configuration${path}`, `${origin}${path}/.well-known/openid-configuration`]
    : [`${origin}/.well-known/oauth-authorization-server`, `${origin}/.well-known/openid-configuration`];
  for (const candidate of candidates) {
    const response = await send(candidate, { headers: { accept: "application/json" } });
    if (response.status !== 200) continue;
    const parsed = issuerSchema.safeParse(response.body);
    if (!parsed.success || trimSlash(parsed.data.issuer) !== trimSlash(issuer)) throw new Unsupported();
    const metadata = parsed.data;
    const endpoints = [metadata.authorization_endpoint, metadata.token_endpoint, metadata.registration_endpoint].filter((value) => value !== undefined);
    for (const endpoint of endpoints) {
      const checked = parseUrl(endpoint);
      if (!checked || checked.hash) throw new Unsupported();
      if (!checkMcpUrl(endpoint, network, "oauth").ok) throw new OAuthRequestError("blocked");
    }
    if (!metadata.code_challenge_methods_supported?.includes("S256")) throw new Unsupported();
    if (metadata.response_types_supported && !metadata.response_types_supported.includes("code")) throw new Unsupported();
    if (metadata.grant_types_supported && !metadata.grant_types_supported.includes("authorization_code")) throw new Unsupported();
    return metadata;
  }
  throw new Unsupported();
}

const isClientMethod = (value: string): value is OAuthClient["authMethod"] => (CLIENT_AUTH_METHODS as readonly string[]).includes(value);

async function registerClient(send: OAuthSend, metadata: IssuerMetadata, redirectUri: string): Promise<OAuthClient> {
  if (!metadata.registration_endpoint) throw new Unsupported();
  // RFC 8414: an issuer that lists no methods takes client_secret_basic.
  const methods = metadata.token_endpoint_auth_methods_supported ?? ["client_secret_basic"];
  const requested = (["none", "client_secret_post", "client_secret_basic"] as const).find((method) => methods.includes(method));
  if (!requested) throw new Unsupported();
  const response = await send(metadata.registration_endpoint, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Orbit", redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"], token_endpoint_auth_method: requested,
    }),
  });
  const parsed = response.status === 200 || response.status === 201 ? registrationSchema.safeParse(response.body) : null;
  if (!parsed?.success) throw new Unsupported();
  const method = parsed.data.token_endpoint_auth_method ?? requested;
  if (!isClientMethod(method) || (method !== "none" && !parsed.data.client_secret)) throw new Unsupported();
  return {
    clientId: parsed.data.client_id,
    ...(method !== "none" && parsed.data.client_secret ? { clientSecret: parsed.data.client_secret } : {}),
    authMethod: method,
    redirectUri,
  };
}

const owned = (row: McpAuthRow) => and(eq(mcpServers.userId, row.userId), eq(mcpServers.id, row.id));
const signInColumns = { authKind: mcpServers.authKind, url: mcpServers.url, auth: mcpServers.auth, revision: mcpServers.revision, stateHash: mcpServers.oauthStateHash };

/**
 * Begins OAuth sign-in for the owner's server from this browser session. Returns the authorization URL, the only
 * thing the browser gets, after every discovered URL passed the viewer's network policy. `stale` means the server
 * was replaced or removed while discovery ran.
 */
export async function beginSignIn(server: SignInServer, sessionId: string, network: McpNetwork, signal?: AbortSignal): Promise<SignInStart> {
  if (!checkMcpUrl(server.url, network, "oauth").ok) return { kind: "failed", error: MCP_ERROR_TEXT.blocked };
  const send = oauthSender(network, signal);
  const redirectUri = oauthCallbackUrl();
  let grant: OAuthGrant;
  let metadata: IssuerMetadata;
  let scope: string | undefined;
  try {
    const resource = await protectedResource(send, server.url);
    scope = resource.scope;
    metadata = await authorizationServer(send, resource.issuer, network);
    const saved = openOAuth(server);
    const known = [saved?.tokens?.grant, saved?.pending?.grant]
      .find((previous) => previous?.issuer === metadata.issuer && previous.client.redirectUri === redirectUri)?.client;
    const client = known ?? await registerClient(send, metadata, redirectUri);
    grant = { issuer: metadata.issuer, tokenEndpoint: metadata.token_endpoint, resource: resource.resource, client };
  } catch (error) {
    if (error instanceof OAuthRequestError) return { kind: "failed", error: MCP_ERROR_TEXT[error.code] };
    if (error instanceof Unsupported) return { kind: "failed", error: SIGN_IN_UNSUPPORTED };
    throw error;
  }
  const { verifier, challenge: codeChallenge } = pkcePair();
  const state = randomBytes(32).toString("base64url");
  const hash = stateHash(state, sessionId);
  const now = Date.now();
  const issParameter = metadata.authorization_response_iss_parameter_supported === true;
  const written = getDb().transaction((tx) => {
    const row = tx.select(signInColumns).from(mcpServers).where(owned(server)).get();
    if (!row || row.authKind !== "oauth" || row.url !== server.url || row.revision !== server.revision) return false;
    const current = openOAuth({ ...server, ...row });
    const tokens = current?.serverUrl === row.url ? current.tokens : undefined;
    const blob: OAuthBlob = { serverUrl: row.url, ...(tokens ? { tokens } : {}), pending: { grant, stateHash: hash, verifier, revision: row.revision, issParameter } };
    tx.update(mcpServers).set({ auth: sealAuth(server.userId, server.id, blob), oauthStateHash: hash, oauthStateExpiresAt: new Date(now + OAUTH_STATE_MS) })
      .where(owned(server)).run();
    return true;
  });
  if (!written) return { kind: "stale" };
  const authorization = new URL(metadata.authorization_endpoint);
  const params = {
    response_type: "code", client_id: grant.client.clientId, redirect_uri: redirectUri, state,
    code_challenge: codeChallenge, code_challenge_method: "S256", resource: grant.resource, ...(scope ? { scope } : {}),
  };
  for (const [name, value] of Object.entries(params)) authorization.searchParams.set(name, value);
  return { kind: "started", authorizationUrl: authorization.href };
}

export type CallbackInput = { userId: string; sessionId: string; network: McpNetwork; state?: string; code?: string; error?: string; iss?: string };

/**
 * Completes a sign-in from the issuer's callback. The state is spent in one UPDATE that matches only this user's
 * unexpired state from this session, so a replay or another session exchanges nothing and spends nothing. The code
 * is exchanged at most once, and the tokens are saved only if the server still has the URL and revision the
 * sign-in began with.
 */
export async function completeSignIn(input: CallbackInput): Promise<SignInEnd> {
  if (!input.state) return { kind: "failed" };
  const hash = stateHash(input.state, input.sessionId);
  const row = getDb().update(mcpServers).set({ oauthStateHash: null, oauthStateExpiresAt: null })
    .where(and(
      eq(mcpServers.oauthStateHash, hash), eq(mcpServers.userId, input.userId), eq(mcpServers.authKind, "oauth"),
      gt(mcpServers.oauthStateExpiresAt, new Date()),
    ))
    .returning({ id: mcpServers.id, userId: mcpServers.userId, authKind: mcpServers.authKind, auth: mcpServers.auth, url: mcpServers.url, revision: mcpServers.revision })
    .get();
  if (!row) return { kind: "failed" };
  const failed: SignInEnd = { kind: "failed", serverId: row.id };
  const blob = openOAuth(row);
  const pending = blob?.serverUrl === row.url ? blob.pending : undefined;
  if (!pending || pending.stateHash !== hash || pending.revision !== row.revision) return failed;
  if (input.error !== undefined || !input.code) return failed;
  if (input.iss !== undefined ? input.iss !== pending.grant.issuer : pending.issParameter) return failed;
  let tokens;
  try {
    tokens = await requestTokens(oauthSender(input.network), pending.grant, {
      grant_type: "authorization_code", code: input.code, redirect_uri: pending.grant.client.redirectUri, code_verifier: pending.verifier,
    });
  } catch (error) {
    if (error instanceof OAuthRequestError || error instanceof McpAuthError) return failed;
    throw error;
  }
  const saved = getDb().transaction((tx) => {
    const current = tx.select(signInColumns).from(mcpServers).where(owned(row)).get();
    if (!current || current.authKind !== "oauth" || current.url !== row.url || current.revision !== pending.revision) return false;
    const latest = openOAuth({ ...row, ...current });
    // A sign-in begun since this one keeps its state; this one's verifier goes.
    const next = latest?.pending && latest.pending.stateHash === current.stateHash ? latest.pending : undefined;
    tx.update(mcpServers).set({ auth: sealAuth(row.userId, row.id, { serverUrl: row.url, tokens, ...(next ? { pending: next } : {}) }), updatedAt: new Date() })
      .where(owned(row)).run();
    return true;
  });
  return saved ? { kind: "signed-in", serverId: row.id } : failed;
}
