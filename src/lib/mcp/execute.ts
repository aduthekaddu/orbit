import { randomUUID } from "node:crypto";
import type { CallToolResult } from "@ai-sdk/mcp";
import type { Redactor } from "../chat-errors";
import { canonicalArgs } from "./args";
import { authHeaders, authSecrets, McpAuthError, OAuthRequestError } from "./auth";
import { McpCallError } from "./call-error";
import { callStateOf, claimCall, findCall, ownerNetwork, recordCall, refreshCall, settleCall, type CallDisplay, type CallRow } from "./calls";
import { parseCatalog } from "./definitions";
import { connectionErrorCode, MCP_SETUP_MS, openServer, requestMcpCredentials } from "./discover";
import { listAllTools } from "./transport";
import { getServer, markChanged, type TurnServer } from "./store";
import {
  MCP_LIMITS, MCP_NOT_SENT_TEXT, MCP_UNKNOWN_TEXT, mcpCallText,
  type JsonValue, type McpCallState, type McpNotSentReason, type McpPinnedTool,
} from "./types";

// Runs one MCP call for a chat turn. Ask calls run only after the owner's Allow was recorded; Always calls record
// their own row first. Each call opens its own client with the turn's signal, re-lists on that session and compares
// the list with the pin, then claims the call in SQLite at the moment its `tools/call` request is about to leave
// Orbit. Before the claim a failure is "Failed before sending" or the reason the call expired; after it, only a
// definitive answer counts, and anything else is "Outcome unknown". The client closes on every path.

export const MCP_CALL_MS = 60_000;
/** Each displayed or model-facing text in a call's output is cut to this many characters. */
export const MCP_FIELD_CHARS = 20_000;
export const MCP_TRUNCATED = "…[truncated]";

/** Where a turn's MCP calls belong. */
export type McpTurnContext = {
  userId: string;
  chatId: string;
  /** The assistant message id the reply streams under. */
  replyId: string;
  /** The user message that the reply answers. */
  submissionId: string;
  regenerationId?: string;
  redact: Redactor;
};

/** One pinned tool as this turn offers it. */
export type McpTurnEntry = { server: TurnServer; pinned: McpPinnedTool; mode: "ask" | "always" };

/** What the model and the card get from a call: provenance, a flag that the text is untrusted, and the result. */
export type McpCallOutput = {
  server: string;
  tool: string;
  untrusted: true;
  isError: boolean;
  content?: { type: "text"; text: string }[];
  structuredContent?: JsonValue;
};

export function callDisplay(server: Pick<TurnServer, "label" | "url">, pinned: McpPinnedTool): CallDisplay {
  return { serverLabel: server.label, origin: new URL(server.url).origin, hints: pinned.annotations ?? {} };
}

function cut(text: string): string {
  return text.length <= MCP_FIELD_CHARS ? text : text.slice(0, MCP_FIELD_CHARS - MCP_TRUNCATED.length) + MCP_TRUNCATED;
}

// Structured output keeps its shape; every string in it is cut, and nesting past the argument depth is dropped.
function bounded(value: unknown, redact: Redactor, depth = 0): JsonValue {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") return cut(redact.text(value));
  if (depth >= MCP_LIMITS.argsDepth) return MCP_TRUNCATED;
  if (Array.isArray(value)) return value.map((item) => bounded(item, redact, depth + 1));
  if (typeof value !== "object") return null;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [cut(redact.text(key)), bounded(item, redact, depth + 1)]));
}

/**
 * Wraps a result with its provenance. Text content and structured JSON pass, each text cut to 20,000 characters;
 * images, audio, embedded resources and resource links are dropped without being read. The redactor masks the
 * owner's credentials before the model, the stream or the saved reply sees the output.
 */
export function wrapOutput(serverLabel: string, toolName: string, result: CallToolResult, redact: Redactor): McpCallOutput {
  const record = result as { isError?: unknown; content?: unknown; structuredContent?: unknown };
  const isError = record.isError === true;
  const structured = record.structuredContent;
  const body = structured !== undefined && structured !== null && typeof structured === "object"
    ? { structuredContent: bounded(structured, redact) }
    : {
      content: (Array.isArray(record.content) ? record.content : []).flatMap((item: unknown) => {
        const text = item && typeof item === "object" && (item as { type?: unknown }).type === "text" ? (item as { text?: unknown }).text : undefined;
        return typeof text === "string" ? [{ type: "text" as const, text: cut(redact.text(text)) }] : [];
      }),
    };
  return { server: redact.text(serverLabel), tool: redact.text(toolName), untrusted: true, isError, ...body };
}

function stopped(state: McpCallState | null): McpCallError {
  return new McpCallError(state ? mcpCallText(state) : MCP_NOT_SENT_TEXT);
}

// Moves an allowed call that never left Orbit to not-sent, and answers the text of where it ended.
function notSent(row: CallRow, reason: McpNotSentReason): McpCallError {
  const after = settleCall(row.userId, row.id, { type: "not-sent", reason });
  return stopped(after ? callStateOf(after) : null);
}

