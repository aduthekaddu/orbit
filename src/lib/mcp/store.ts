import { randomUUID } from "node:crypto";
import { and, asc, count, eq } from "drizzle-orm";
import { Redactor } from "../chat-errors";
import { getDb, type OrbitDb } from "../db";
import { mcpServers, mcpToolPermissions } from "../db/schema";
import { authReady, authSecrets, sealAuth } from "./auth";
import { expireCalls, stopCallsForFailedCheck } from "./calls";
import { assignAliases, carryOverModes, catalogContainsCredential, diffCatalogs, parsePinned, parseStoredCatalog } from "./definitions";
import { checkMcpUrl, type McpNetwork, type McpUrlCheck } from "./policy";
import {
  MCP_ERROR_TEXT, MCP_LIMITS,
  type McpAuthKind, type McpCandidateView, type McpCatalogState, type McpErrorCode, type McpPinnedTool,
  type McpServerView, type McpToolDefinition, type McpToolMode,
} from "./types";

// Owner-scoped storage for MCP servers and their per-tool choices. Every read and write filters by the owner.
// Catalog state: `new` → `ready` only through approval; `ready` → `changed` when a fresh list differs from the
// pin, latched until the next approval. Replacing the URL or auth starts over at `new` with a new revision.
// Each write that stops pending calls runs its sweep in the same transaction. No function here touches the network.

type ServerRow = typeof mcpServers.$inferSelect;

export type McpCatalog = { tools: McpToolDefinition[]; hash: string };

export type McpServerRecord = {
  id: string;
  userId: string;
  label: string;
  url: string;
  authKind: McpAuthKind;
  auth: string | null;
  revision: number;
  catalogState: McpCatalogState;
  candidate: McpCatalog | null;
  pin: { tools: McpPinnedTool[]; hash: string } | null;
  lastCheckedAt: Date | null;
  lastOkAt: Date | null;
  errorCode: McpErrorCode | null;
  createdAt: Date;
  updatedAt: Date;
};

export type StoredMode = Exclude<McpToolMode, "ask">;

