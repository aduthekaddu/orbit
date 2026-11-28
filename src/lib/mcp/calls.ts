import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, ne, type SQL } from "drizzle-orm";
import { getDb, type OrbitDb } from "../db";
import { chats, instanceSettings, mcpCalls, mcpServers, mcpToolPermissions, messages, user } from "../db/schema";
import { parseHostingMode, type Role } from "../policy";
import { authReady } from "./auth";
import { checkMcpUrl, mcpNetworkFor, type McpNetwork } from "./policy";
import {
  MCP_EXPIRED_REASONS, MCP_NOT_SENT_REASONS, mcpCallText,
  type McpCallState, type McpCallStatus, type McpCallView, type McpErrorCode, type McpExpiredReason, type McpHints, type McpNotSentReason,
} from "./types";

// The one place a call's status moves. Ask starts `waiting`, Always starts `allowed`. A decision moves `waiting`;
// the claim at the HTTP send boundary moves `allowed` to `dispatching`; only a dispatched call can succeed, fail or
// become unknown. Every other status is terminal. Writes go through `transition` or a sweep built from it.

type StopEvent =
  | { type: "expire"; reason: McpExpiredReason }
  | { type: "check-failed"; code: McpErrorCode };

export type McpCallEvent = StopEvent
  | { type: "allow" }
  | { type: "deny" }
  | { type: "claim"; bootId: string }
  | { type: "not-sent"; reason: McpNotSentReason }
  | { type: "finish"; isError: boolean }
  | { type: "lose" };

/** The next state, or null when the event cannot happen in this state. */
export function transition(state: McpCallState, event: McpCallEvent): McpCallState | null {
  if (event.type === "expire" || event.type === "check-failed") {
    return state.status === "waiting" || state.status === "allowed" ? stopResult(event) : null;
  }
  switch (state.status) {
    case "waiting":
      if (event.type === "allow") return { status: "allowed" };
      if (event.type === "deny") return { status: "denied" };
      return null;
    case "allowed":
      if (event.type === "claim") return { status: "dispatching", claimedBy: event.bootId };
      if (event.type === "not-sent") return { status: "not-sent", reason: event.reason };
      return null;
    case "dispatching":
      if (event.type === "finish") return { status: event.isError ? "failed" : "succeeded" };
      if (event.type === "lose") return { status: "unknown" };
      return null;
    case "succeeded":
    case "failed":
    case "denied":
    case "expired":
    case "not-sent":
    case "unknown":
      return null;
  }
}

const SAMPLES: McpCallState[] = [
  { status: "waiting" }, { status: "allowed" }, { status: "dispatching", claimedBy: "sample" }, { status: "succeeded" },
  { status: "failed" }, { status: "denied" }, { status: "expired", reason: "skipped" }, { status: "not-sent", reason: "invalid" },
  { status: "unknown" },
];

/** Statuses a sweep may expire: the ones nothing has sent yet. Derived from `transition`, so the two cannot disagree. */
export const UNDISPATCHED: readonly McpCallStatus[] = SAMPLES
  .filter((state) => transition(state, { type: "expire", reason: "skipped" }) !== null)
  .map((state) => state.status);

const EVENTS: McpCallEvent[] = [
  { type: "allow" }, { type: "deny" }, { type: "claim", bootId: "sample" }, { type: "expire", reason: "skipped" },
  { type: "check-failed", code: "unreachable" },
  { type: "not-sent", reason: "invalid" }, { type: "finish", isError: false }, { type: "lose" },
];

/** True when no event can move the state again. */
export function isTerminal(state: McpCallState): boolean {
  return EVENTS.every((event) => transition(state, event) === null);
}

const globalBoot = globalThis as typeof globalThis & { __orbitMcpBootId?: string };
/** This process's claim id. A `dispatching` row claimed by another id was left by a process that stopped. */
export const MCP_BOOT_ID = globalBoot.__orbitMcpBootId ??= randomUUID();

/** One stored call. Only this module and its callers' reads see the raw row; the chat shows `callView`. */
export type CallRow = typeof mcpCalls.$inferSelect;
type StateRow = Pick<CallRow, "status" | "reason" | "claimedBy">;

