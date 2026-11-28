import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../db";
import { mcpServers } from "../db/schema";
import { decryptSecret, encryptSecret, SecretUnreadable } from "../secrets";
import { checkMcpUrl, isBlockedFailure, mcpFetch, type McpNetwork } from "./policy";
import { MCP_ERROR_TEXT, MCP_LIMITS, type McpAuthKind } from "./types";

// The only module that encrypts or decrypts an MCP server's credential, and the only one that asks an OAuth token
// endpoint for tokens. The blob is bound to its owner and server, so a ciphertext copied to another row does not
// open. Decrypted values stay in the caller's request and are never cached on globalThis, logged or returned.
// src/lib/mcp/oauth.ts runs the sign-in that first fills an OAuth blob.

export class McpAuthError extends Error {
  constructor(readonly code: "credentials" | "sign-in") {
    super(code === "sign-in" ? "Sign in again" : "Credentials rejected");
    this.name = "McpAuthError";
  }
}

export type McpAuthRow = { id: string; userId: string; authKind: McpAuthKind; auth: string | null };
/** A row with the URL its credential is for. OAuth tokens open only for the server URL they were issued for. */
export type McpAuthTarget = McpAuthRow & { url: string; revision: number };

const OAUTH_TEXT = 4096;
const oauthUrl = z.string().min(1).max(MCP_LIMITS.url);
// Printable ASCII only, so a saved token cannot add a header line.
const oauthToken = z.string().min(1).max(OAUTH_TEXT).regex(/^[\x21-\x7e]+$/);

export const CLIENT_AUTH_METHODS = ["none", "client_secret_post", "client_secret_basic"] as const;

const clientSchema = z.object({
  clientId: z.string().min(1).max(OAUTH_TEXT),
  clientSecret: z.string().min(1).max(OAUTH_TEXT).optional(),
  authMethod: z.enum(CLIENT_AUTH_METHODS),
  redirectUri: oauthUrl,
});
// Where a set of tokens comes from and what it is for: the issuer, its token endpoint, the resource the tokens are
// bound to, and the client Orbit registered with that issuer.
const grantSchema = z.object({ issuer: oauthUrl, tokenEndpoint: oauthUrl, resource: oauthUrl, client: clientSchema });
const tokensSchema = z.object({
  grant: grantSchema,
  accessToken: oauthToken,
  refreshToken: oauthToken.optional(),
  expiresAt: z.number().int().optional(),
  refreshAt: z.number().int().optional(),
});
const pendingSchema = z.object({
  grant: grantSchema,
  stateHash: z.string().regex(/^[0-9a-f]{64}$/),
  verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
  revision: z.number().int().min(1),
  /** The issuer said it sends `iss` on every authorization response (RFC 9207). */
  issParameter: z.boolean(),
});
// `serverUrl` is the server URL this material belongs to; `pending` is an unfinished sign-in whose state hash is
// the row's oauth_state_hash.
const oauthBlobSchema = z.object({ serverUrl: oauthUrl, tokens: tokensSchema.optional(), pending: pendingSchema.optional() });
const bearerBlobSchema = z.object({ bearer: z.string().min(1) });

export type OAuthClient = z.infer<typeof clientSchema>;
export type OAuthGrant = z.infer<typeof grantSchema>;
export type OAuthTokens = z.infer<typeof tokensSchema>;
export type OAuthPending = z.infer<typeof pendingSchema>;
export type OAuthBlob = z.infer<typeof oauthBlobSchema>;
export type McpAuthBlob = z.infer<typeof bearerBlobSchema> | OAuthBlob;

export function mcpAuthAad(userId: string, serverId: string): string {
  return `mcp_servers.auth:${userId}:${serverId}`;
}

export function sealAuth(userId: string, serverId: string, blob: McpAuthBlob): string {
  return encryptSecret(JSON.stringify(blob), mcpAuthAad(userId, serverId));
}

