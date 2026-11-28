import { randomUUID } from "node:crypto";
import { and, eq, inArray, type SQL } from "drizzle-orm";
import { getDb, type OrbitDb } from "../db";
import { mcpCalls } from "../db/schema";
import {
  MCP_EXPIRED_REASONS, MCP_NOT_SENT_REASONS,
  type McpCallState, type McpCallStatus, type McpExpiredReason, type McpNotSentReason,
} from "./types";

// The one place a call's status moves. Ask starts `waiting`, Always starts `allowed`. A decision moves `waiting`;
// the claim at the HTTP send boundary moves `allowed` to `dispatching`; only a dispatched call can succeed, fail or
// become unknown. Every other status is terminal. Writes go through `transition` or a sweep built from it.

export type McpCallEvent =
  | { type: "allow" }
  | { type: "deny" }
  | { type: "claim"; bootId: string }
  | { type: "expire"; reason: McpExpiredReason }
  | { type: "not-sent"; reason: McpNotSentReason }
  | { type: "finish"; isError: boolean }
  | { type: "lose" };

/** The next state, or null when the event cannot happen in this state. */
export function transition(state: McpCallState, event: McpCallEvent): McpCallState | null {
  switch (state.status) {
    case "waiting":
      if (event.type === "allow") return { status: "allowed" };
      if (event.type === "deny") return { status: "denied" };
      if (event.type === "expire") return { status: "expired", reason: event.reason };
      return null;
    case "allowed":
      if (event.type === "claim") return { status: "dispatching", claimedBy: event.bootId };
      if (event.type === "expire") return { status: "expired", reason: event.reason };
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
  { type: "not-sent", reason: "invalid" }, { type: "finish", isError: false }, { type: "lose" },
];

/** True when no event can move the state again. */
export function isTerminal(state: McpCallState): boolean {
  return EVENTS.every((event) => transition(state, event) === null);
}

const globalBoot = globalThis as typeof globalThis & { __orbitMcpBootId?: string };
/** This process's claim id. A `dispatching` row claimed by another id was left by a process that stopped. */
export const MCP_BOOT_ID = globalBoot.__orbitMcpBootId ??= randomUUID();

type CallRow = Pick<typeof mcpCalls.$inferSelect, "status" | "reason" | "claimedBy">;

/** Parses a stored row's status. A claim another process left reads as `unknown`, because it may have been sent. */
export function callStateOf(row: CallRow, bootId = MCP_BOOT_ID): McpCallState {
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
  | { by: "reply"; userId: string; chatId: string; replyId: string };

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
  }
}

/**
 * Expires every waiting or allowed call in the sweep and returns how many it stopped. Call it inside the
 * transaction of the setting write that causes it, so no dispatch claim can land between the two.
 */
export function expireCalls(sweep: CallSweep, reason: McpExpiredReason, db: Pick<OrbitDb, "update"> = getDb(), now = new Date()): number {
  return db.update(mcpCalls)
    .set({ ...stateColumns({ status: "expired", reason }), updatedAt: now })
    .where(sweepWhere(sweep))
    .run().changes;
}