/** Parses a stored row's status. A claim another process left reads as `unknown`, because it may have been sent. */
export function callStateOf(row: StateRow, bootId = MCP_BOOT_ID): McpCallState {
  const reason = row.reason;
  switch (row.status) {
    case "expired":
      if (!(MCP_EXPIRED_REASONS as readonly string[]).includes(reason ?? "")) break;
      return { status: "expired", reason: reason as McpExpiredReason };
    case "not-sent":
      if (!(MCP_NOT_SENT_REASONS as readonly string[]).includes(reason ?? "")) break;
      return { status: "not-sent", reason: reason as McpNotSentReason };
    case "dispatching":
      if (!row.claimedBy) break;
      return row.claimedBy === bootId ? { status: "dispatching", claimedBy: row.claimedBy } : { status: "unknown" };
    case "waiting":
    case "allowed":
    case "succeeded":
    case "failed":
    case "denied":
    case "unknown":
      return { status: row.status };
  }
  throw new Error("A stored MCP call has an invalid status.");
}

/** The columns a state writes. */
export function stateColumns(state: McpCallState): Pick<typeof mcpCalls.$inferInsert, "status" | "reason" | "claimedBy"> {
  return {
    status: state.status,
    reason: state.status === "expired" || state.status === "not-sent" ? state.reason : null,
    ...(state.status === "dispatching" ? { claimedBy: state.claimedBy } : {}),
  };
}

/** Which undispatched calls a setting change stops. Every scope is owner-bound. */
export type CallSweep =
  | { by: "server"; userId: string; serverId: string }
  | { by: "tool"; userId: string; serverId: string; toolName: string }
  | { by: "chat-server"; userId: string; chatId: string; serverId: string }
  | { by: "reply"; userId: string; chatId: string; replyId: string }
  /** Every reply in the chat except the one a turn continues. */
  | { by: "chat"; userId: string; chatId: string; except: string | null };

function sweepWhere(sweep: CallSweep): SQL {
  const owner = eq(mcpCalls.userId, sweep.userId);
  const pending = inArray(mcpCalls.status, [...UNDISPATCHED]);
  switch (sweep.by) {
    case "server":
      return and(owner, eq(mcpCalls.serverId, sweep.serverId), pending)!;
    case "tool":
      return and(owner, eq(mcpCalls.serverId, sweep.serverId), eq(mcpCalls.toolName, sweep.toolName), pending)!;
    case "chat-server":
      return and(owner, eq(mcpCalls.chatId, sweep.chatId), eq(mcpCalls.serverId, sweep.serverId), pending)!;
    case "reply":
      return and(owner, eq(mcpCalls.chatId, sweep.chatId), eq(mcpCalls.replyId, sweep.replyId), pending)!;
    case "chat":
      return and(owner, eq(mcpCalls.chatId, sweep.chatId), pending, sweep.except === null ? undefined : ne(mcpCalls.replyId, sweep.except))!;
  }
}

type Db = Pick<OrbitDb, "select" | "update">;
type StoppedState = Extract<McpCallState, { status: "expired" | "not-sent" }>;

const expireEvent = (reason: McpExpiredReason): StopEvent => ({ type: "expire", reason });

function stopResult(event: StopEvent): StoppedState {
  if (event.type === "expire") return { status: "expired", reason: event.reason };
  if (event.code === "sign-in") return { status: "expired", reason: "sign-in" };
  if (event.code === "blocked") return { status: "expired", reason: "policy" };
  return { status: "not-sent", reason: "unreachable" };
}

function stopCalls(sweep: CallSweep, event: StopEvent, db: Pick<OrbitDb, "update">, now: Date): number {
  const next = transition({ status: "waiting" }, event);
  if (!next) throw new Error("An undispatched MCP call could not be stopped.");
  return db.update(mcpCalls).set({ ...stateColumns(next), updatedAt: now }).where(sweepWhere(sweep)).run().changes;
}

/**
 * Expires every waiting or allowed call in the sweep and returns how many it stopped. Call it inside the
 * transaction of the setting write that causes it, so no dispatch claim can land between the two.
 */
export function expireCalls(sweep: CallSweep, reason: McpExpiredReason, db: Pick<OrbitDb, "update"> = getDb(), now = new Date()): number {
  return stopCalls(sweep, expireEvent(reason), db, now);
}

export function stopCallsForFailedCheck(userId: string, serverId: string, code: McpErrorCode, db: Pick<OrbitDb, "update">, now: Date): number {
  return stopCalls({ by: "server", userId, serverId }, { type: "check-failed", code }, db, now);
}