function decrypted(row: McpAuthRow): unknown {
  if (!row.auth) return null;
  try {
    return JSON.parse(decryptSecret(row.auth, mcpAuthAad(row.userId, row.id)));
  } catch (error) {
    if (error instanceof SecretUnreadable || error instanceof SyntaxError) return null;
    throw error;
  }
}

function openBearer(row: McpAuthRow): string {
  const parsed = bearerBlobSchema.safeParse(decrypted(row));
  if (!parsed.success) throw new McpAuthError("credentials");
  return parsed.data.bearer;
}

/** The row's OAuth material, or null when it has none it can read. */
export function openOAuth(row: McpAuthRow): OAuthBlob | null {
  if (row.authKind !== "oauth") return null;
  const parsed = oauthBlobSchema.safeParse(decrypted(row));
  return parsed.success ? parsed.data : null;
}

// Tokens this row may send: issued for its current URL, and either unexpired or refreshable.
function signedIn(row: McpAuthTarget, blob = openOAuth(row)): OAuthTokens | null {
  const tokens = blob?.serverUrl === row.url ? blob.tokens : undefined;
  if (!tokens) return null;
  if (!tokens.refreshToken && tokens.expiresAt !== undefined && tokens.expiresAt <= Date.now()) return null;
  return tokens;
}

/** True when the row holds the credential its auth kind needs: a bearer token, or OAuth tokens for its URL. */
export function authReady(row: McpAuthTarget): boolean {
  switch (row.authKind) {
    case "none": return true;
    case "bearer": return row.auth !== null;
    case "oauth": return signedIn(row) !== null;
  }
}

/**
 * The headers for this server only. An OAuth access token close to expiry is refreshed here, during setup and
 * before any request reaches the server. Throws McpAuthError when the saved credential cannot be used.
 */
export async function authHeaders(row: McpAuthTarget, network: McpNetwork, signal?: AbortSignal): Promise<Record<string, string>> {
  signal?.throwIfAborted();
  switch (row.authKind) {
    case "none": return {};
    case "bearer": return { Authorization: `Bearer ${openBearer(row)}` };
    case "oauth": return { Authorization: `Bearer ${await oauthAccessToken(row, network, signal)}` };
  }
}

/** The owner's decrypted MCP credentials for this server, for the Redactor. Unreadable ones are skipped. */
export function authSecrets(row: McpAuthRow): string[] {
  switch (row.authKind) {
    case "none": return [];
    case "bearer":
      try {
        return [openBearer(row)];
      } catch (error) {
        if (error instanceof McpAuthError) return [];
        throw error;
      }
    case "oauth": {
      const blob = openOAuth(row);
      return [blob?.tokens?.accessToken, blob?.tokens?.refreshToken, blob?.tokens?.grant.client.clientSecret, blob?.pending?.grant.client.clientSecret]
        .filter((value): value is string => value !== undefined);
    }
  }
}

// ---- OAuth requests ----

/** One budget for the requests of one OAuth step: a sign-in's discovery, a code exchange or a refresh. */
export const OAUTH_REQUEST_MS = 15_000;
const OAUTH_RESPONSE_BYTES = 64 * 1024;
const REFRESH_MARGIN_MS = 60_000;

export type OAuthNetworkFailure = "blocked" | "redirect" | "timeout" | "unreachable";

/** An OAuth request that the network policy refused or that did not get an answer. */
export class OAuthRequestError extends Error {
  constructor(readonly code: OAuthNetworkFailure) {
    super(MCP_ERROR_TEXT[code]);
    this.name = "OAuthRequestError";
  }
}

export type OAuthResponse = { status: number; headers: Headers; body: unknown };
export type OAuthSend = (url: string, init?: { method?: "GET" | "POST"; headers?: Record<string, string>; body?: string; discardBody?: boolean }) => Promise<OAuthResponse>;