/** Finds or records the call's row. An Ask call must already be recorded and answered; nothing here consents. */
function callRow(context: McpTurnContext, entry: McpTurnEntry, toolCallId: string, args: string): CallRow | null {
  const key = { userId: context.userId, chatId: context.chatId, replyId: context.replyId, toolCallId };
  if (entry.mode === "ask") return findCall(key);
  return recordCall({
    ...key,
    id: randomUUID(),
    submissionId: context.submissionId,
    regenerationId: context.regenerationId,
    serverId: entry.server.id,
    serverRevision: entry.server.revision,
    approvedHash: entry.server.pin.hash,
    toolName: entry.pinned.name,
    alias: entry.pinned.alias,
    mode: "always",
    args,
    display: JSON.stringify(callDisplay(entry.server, entry.pinned)),
  });
}

type Claim = "none" | "refused" | "sent";

/** Runs one call. It resolves with the wrapped output, or throws McpCallError with the call's card text. */
export async function executeMcpCall(
  context: McpTurnContext, entry: McpTurnEntry, input: unknown, toolCallId: string, signal?: AbortSignal,
): Promise<McpCallOutput> {
  const args = canonicalArgs(input);
  const recorded = callRow(context, entry, toolCallId, args ?? "null");
  if (!recorded) throw new McpCallError(MCP_NOT_SENT_TEXT);
  if (recorded.status === "allowed" && (args === null || args !== recorded.args)) {
    // The outbound arguments are exactly the ones recorded with the call.
    throw notSent(recorded, "invalid");
  }
  // Re-read the saved state before any connection, so a call stale already opens nothing.
  const found = refreshCall(context.userId, recorded.id);
  const state = found ? callStateOf(found) : null;
  if (!found || state?.status !== "allowed") throw stopped(state);
  const server = getServer(context.userId, found.serverId);
  const network = ownerNetwork(context.userId);
  if (!server || !network) throw new McpCallError(MCP_NOT_SENT_TEXT);
  let headers: Record<string, string>;
  try {
    // An OAuth token close to expiry is refreshed here, before any request reaches the server.
    headers = await authHeaders(server, network, signal);
  } catch (error) {
    if (error instanceof McpAuthError) throw notSent(found, error.code === "sign-in" ? "sign-in" : "unreachable");
    if (error instanceof OAuthRequestError) throw notSent(found, "unreachable");
    throw error;
  }
  const refreshed = getServer(context.userId, found.serverId);
  const credentials = [
    ...requestMcpCredentials(server, headers),
    ...(refreshed?.revision === server.revision ? authSecrets(refreshed) : []),
  ];
  const redact = credentials.length ? context.redact.withCredentials(...credentials.map((apiKey) => ({ apiKey }))) : context.redact;

  // Assigned by the request hook below, so the declared types stay wide.
  let claim = "none" as Claim;
  let refusal = null as McpCallError | null;
  const started = Date.now();
  const connection = openServer({
    url: server.url, headers, network, signal, setupMs: MCP_SETUP_MS,
    // The claim point: this runs right before each POST. Only the first `tools/call` of this call may leave.
    onRequest: (request) => {
      if (request.method !== "tools/call") return;
      if (claim !== "none") throw new McpCallError(MCP_UNKNOWN_TEXT);
      const after = claimCall(context.userId, found.id);
      if (!after.claimed) {
        claim = "refused";
        refusal = stopped(after.state);
        throw refusal;
      }
      claim = "sent";
    },
  });
  let listing = false;
  try {
    const client = await connection.ready;
    listing = true;
    const listed = await listAllTools(client, {
      signal, timeoutMs: () => Math.max(1, MCP_SETUP_MS - (Date.now() - started)), maxPages: MCP_LIMITS.pages,
    });
    const catalog = parseCatalog(listed.tools, credentials);
    if (!catalog.ok || catalog.hash !== found.approvedHash) {
      // The server now offers something other than what the owner reviewed: hide it until the next review.
      markChanged(context.userId, found.serverId, found.serverRevision, found.approvedHash);
      const after = settleCall(context.userId, found.id, { type: "expire", reason: "catalog-changed" });
      throw stopped(after ? callStateOf(after) : null);
    }
    const result = await client.callTool({
      name: found.toolName,
      arguments: JSON.parse(found.args) as Record<string, unknown>,
      options: { signal, timeout: MCP_CALL_MS },
    });
    if (claim !== "sent") throw notSent(found, "unreachable");
    const output = wrapOutput(server.label, found.toolName, result, redact);
    // The definitive outcome is stored before the model or the stream sees it.
    settleCall(context.userId, found.id, { type: "finish", isError: output.isError }, JSON.stringify(output));
    return output;
  } catch (error) {
    if (claim === "sent") {
      settleCall(context.userId, found.id, { type: "lose" });
      throw new McpCallError(MCP_UNKNOWN_TEXT);
    }
    if (refusal) throw refusal;
    if (error instanceof McpCallError) throw error;
    const code = connectionErrorCode(error, connection, server.authKind, listing);
    throw notSent(found, code === "sign-in" ? "sign-in" : "unreachable");
  } finally {
    await connection.close();
  }
}