/** The network a viewer with this role may reach under the hosting mode saved now. */
function currentNetwork(db: Pick<OrbitDb, "select">, role: Role): McpNetwork {
  const row = db.select({ hostingMode: instanceSettings.hostingMode, signupMode: instanceSettings.signupMode })
    .from(instanceSettings).where(eq(instanceSettings.id, 1)).get();
  return mcpNetworkFor(parseHostingMode(row?.hostingMode ?? "personal", row?.signupMode ?? "invite"), role);
}

/** The network the owner's MCP requests may reach now, or null when the account is gone. */
export function ownerNetwork(userId: string, db: Pick<OrbitDb, "select"> = getDb()): McpNetwork | null {
  const owner = db.select({ role: user.role }).from(user).where(eq(user.id, userId)).get();
  return owner ? currentNetwork(db, owner.role) : null;
}

function disabledList(raw: string): string[] {
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Why a call may no longer be sent, read from the saved state now, or null when it still may: the owner and chat
 * exist and its reply is on the chat's active path, the server keeps the same connection revision and reviewed list,
 * the tool's mode is still the one the call was made under, the chat's switch is on, the current hosting policy and
 * the owner's role allow the URL, and the server is signed in. A prior snapshot or an earlier Allow is not enough.
 */
function liveRefusal(row: CallRow, db: Pick<OrbitDb, "select">): StopEvent | null {
  const owner = db.select({ role: user.role }).from(user).where(eq(user.id, row.userId)).get();
  const chat = db.select({ headId: chats.headId, disabledTools: chats.disabledTools }).from(chats)
    .where(and(eq(chats.id, row.chatId), eq(chats.userId, row.userId))).get();
  if (!owner || !chat) return expireEvent("skipped");
  // A reply being streamed is not saved yet, so its prompt is the head; a continued reply is the head itself.
  const onPath = chat.headId === row.replyId || (chat.headId === row.submissionId &&
    !db.select({ id: messages.id }).from(messages).where(and(eq(messages.id, row.replyId), eq(messages.chatId, row.chatId))).get());
  if (!onPath) return expireEvent("skipped");
  const server = db.select().from(mcpServers).where(and(eq(mcpServers.id, row.serverId), eq(mcpServers.userId, row.userId))).get();
  if (!server) return expireEvent("disconnected");
  if (server.revision !== row.serverRevision) return expireEvent("connection-changed");
  if (server.catalogState !== "ready" || server.approvedHash !== row.approvedHash) return expireEvent("catalog-changed");
  if (server.errorCode) return { type: "check-failed", code: server.errorCode as McpErrorCode };
  const mode = db.select({ mode: mcpToolPermissions.mode }).from(mcpToolPermissions).where(and(
    eq(mcpToolPermissions.userId, row.userId), eq(mcpToolPermissions.serverId, row.serverId), eq(mcpToolPermissions.toolName, row.toolName),
  )).get()?.mode ?? "ask";
  if (mode !== row.mode) return expireEvent("permission-changed");
  if (disabledList(chat.disabledTools).includes(`mcp:${row.serverId}`)) return expireEvent("turned-off");
  if (!checkMcpUrl(server.url, currentNetwork(db, owner.role), server.authKind).ok) return expireEvent("policy");
  if (!authReady(server)) return expireEvent("sign-in");
  return null;
}

const byKey = (key: Pick<CallRow, "userId" | "chatId" | "replyId" | "toolCallId">) => and(
  eq(mcpCalls.userId, key.userId), eq(mcpCalls.chatId, key.chatId), eq(mcpCalls.replyId, key.replyId), eq(mcpCalls.toolCallId, key.toolCallId),
);
const byId = (userId: string, id: string) => and(eq(mcpCalls.id, id), eq(mcpCalls.userId, userId));

// Writes `next` only if the row still holds `from`, so a concurrent writer never loses its move.
function move(tx: Db, row: CallRow, from: McpCallState, next: McpCallState, now: Date, extra: Partial<CallRow> = {}): CallRow {
  const changed = tx.update(mcpCalls).set({ ...stateColumns(next), ...extra, updatedAt: now })
    .where(and(byId(row.userId, row.id), eq(mcpCalls.status, from.status))).run().changes;
  if (changed !== 1) throw new Error("An MCP call changed inside its own transaction.");
  return tx.select().from(mcpCalls).where(byId(row.userId, row.id)).get()!;
}

// A claim another process left is written as unknown the first time a writer reads it.
function settleClaim(tx: Db, row: CallRow, bootId: string, now: Date): CallRow {
  if (row.status !== "dispatching" || row.claimedBy === bootId) return row;
  return move(tx, row, { status: "dispatching", claimedBy: row.claimedBy ?? "" }, { status: "unknown" }, now);
}

function refuseStale(tx: Db, row: CallRow, now: Date): CallRow {
  const state = callStateOf(row);
  if (state.status !== "waiting" && state.status !== "allowed") return row;
  const refusal = liveRefusal(row, tx);
  if (!refusal) return row;
  const next = transition(state, refusal);
  if (!next) throw new Error("An undispatched MCP call could not be stopped.");
  return move(tx, row, state, next, now);
}

export type NewCall = Pick<CallRow,
  "id" | "userId" | "chatId" | "replyId" | "toolCallId" | "submissionId" | "serverId" | "serverRevision" | "approvedHash"
  | "toolName" | "alias" | "mode" | "args" | "display"> & { regenerationId?: string };

/**
 * Records a call a reply proposed: an Ask call `waiting` for its answer, an Always call `allowed`. A second record
 * of the same tool call keeps the first row. A call whose server, tool mode or chat changed already is expired.
 */
export function recordCall(call: NewCall, now = new Date()): CallRow {
  const initial: McpCallState = call.mode === "ask" ? { status: "waiting" } : { status: "allowed" };
  return getDb().transaction((tx) => {
    tx.insert(mcpCalls).values({ ...call, ...stateColumns(initial), createdAt: now, updatedAt: now }).onConflictDoNothing().run();
    const row = tx.select().from(mcpCalls).where(byKey(call)).get();
    if (!row) throw new Error("The MCP call row is missing inside its own write.");
    return refuseStale(tx, settleClaim(tx, row, MCP_BOOT_ID, now), now);
  }, { behavior: "immediate" });
}

/** The owner's call for this reply's tool call, if one was recorded. */
export function findCall(key: Pick<CallRow, "userId" | "chatId" | "replyId" | "toolCallId">): CallRow | null {
  return getDb().select().from(mcpCalls).where(byKey(key)).get() ?? null;
}

/** Re-reads the owner's call and expires it if its saved state no longer allows it. Null when it is gone. */
export function refreshCall(userId: string, id: string, now = new Date()): CallRow | null {
  return getDb().transaction((tx) => {
    const found = tx.select().from(mcpCalls).where(byId(userId, id)).get();
    return found ? refuseStale(tx, settleClaim(tx, found, MCP_BOOT_ID, now), now) : null;
  }, { behavior: "immediate" });
}

export type Claim = { claimed: true } | { claimed: false; state: McpCallState | null };

/**
 * Claims an allowed call for dispatch at the moment its `tools/call` request is about to leave Orbit. It re-reads
 * the saved state in the same transaction: a call that is no longer eligible expires instead. Only a call this
 * transaction moved from `allowed` to `dispatching` is claimed, so two claims of one call give one dispatch.
 */
export function claimCall(userId: string, id: string, bootId = MCP_BOOT_ID, now = new Date()): Claim {
  return getDb().transaction((tx): Claim => {
    const found = tx.select().from(mcpCalls).where(byId(userId, id)).get();
    if (!found) return { claimed: false, state: null };
    const row = refuseStale(tx, settleClaim(tx, found, bootId, now), now);
    const state = callStateOf(row, bootId);
    if (state.status !== "allowed") return { claimed: false, state };
    move(tx, row, state, transition(state, { type: "claim", bootId })!, now);
    return { claimed: true };
  }, { behavior: "immediate" });
}

/** Applies one event to the owner's call when it can happen now. Returns the row as it is after. */
export function settleCall(userId: string, id: string, event: McpCallEvent, outcome?: string, now = new Date()): CallRow | null {
  return getDb().transaction((tx) => {
    const found = tx.select().from(mcpCalls).where(byId(userId, id)).get();
    if (!found) return null;
    const row = settleClaim(tx, found, MCP_BOOT_ID, now);
    const state = callStateOf(row);
    const next = transition(state, event);
    return next ? move(tx, row, state, next, now, outcome === undefined ? {} : { outcome }) : row;
  }, { behavior: "immediate" });
}

export type Decision =
  | { kind: "missing" }
  /** The answer was recorded now, or the same answer was recorded before. */
  | { kind: "recorded"; row: CallRow }
  /** The call was answered the other way, or nothing can answer it any more. */
  | { kind: "refused"; row: CallRow; conflict: boolean };

/**
 * Records the owner's answer to a waiting Ask call with one compare-and-set. The first answer wins; the same answer
 * again reads the stored outcome; the opposite answer, or an answer to a call that expired, is refused. A call
 * whose reply left the chat's active path, or whose saved state no longer allows it, expires instead. An answer
 * records consent only: nothing here sends the call.
 */
export function decideCall(userId: string, id: string, approved: boolean, now = new Date()): Decision {
  return getDb().transaction((tx): Decision => {
    const found = tx.select().from(mcpCalls).where(byId(userId, id)).get();
    if (!found || found.mode !== "ask") return { kind: "missing" };
    const row = refuseStale(tx, settleClaim(tx, found, MCP_BOOT_ID, now), now);
    const state = callStateOf(row);
    if (state.status === "waiting") {
      const next = transition(state, approved ? { type: "allow" } : { type: "deny" })!;
      return { kind: "recorded", row: move(tx, row, state, next, now, { decidedAt: now }) };
    }
    const answer = row.decidedAt === null ? null : state.status !== "denied";
    if (answer === approved) return { kind: "recorded", row };
    return { kind: "refused", row, conflict: answer !== null };
  }, { behavior: "immediate" });
}

/** Writes `unknown` for every claim another process left in this chat. */
export function settleAbandoned(userId: string, chatId: string, bootId = MCP_BOOT_ID, now = new Date()): number {
  return getDb().update(mcpCalls).set({ ...stateColumns({ status: "unknown" }), updatedAt: now })
    .where(and(eq(mcpCalls.userId, userId), eq(mcpCalls.chatId, chatId), eq(mcpCalls.status, "dispatching"), ne(mcpCalls.claimedBy, bootId)))
    .run().changes;
}

/** The owner's calls for these replies in one chat, by reply id, oldest first. */
export function callsForReplies(userId: string, chatId: string, replyIds: readonly string[]): Map<string, CallRow[]> {
  const byReply = new Map<string, CallRow[]>();
  if (replyIds.length === 0) return byReply;
  const rows = getDb().select().from(mcpCalls)
    .where(and(eq(mcpCalls.userId, userId), eq(mcpCalls.chatId, chatId), inArray(mcpCalls.replyId, [...replyIds])))
    .orderBy(mcpCalls.createdAt).all();
  for (const row of rows) byReply.set(row.replyId, [...(byReply.get(row.replyId) ?? []), row]);
  return byReply;
}

/** The reply whose calls belong to the original Send or this particular Regenerate. */
export function replyForSubmission(userId: string, chatId: string, submissionId: string, regenerationId?: string): string | null {
  return getDb().select({ replyId: mcpCalls.replyId }).from(mcpCalls).where(and(
    eq(mcpCalls.userId, userId), eq(mcpCalls.chatId, chatId), eq(mcpCalls.submissionId, submissionId),
    regenerationId === undefined ? isNull(mcpCalls.regenerationId) : eq(mcpCalls.regenerationId, regenerationId),
  )).orderBy(asc(mcpCalls.createdAt)).limit(1).get()?.replyId ?? null;
}

/** What a card shows about the server, saved with the call so a rename or removal does not change it. */
export type CallDisplay = { serverLabel: string; origin: string; hints: McpHints };

function displayOf(raw: string): CallDisplay {
  try {
    const value = JSON.parse(raw) as Partial<CallDisplay>;
    return {
      serverLabel: typeof value.serverLabel === "string" ? value.serverLabel : "",
      origin: typeof value.origin === "string" ? value.origin : "",
      hints: value.hints && typeof value.hints === "object" ? value.hints : {},
    };
  } catch {
    return { serverLabel: "", origin: "", hints: {} };
  }
}

/** The call as a chat shows it, built from the stored row only. */
export function callView(row: CallRow, bootId = MCP_BOOT_ID): McpCallView {
  const display = displayOf(row.display);
  const state = callStateOf(row, bootId);
  return {
    callId: row.id,
    toolCallId: row.toolCallId,
    ...(row.mode === "ask" ? { approvalId: row.id } : {}),
    serverLabel: display.serverLabel,
    origin: display.origin,
    toolName: row.toolName,
    hints: display.hints,
    mode: row.mode,
    state,
    text: mcpCallText(state),
  };
}