async function readCapped(response: Response): Promise<string | null> {
  if (Number(response.headers.get("content-length")) > OAUTH_RESPONSE_BYTES) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    size += chunk.value.byteLength;
    if (size > OAUTH_RESPONSE_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(chunk.value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * A sender for one OAuth step. Each URL is checked against the viewer's network first, and each socket again by
 * `mcpFetch`. Redirects are refused, bodies are capped while read, and JSON bodies arrive parsed. An abort of
 * `signal` throws as it is; every other failure is an OAuthRequestError.
 */
export function oauthSender(network: McpNetwork, signal?: AbortSignal): OAuthSend {
  const fetcher = mcpFetch(network);
  const deadline = AbortSignal.timeout(OAUTH_REQUEST_MS);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  return async (url, init = {}) => {
    if (!checkMcpUrl(url, network, "oauth").ok) throw new OAuthRequestError("blocked");
    try {
      const response = await fetcher(url, { method: init.method ?? "GET", headers: init.headers, body: init.body, redirect: "manual", signal: combined });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        throw new OAuthRequestError("redirect");
      }
      if (init.discardBody) {
        await response.body?.cancel();
        return { status: response.status, headers: response.headers, body: undefined };
      }
      const text = await readCapped(response);
      if (text === null) throw new OAuthRequestError("unreachable");
      let body: unknown;
      try {
        body = text ? JSON.parse(text) : undefined;
      } catch {
        body = undefined;
      }
      return { status: response.status, headers: response.headers, body };
    } catch (error) {
      if (error instanceof OAuthRequestError) throw error;
      if (signal?.aborted) throw error;
      throw new OAuthRequestError(deadline.aborted ? "timeout" : isBlockedFailure(error) ? "blocked" : "unreachable");
    }
  };
}

const tokenResponseSchema = z.object({
  access_token: oauthToken,
  token_type: z.string().max(64).refine((value) => value.toLowerCase() === "bearer"),
  expires_in: z.coerce.number().positive().max(10 * 365 * 24 * 3600).optional(),
  refresh_token: oauthToken.optional(),
});

class OAuthGrantRejected extends McpAuthError {
  constructor() { super("sign-in"); }
}

/**
 * Asks the grant's token endpoint for tokens, sending the grant's resource so they are bound to it. Throws
 * OAuthRequestError when no answer came and McpAuthError("sign-in") when the endpoint refused or answered badly.
 */
export async function requestTokens(send: OAuthSend, grant: OAuthGrant, form: Record<string, string>): Promise<OAuthTokens> {
  const body = new URLSearchParams({ ...form, resource: grant.resource });
  const headers: Record<string, string> = { accept: "application/json", "content-type": "application/x-www-form-urlencoded" };
  const { clientId, clientSecret, authMethod } = grant.client;
  if (authMethod === "client_secret_basic") {
    headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret ?? "")}`).toString("base64")}`;
  } else {
    body.set("client_id", clientId);
    if (authMethod === "client_secret_post" && clientSecret) body.set("client_secret", clientSecret);
  }
  const response = await send(grant.tokenEndpoint, { method: "POST", headers, body: body.toString() });
  if (response.status === 429 || response.status >= 500) throw new OAuthRequestError("unreachable");
  if (response.status === 400 && z.object({ error: z.literal("invalid_grant") }).safeParse(response.body).success) {
    throw new OAuthGrantRejected();
  }
  const parsed = response.status === 200 ? tokenResponseSchema.safeParse(response.body) : null;
  if (!parsed?.success) throw new McpAuthError("sign-in");
  const { access_token, refresh_token, expires_in } = parsed.data;
  const now = Date.now();
  const lifetime = expires_in === undefined ? undefined : Math.floor(expires_in * 1000);
  return {
    grant,
    accessToken: access_token,
    ...(refresh_token ? { refreshToken: refresh_token } : {}),
    ...(lifetime === undefined ? {} : {
      expiresAt: now + lifetime,
      refreshAt: now + lifetime - Math.min(REFRESH_MARGIN_MS, Math.floor(lifetime / 2)),
    }),
  };
}

// ---- Refresh ----

