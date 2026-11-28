import type { ToolUIPart, UIMessage } from "ai";
import { and, desc, eq, inArray, ne, notExists, sql } from "drizzle-orm";
import { getDb } from "../db";
import { mcpCalls, messages } from "../db/schema";
import { finishChatReply, messageRepository, planChatWrite, storedAssistantParts } from "../messages";
import type { Viewer } from "../policy";
import { findActiveReplyRun } from "../reply-runs";
import { requestRedactor } from "../request-redactor";
import { isMcpToolName } from "../tools/metadata";
import { callStateOf, callsForReplies, callView, isTerminal, replyForSubmission, settleAbandoned, type CallRow } from "./calls";
import { MCP_EXPIRED_TEXT, type McpCallPart } from "./types";

// Saved replies keep their MCP tool parts as the AI SDK wrote them, plus one `data-mcp-call` part per call that the
// card pairs with the tool part by toolCallId. The call rows are the authority: a history read refreshes the data
// parts from them, and a chat request rebuilds every unresolved MCP tool part from them before the model sees it.

export const MCP_CALL_PART = "data-mcp-call";

type ToolPart = {
  type: string;
  toolCallId: string;
  toolName?: string;
  state?: string;
  approval?: { id?: string; approved?: boolean; reason?: string } & Record<string, unknown>;
} & Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True for a part of a remote MCP tool call. */
export function isMcpToolPart(part: unknown): part is ToolPart {
  if (!isRecord(part) || typeof part.type !== "string" || typeof part.toolCallId !== "string") return false;
  if (part.type === "dynamic-tool") return typeof part.toolName === "string" && isMcpToolName(part.toolName);
  return part.type.startsWith("tool-") && isMcpToolName(part.type.slice("tool-".length));
}

function isCallPart(part: unknown): part is McpCallPart {
  return isRecord(part) && part.type === MCP_CALL_PART && typeof part.id === "string";
}

export function callPart(row: CallRow): McpCallPart {
  return { type: MCP_CALL_PART, id: row.id, data: callView(row) };
}

/**
 * The parts with one data part per recorded call: an existing one takes the row's current view, and a call that
 * has none gets one right after its tool part. Parts of calls with no row are left as they are.
 */
export function withCallParts(parts: readonly unknown[], rows: readonly CallRow[]): unknown[] {
  if (rows.length === 0) return [...parts];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const byToolCall = new Map(rows.map((row) => [row.toolCallId, row]));
  const present = new Set(parts.flatMap((part) => isCallPart(part) && byId.has(part.id) ? [part.id] : []));
  const placed = new Set<string>();
  const out: unknown[] = [];
  for (const part of parts) {
    if (isCallPart(part)) {
      const row = byId.get(part.id);
      if (!row) out.push(part);
      else if (!placed.has(row.id)) {
        placed.add(row.id);
        out.push(callPart(row));
      }
      continue;
    }
    out.push(part);
    const row = isMcpToolPart(part) ? byToolCall.get(part.toolCallId) : undefined;
    if (row && !present.has(row.id) && !placed.has(row.id)) {
      placed.add(row.id);
      out.push(callPart(row));
    }
  }
  return out;
}

/** A chat's message tree with every MCP data part refreshed from the owner's call rows. */
export function reconcileHistory<T extends { message: { id: string; role: string; parts: unknown } }>(userId: string, chatId: string, entries: T[]): T[] {
  const replies = entries.filter(({ message }) => message.role === "assistant").map(({ message }) => message.id);
  const rows = callsForReplies(userId, chatId, replies);
  if (rows.size === 0) return entries;
  return entries.map((entry) => {
    const calls = rows.get(entry.message.id);
    if (!calls || !Array.isArray(entry.message.parts)) return entry;
    return { ...entry, message: { ...entry.message, parts: withCallParts(entry.message.parts, calls) } };
  });
}

const OPEN = new Set(["approval-requested", "approval-responded"]);

function closedPart(part: ToolPart, row: CallRow | undefined, tail: boolean): ToolPart | "waiting" {
  const state = row ? callStateOf(row) : null;
  const approval = { ...(part.approval ?? {}), id: part.approval?.id ?? row?.id ?? part.toolCallId };
  if (tail && state?.status === "waiting") return "waiting";
  if (tail && state?.status === "allowed") {
    const { reason: _reason, ...rest } = approval;
    return { ...part, state: "approval-responded", approval: { ...rest, approved: true } };
  }
  // A call that already ran keeps its stored result, so a resumed reply never runs it again.
  if ((state?.status === "succeeded" || state?.status === "failed") && row?.outcome) {
    const { reason: _reason, ...rest } = approval;
    return { ...part, state: "output-available", output: JSON.parse(row.outcome) as unknown, approval: { ...rest, approved: true } };
  }
  const reason = state ? callView(row!).text : MCP_EXPIRED_TEXT.skipped;
  return tail
    ? { ...part, state: "approval-responded", approval: { ...approval, approved: false, reason } }
    : { ...part, state: "output-denied", approval: { ...approval, approved: false, reason } };
}

/**
 * Rebuilds the request's unresolved MCP parts from the owner's call rows, so only decisions the server recorded
 * reach the model. In the reply a request continues, an allowed call is approved, a call that ran keeps its result,
 * and every other call is answered with its status text. Earlier replies close each unresolved call as denied with
 * that text. A call in the continued reply that still waits for its answer stops the request.
 */