function recordOf(row: ServerRow): McpServerRecord {
  const credentials = authSecrets(row);
  const candidate = row.candidateHash && row.candidateDefinitions ? { tools: parseStoredCatalog(row.candidateDefinitions), hash: row.candidateHash } : null;
  const pin = row.approvedHash && row.approvedDefinitions ? { tools: parsePinned(row.approvedDefinitions), hash: row.approvedHash } : null;
  return {
    id: row.id,
    userId: row.userId,
    label: new Redactor(null, ...credentials.map((apiKey) => ({ apiKey }))).diagnostic(row.label),
    url: row.url,
    authKind: row.authKind,
    auth: row.auth,
    revision: row.revision,
    catalogState: row.catalogState,
    candidate: candidate && !catalogContainsCredential(candidate.tools, credentials) ? candidate : null,
    pin: pin && !catalogContainsCredential(pin.tools, credentials) ? pin : null,
    lastCheckedAt: row.lastCheckedAt,
    lastOkAt: row.lastOkAt,
    errorCode: row.errorCode as McpErrorCode | null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const owned = (userId: string, id: string) => and(eq(mcpServers.userId, userId), eq(mcpServers.id, id));

export function getServer(userId: string, id: string): McpServerRecord | null {
  const row = getDb().select().from(mcpServers).where(owned(userId, id)).get();
  return row ? recordOf(row) : null;
}

export function listServers(userId: string): McpServerRecord[] {
  return getDb().select().from(mcpServers).where(eq(mcpServers.userId, userId)).orderBy(asc(mcpServers.createdAt), asc(mcpServers.id)).all().map(recordOf);
}

export function toolModes(userId: string, serverId: string): Map<string, StoredMode> {
  const rows = getDb().select({ toolName: mcpToolPermissions.toolName, mode: mcpToolPermissions.mode }).from(mcpToolPermissions)
    .where(and(eq(mcpToolPermissions.userId, userId), eq(mcpToolPermissions.serverId, serverId))).all();
  return new Map(rows.map((row) => [row.toolName, row.mode]));
}

export function candidateView(record: McpServerRecord, candidate: McpCatalog): McpCandidateView {
  return { candidateHash: candidate.hash, revision: record.revision, tools: candidate.tools, diff: diffCatalogs(record.pin?.tools ?? null, candidate.tools) };
}

export function serverView(record: McpServerRecord, modes = toolModes(record.userId, record.id)): McpServerView {
  return {
    id: record.id,
    label: record.label,
    url: record.url,
    origin: new URL(record.url).origin,
    authKind: record.authKind,
    authSet: record.authKind !== "none" && authReady(record),
    revision: record.revision,
    catalogState: record.catalogState,
    approvedHash: record.pin?.hash ?? null,
    lastCheckedAt: record.lastCheckedAt?.toISOString() ?? null,
    lastOkAt: record.lastOkAt?.toISOString() ?? null,
    error: record.errorCode ? MCP_ERROR_TEXT[record.errorCode] : null,
    tools: (record.pin?.tools ?? []).map((tool) => ({ ...tool, mode: modes.get(tool.name) ?? "ask" })),
    candidate: record.candidate ? candidateView(record, record.candidate) : null,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export function listServerViews(userId: string): McpServerView[] {
  return listServers(userId).map((record) => serverView(record));
}

export type ServerInput = { label: string; url: string; authKind: McpAuthKind; bearerToken?: string };

export type SaveRefusal =
  | { ok: false; reason: "not-found" }
  | { ok: false; reason: "limit" }
  | { ok: false; reason: "invalid"; error: string };

const BEARER_REQUIRED = "Enter the bearer token.";
const BEARER_UNUSED = "Only bearer auth takes a token.";
const LABEL_CREDENTIAL = "Remove the token from the label.";

function labelHoldsCredential(label: string, credentials: readonly string[]): boolean {
  return new Redactor(null, ...credentials.map((apiKey) => ({ apiKey }))).diagnostic(label, [], []) !== label;
}

function checkAuth(input: { label: string; authKind: McpAuthKind; bearerToken?: string }): string | null {
  if (input.authKind === "bearer" && !input.bearerToken) return BEARER_REQUIRED;
  if (input.authKind !== "bearer" && input.bearerToken !== undefined) return BEARER_UNUSED;
  if (input.bearerToken && labelHoldsCredential(input.label, [input.bearerToken])) return LABEL_CREDENTIAL;
  return null;
}

function sealedFor(userId: string, id: string, input: { authKind: McpAuthKind; bearerToken?: string }): string | null {
  return input.authKind === "bearer" && input.bearerToken ? sealAuth(userId, id, { bearer: input.bearerToken }) : null;
}

export function createServer(userId: string, network: McpNetwork, input: ServerInput): { ok: true; server: McpServerView } | SaveRefusal {
  const url: McpUrlCheck = checkMcpUrl(input.url, network, input.authKind);
  if (!url.ok) return { ok: false, reason: "invalid", error: url.error };
  const authError = checkAuth(input);
  if (authError) return { ok: false, reason: "invalid", error: authError };
  const id = randomUUID();
  const auth = sealedFor(userId, id, input);
  const now = new Date();
  const db = getDb();
  const created = db.transaction((tx) => {
    const servers = tx.select({ count: count() }).from(mcpServers).where(eq(mcpServers.userId, userId)).get()?.count ?? 0;
    if (servers >= MCP_LIMITS.servers) return false;
    tx.insert(mcpServers).values({ id, userId, label: input.label, url: url.url, authKind: input.authKind, auth, createdAt: now, updatedAt: now }).run();
    return true;
  });
  if (!created) return { ok: false, reason: "limit" };
  return { ok: true, server: serverView(getServer(userId, id)!) };
}

export type ServerPatch = { label?: string; url?: string; authKind?: McpAuthKind; bearerToken?: string };

/**
 * Renames the server, or replaces its URL or auth. A replacement takes a new revision, clears the pin, the tested
 * list and every choice, and expires the server's unsent calls. A new token is never optional: the old credential
 * does not carry over to a replacement.
 */
export function updateServer(userId: string, id: string, network: McpNetwork, patch: ServerPatch): { ok: true; server: McpServerView } | SaveRefusal {
  const record = getServer(userId, id);
  if (!record) return { ok: false, reason: "not-found" };
  const label = patch.label ?? record.label;
  const authKind = patch.authKind ?? record.authKind;
  let url = record.url;
  if (patch.url !== undefined) {
    const checked = checkMcpUrl(patch.url, network, authKind);
    if (!checked.ok) return { ok: false, reason: "invalid", error: checked.error };
    url = checked.url;
  }
  const replaces = url !== record.url || authKind !== record.authKind || patch.bearerToken !== undefined;
  if (replaces) {
    const checked = checkMcpUrl(url, network, authKind);
    if (!checked.ok) return { ok: false, reason: "invalid", error: checked.error };
    const authError = checkAuth({ label, authKind, bearerToken: patch.bearerToken });
    if (authError) return { ok: false, reason: "invalid", error: authError };
  } else if (patch.label !== undefined && labelHoldsCredential(label, authSecrets(record))) {
    return { ok: false, reason: "invalid", error: LABEL_CREDENTIAL };
  }
  const now = new Date();
  const db = getDb();
  const updated = db.transaction((tx) => {
    const current = tx.select({ revision: mcpServers.revision }).from(mcpServers).where(owned(userId, id)).get();
    if (!current) return false;
    if (!replaces) {
      tx.update(mcpServers).set({ label, updatedAt: now }).where(owned(userId, id)).run();
      return true;
    }
    tx.update(mcpServers).set({
      label, url, authKind, auth: sealedFor(userId, id, { authKind, bearerToken: patch.bearerToken }),
      oauthStateHash: null, oauthStateExpiresAt: null, updatedAt: now,
    }).where(owned(userId, id)).run();
    resetServerReview(tx, { userId, id, revision: current.revision }, now);
    return true;
  });
  if (!updated) return { ok: false, reason: "not-found" };
  return { ok: true, server: serverView(getServer(userId, id)!) };
}

/** Removes the server, its credential and its choices. Its unsent calls expire; their rows stay with their chats. */
export function deleteServer(userId: string, id: string): boolean {
  const now = new Date();
  return getDb().transaction((tx) => {
    if (!tx.select({ id: mcpServers.id }).from(mcpServers).where(owned(userId, id)).get()) return false;
    expireCalls({ by: "server", userId, serverId: id }, "disconnected", tx, now);
    tx.delete(mcpServers).where(owned(userId, id)).run();
    return true;
  });
}

type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

export function resetServerReview(tx: Tx, { userId, id, revision }: { userId: string; id: string; revision: number }, now: Date) {
  tx.update(mcpServers).set({
    revision: revision + 1, catalogState: "new",
    candidateDefinitions: null, candidateHash: null, approvedDefinitions: null, approvedHash: null,
    lastCheckedAt: null, lastOkAt: null, errorCode: null, updatedAt: now,
  }).where(owned(userId, id)).run();
  tx.delete(mcpToolPermissions).where(and(eq(mcpToolPermissions.userId, userId), eq(mcpToolPermissions.serverId, id))).run();
  expireCalls({ by: "server", userId, serverId: id }, "connection-changed", tx, now);
}

// A list that differs from the pin hides the server until the next approval, and stops its unsent calls.
function storeCandidate(tx: Tx, record: McpServerRecord, catalog: McpCatalog, now: Date) {
  const drifted = record.catalogState === "ready" && record.pin !== null && record.pin.hash !== catalog.hash;
  tx.update(mcpServers).set({
    candidateDefinitions: JSON.stringify(catalog.tools), candidateHash: catalog.hash,
    lastCheckedAt: now, lastOkAt: now, errorCode: null, updatedAt: now,
    ...(drifted ? { catalogState: "changed" as const } : {}),
  }).where(owned(record.userId, record.id)).run();
  if (drifted) expireCalls({ by: "server", userId: record.userId, serverId: record.id }, "catalog-changed", tx, now);
}

export type DiscoveryWrite = { kind: "recorded"; server: McpServerRecord } | { kind: "invalid" } | { kind: "stale" } | { kind: "missing" };

function storeFailedCheck(tx: Tx, userId: string, id: string, code: McpErrorCode, now: Date) {
  tx.update(mcpServers).set({ lastCheckedAt: now, errorCode: code, updatedAt: now }).where(owned(userId, id)).run();
  stopCallsForFailedCheck(userId, id, code, tx, now);
}

/**
 * Saves what a connection test saw, unless the server was replaced or removed while it ran. A list is kept as the
 * candidate for review; a failure keeps the fixed error code.
 */
export function recordDiscovery(
  userId: string, id: string, revision: number,
  outcome: { ok: true; catalog: McpCatalog } | { ok: false; code: McpErrorCode },
  now = new Date(),
): DiscoveryWrite {
  return getDb().transaction((tx): DiscoveryWrite => {
    const row = tx.select().from(mcpServers).where(owned(userId, id)).get();
    if (!row) return { kind: "missing" };
    if (row.revision !== revision) return { kind: "stale" };
    const record = recordOf(row);
    if (outcome.ok) {
      if (catalogContainsCredential(outcome.catalog.tools, authSecrets(row))) {
        storeFailedCheck(tx, userId, id, "invalid", now);
        return { kind: "invalid" };
      }
      storeCandidate(tx, record, outcome.catalog, now);
    } else {
      storeFailedCheck(tx, userId, id, outcome.code, now);
    }
    return { kind: "recorded", server: recordOf(tx.select().from(mcpServers).where(owned(userId, id)).get()!) };
  });
}

export type Approval =
  | { kind: "approved"; server: McpServerView }
  | { kind: "conflict"; candidate: McpCandidateView }
  | { kind: "invalid" }
  | { kind: "stale" }
  | { kind: "missing" };

/**
 * Publishes `fresh`, a list just taken on the same connection revision, as the pin when it matches what the user
 * reviewed. Otherwise it keeps `fresh` as the candidate and answers the conflict with its diff. Reapproval keeps
 * identical choices, keeps Off on a changed tool, returns a changed Always to Ask and drops removed tools.
 */
export function approveCatalog(
  userId: string, id: string, listedAt: number, reviewed: { candidateHash: string; revision: number }, fresh: McpCatalog,
  now = new Date(),
): Approval {
  return getDb().transaction((tx): Approval => {
    const row = tx.select().from(mcpServers).where(owned(userId, id)).get();
    if (!row) return { kind: "missing" };
    if (row.revision !== listedAt) return { kind: "stale" };
    if (catalogContainsCredential(fresh.tools, authSecrets(row))) {
      storeFailedCheck(tx, userId, id, "invalid", now);
      return { kind: "invalid" };
    }
    const record = recordOf(row);
    storeCandidate(tx, record, fresh, now);
    const current = recordOf(tx.select().from(mcpServers).where(owned(userId, id)).get()!);
    if (reviewed.revision !== current.revision || reviewed.candidateHash !== fresh.hash) {
      return { kind: "conflict", candidate: candidateView(current, fresh) };
    }
    const previous = current.pin?.tools ?? [];
    const pinned = assignAliases(id, fresh.tools, previous);
    const modes = carryOverModes(previous, fresh.tools, toolModes(userId, id));
    tx.delete(mcpToolPermissions).where(and(eq(mcpToolPermissions.userId, userId), eq(mcpToolPermissions.serverId, id))).run();
    for (const [toolName, mode] of modes) {
      tx.insert(mcpToolPermissions).values({ userId, serverId: id, toolName, mode, updatedAt: now }).run();
    }
    if (current.pin?.hash !== fresh.hash) expireCalls({ by: "server", userId, serverId: id }, "catalog-changed", tx, now);
    tx.update(mcpServers).set({
      approvedDefinitions: JSON.stringify(pinned), approvedHash: fresh.hash, catalogState: "ready", updatedAt: now,
    }).where(owned(userId, id)).run();
    return { kind: "approved", server: serverView(recordOf(tx.select().from(mcpServers).where(owned(userId, id)).get()!)) };
  });
}

/** Marks a ready server Changed after a turn saw a list that differs from its pin, and stops its unsent calls. */
export function markChanged(userId: string, id: string, revision: number, approvedHash: string, now = new Date()): boolean {
  return getDb().transaction((tx) => {
    const row = tx.select({ revision: mcpServers.revision, state: mcpServers.catalogState, hash: mcpServers.approvedHash })
      .from(mcpServers).where(owned(userId, id)).get();
    if (!row || row.revision !== revision || row.hash !== approvedHash || row.state !== "ready") return false;
    tx.update(mcpServers).set({ catalogState: "changed", updatedAt: now }).where(owned(userId, id)).run();
    expireCalls({ by: "server", userId, serverId: id }, "catalog-changed", tx, now);
    return true;
  });
}

export type ModeWrite = { kind: "saved"; server: McpServerView } | { kind: "stale" } | { kind: "missing" };

/**
 * Sets Off, Ask or Always for a pinned tool. A change of mode expires that tool's unsent calls in the same
 * transaction, so an Ask card or an Always call from before the change never sends.
 */
export function setToolMode(userId: string, id: string, reviewed: { toolName: string; mode: McpToolMode; approvedHash: string; revision: number }, now = new Date()): ModeWrite {
  const { toolName, mode, approvedHash, revision } = reviewed;
  return getDb().transaction((tx): ModeWrite => {
    const row = tx.select().from(mcpServers).where(owned(userId, id)).get();
    if (!row) return { kind: "missing" };
    const record = recordOf(row);
    if (record.revision !== revision || record.catalogState !== "ready" || record.pin?.hash !== approvedHash) return { kind: "stale" };
    if (!record.pin?.tools.some((tool) => tool.name === toolName)) return { kind: "missing" };
    const key = and(eq(mcpToolPermissions.userId, userId), eq(mcpToolPermissions.serverId, id), eq(mcpToolPermissions.toolName, toolName));
    const before = tx.select({ mode: mcpToolPermissions.mode }).from(mcpToolPermissions).where(key).get()?.mode ?? "ask";
    if (before !== mode) {
      if (mode === "ask") tx.delete(mcpToolPermissions).where(key).run();
      else {
        tx.insert(mcpToolPermissions).values({ userId, serverId: id, toolName, mode, updatedAt: now })
          .onConflictDoUpdate({ target: [mcpToolPermissions.userId, mcpToolPermissions.serverId, mcpToolPermissions.toolName], set: { mode, updatedAt: now } }).run();
      }
      expireCalls({ by: "tool", userId, serverId: id, toolName }, "permission-changed", tx, now);
      tx.update(mcpServers).set({ updatedAt: now }).where(owned(userId, id)).run();
    }
    return { kind: "saved", server: serverView(recordOf(tx.select().from(mcpServers).where(owned(userId, id)).get()!)) };
  });
}

export type TurnServer = McpServerRecord & { pin: NonNullable<McpServerRecord["pin"]>; modes: Map<string, StoredMode> };

/** The owner's reviewed servers with their choices, for building one turn's tools. Reads SQLite only. */
export function readyServers(userId: string): TurnServer[] {
  return listServers(userId).flatMap((record) => record.catalogState === "ready" && record.pin
    ? [{ ...record, pin: record.pin, modes: toolModes(userId, record.id) }]
    : []);
}

/** The owner's readable MCP credentials, for the Redactor. Nothing else may hold them. */
export function mcpRedactionSecrets(userId: string, db: Pick<OrbitDb, "select"> = getDb()): string[] {
  const rows = db.select({ id: mcpServers.id, userId: mcpServers.userId, authKind: mcpServers.authKind, auth: mcpServers.auth })
    .from(mcpServers).where(eq(mcpServers.userId, userId)).all();
  return rows.flatMap((row) => authSecrets(row));
}