const owned = (row: McpAuthRow) => and(eq(mcpServers.userId, row.userId), eq(mcpServers.id, row.id));
const sameConnection = (row: McpAuthTarget) => and(
  owned(row), eq(mcpServers.authKind, "oauth"), eq(mcpServers.revision, row.revision), eq(mcpServers.url, row.url),
);

function savedRow(row: McpAuthTarget): McpAuthTarget | null {
  const saved = getDb().select({ auth: mcpServers.auth }).from(mcpServers).where(sameConnection(row)).get();
  return saved ? { ...row, auth: saved.auth } : null;
}

// One refresh per server at a time, so an issuer that rotates refresh tokens sees each one used once. The map holds
// promises of nothing: a waiter reads the refreshed tokens back from SQLite, never from memory.
const globalRefresh = globalThis as typeof globalThis & { __orbitMcpRefresh?: Map<string, Promise<void>> };
const refreshing = globalRefresh.__orbitMcpRefresh ??= new Map();

function accessIsValid(tokens: OAuthTokens): boolean {
  return tokens.expiresAt === undefined || tokens.expiresAt > Date.now();
}

function needsRefresh(tokens: OAuthTokens): boolean {
  return !accessIsValid(tokens) || Boolean(tokens.refreshToken && tokens.refreshAt !== undefined && tokens.refreshAt <= Date.now());
}

function writeRefreshedTokens(row: McpAuthTarget, previous: OAuthTokens, tokens: OAuthTokens | undefined): void {
  getDb().transaction((tx) => {
    const current = tx.select({ auth: mcpServers.auth }).from(mcpServers).where(sameConnection(row)).get();
    const blob = current && openOAuth({ ...row, auth: current.auth });
    if (!blob?.tokens || blob.serverUrl !== row.url || blob.tokens.accessToken !== previous.accessToken
      || blob.tokens.refreshToken !== previous.refreshToken) return;
    tx.update(mcpServers).set({ auth: sealAuth(row.userId, row.id, { ...blob, tokens }) }).where(sameConnection(row)).run();
  }, { behavior: "immediate" });
}

async function refreshTokens(row: McpAuthTarget, network: McpNetwork): Promise<void> {
  const target = savedRow(row);
  const tokens = target && signedIn(target);
  if (!tokens) throw new McpAuthError("sign-in");
  if (!needsRefresh(tokens)) return;
  if (!tokens.refreshToken) throw new McpAuthError("sign-in");
  try {
    const next = await requestTokens(oauthSender(network), tokens.grant, { grant_type: "refresh_token", refresh_token: tokens.refreshToken });
    writeRefreshedTokens(row, tokens, { ...next, refreshToken: next.refreshToken ?? tokens.refreshToken });
  } catch (error) {
    if (error instanceof OAuthGrantRejected) writeRefreshedTokens(row, tokens, undefined);
    throw error;
  }
}

function waitForRefresh(flight: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return flight;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    void flight.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
  });
}

async function oauthAccessToken(row: McpAuthTarget, network: McpNetwork, signal?: AbortSignal): Promise<string> {
  const target = savedRow(row);
  const tokens = target && signedIn(target);
  if (!tokens) throw new McpAuthError("sign-in");
  if (!needsRefresh(tokens)) return tokens.accessToken;
  if (!checkMcpUrl(tokens.grant.tokenEndpoint, network, "oauth").ok) throw new OAuthRequestError("blocked");
  const key = `${row.userId}:${row.id}:${row.revision}`;
  let flight = refreshing.get(key);
  if (!flight) {
    flight = refreshTokens(row, network).finally(() => refreshing.delete(key));
    refreshing.set(key, flight);
  }
  let transientError: OAuthRequestError | undefined;
  try {
    await waitForRefresh(flight, signal);
  } catch (error) {
    if (!(error instanceof OAuthRequestError) || (error.code !== "timeout" && error.code !== "unreachable")) throw error;
    transientError = error;
  }
  signal?.throwIfAborted();
  const saved = savedRow(row);
  const current = saved && signedIn(saved);
  if (!current || !accessIsValid(current)) throw transientError ?? new McpAuthError("sign-in");
  return current.accessToken;
}