export function reconcileForModel(userId: string, chatId: string, messages: UIMessage[]): { ok: true; messages: UIMessage[] } | { ok: false } {
  const replies = messages.filter((message) => message.role === "assistant").map((message) => message.id);
  const rows = callsForReplies(userId, chatId, replies);
  const tail = messages.at(-1)?.role === "assistant" ? messages.at(-1)!.id : null;
  let waiting = false;
  const next = messages.map((message) => {
    if (message.role !== "assistant" || !message.parts.some((part) => isMcpToolPart(part) && OPEN.has(part.state ?? ""))) return message;
    const byToolCall = new Map((rows.get(message.id) ?? []).map((row) => [row.toolCallId, row]));
    const parts = message.parts.map((part) => {
      if (!isMcpToolPart(part) || !OPEN.has(part.state ?? "")) return part;
      const closed = closedPart(part, byToolCall.get(part.toolCallId), message.id === tail);
      if (closed === "waiting") {
        waiting = true;
        return part;
      }
      return closed;
    });
    return { ...message, parts } as UIMessage;
  });
  return waiting ? { ok: false } : { ok: true, messages: next };
}

export type McpRetry = { kind: "recover"; replyId: string } | { kind: "waiting" } | { kind: "none" };

/**
 * Tells a transport retry of work that already recorded calls from a new request. A Send whose user message is
 * saved and started calls recovers that reply. A Continue of a reply with calls and no unresolved call left
 * recovers it too, and one whose call still waits for its answer is refused. Neither may start a new model turn.
 * Regenerate uses a per-action id, so a separate click is new work. An edit is also new work.
 */
export function mcpRetry(
  userId: string, chatId: string,
  request: { messages: readonly { id: string; role: string }[]; trigger?: string; editMessageId?: string; regenerationId?: string },
  storedIds: ReadonlySet<string>,
): McpRetry {
  const last = request.messages.at(-1);
  if (!last || request.editMessageId || !storedIds.has(last.id)) return { kind: "none" };
  const regenerating = request.trigger === "regenerate-message";
  if (regenerating && (!request.regenerationId || last.role !== "user")) return { kind: "none" };
  if (last.role === "user") {
    const replyId = replyForSubmission(userId, chatId, last.id, regenerating ? request.regenerationId : undefined);
    return replyId ? { kind: "recover", replyId } : { kind: "none" };
  }
  if (last.role !== "assistant") return { kind: "none" };
  const rows = callsForReplies(userId, chatId, [last.id]).get(last.id);
  const parts = storedAssistantParts(chatId, [last.id]).get(last.id);
  if (!rows || !parts) return { kind: "none" };
  const open = parts.filter((part) => isMcpToolPart(part) && OPEN.has(part.state ?? "")) as ToolPart[];
  if (open.length === 0) return { kind: "recover", replyId: last.id };
  const byToolCall = new Map(rows.map((row) => [row.toolCallId, row]));
  const waiting = open.some((part) => {
    const row = byToolCall.get(part.toolCallId);
    return row !== undefined && callStateOf(row).status === "waiting";
  });
  return waiting ? { kind: "waiting" } : { kind: "none" };
}

export function mcpOutcomeParts(rows: readonly CallRow[]) {
  return rows.flatMap((row) => {
    const card = callPart(row);
    const state = card.data.state;
    if (!isTerminal(state)) return [];
    const input = JSON.parse(row.args) as unknown;
    const call = { type: `tool-${row.alias}`, toolCallId: row.toolCallId, input } as const;
    const tool = (state.status === "succeeded" || state.status === "failed") && row.outcome
      ? { ...call, state: "output-available", output: JSON.parse(row.outcome) as unknown } as const
      : { ...call, state: "output-error", errorText: card.data.text } as const;
    return [{ tool: tool satisfies ToolUIPart, card }];
  });
}

/** Restores the terminal call cards a stopped run could not save, under the original prompt and reply ids. */
export function restoreMcpOutcomes(viewer: Viewer, chatId: string, replyId?: string) {
  settleAbandoned(viewer.id, chatId);
  const db = getDb();
  const active = findActiveReplyRun(chatId, viewer.id);
  const orphaned = db.select().from(mcpCalls).where(and(
    eq(mcpCalls.userId, viewer.id), eq(mcpCalls.chatId, chatId),
    replyId === undefined ? undefined : eq(mcpCalls.replyId, replyId),
    active ? ne(mcpCalls.replyId, active.replyId) : undefined,
    inArray(mcpCalls.status, ["succeeded", "failed", "denied", "expired", "not-sent", "unknown"]),
    notExists(db.select({ id: messages.id }).from(messages).where(eq(messages.id, mcpCalls.replyId))),
  )).orderBy(desc(mcpCalls.createdAt), desc(sql`rowid`)).all();
  if (orphaned.length === 0) return;
  const redact = requestRedactor(viewer);
  const byReply = Map.groupBy(orphaned, (row) => row.replyId);
  for (const [id, rows] of byReply) {
    const first = rows.at(-1)!;
    const plan = planChatWrite(chatId, [], redact, undefined, undefined, {
      id, promptId: first.submissionId, createdAt: first.createdAt,
    });
    if ("error" in plan) continue;
    const parts = mcpOutcomeParts(rows.reverse()).flatMap(({ tool, card }) => [tool, card]);
    finishChatReply(plan, parts, redact);
  }
}

/**
 * The owner's chat tree as every reader shows it: the saved messages with each MCP card refreshed from its call row.
 * The chat page's first render and GET /api/chats/[id] both read it, so a reload never shows a stale card.
 */
export function chatHistory(viewer: Viewer, chatId: string) {
  restoreMcpOutcomes(viewer, chatId);
  const saved = messageRepository(chatId);
  return { ...saved, messages: reconcileHistory(viewer.id, chatId, saved.messages) };
}
