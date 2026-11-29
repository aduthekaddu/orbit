// Browser-safe MCP types, fixed texts and response shapes. Server modules and the UI import these from here, so
// the card text, error text and the JSON routes return have one source.

export type McpAuthKind = "none" | "bearer" | "oauth";
export const MCP_AUTH_KINDS = ["none", "bearer", "oauth"] as const satisfies readonly McpAuthKind[];

/** `new` has no pin. `changed` keeps the old pin but hides the server until the next approval. */
export type McpCatalogState = "new" | "ready" | "changed";

/** Ask is the default and is stored as no row. */
export type McpToolMode = "off" | "ask" | "always";
export const MCP_TOOL_MODES = ["off", "ask", "always"] as const satisfies readonly McpToolMode[];

export type McpErrorCode = "blocked" | "redirect" | "credentials" | "timeout" | "unreachable" | "too-many" | "invalid" | "sign-in";

/** The only error texts a connection test, approval or health read shows. */
export const MCP_ERROR_TEXT: Record<McpErrorCode, string> = {
  blocked: "Blocked address",
  redirect: "Redirect refused",
  credentials: "Credentials rejected",
  timeout: "Timed out",
  unreachable: "Unreachable",
  "too-many": "Too many tools",
  invalid: "Invalid tool list",
  "sign-in": "Sign in again",
};

export const MCP_LIMITS = {
  servers: 20,
  label: 40,
  url: 2000,
  bearer: 4096,
  tools: 100,
  pages: 10,
  catalogBytes: 256 * 1024,
  responseBytes: 256 * 1024,
  toolName: 128,
  title: 200,
  description: 10_000,
  schemaDepth: 32,
  argsBytes: 32 * 1024,
  argsDepth: 32,
  aliasLength: 64,
} as const;

export type McpHints = {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
};

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

/** One tool as Orbit pins it: the server's definition with keys sorted and unsupported fields dropped. */
export type McpToolDefinition = {
  name: string;
  title?: string;
  description?: string;
  inputSchema: JsonObject;
  outputSchema?: JsonObject;
  annotations?: McpHints;
};

/** A pinned tool with the model alias Orbit gave it. */
export type McpPinnedTool = McpToolDefinition & { alias: string };

export type McpCatalogDiff = { added: string[]; changed: string[]; removed: string[] };

/** What `POST /api/mcp/servers/[id]/test` answers, and the body of a 409 from approve. */
export type McpCandidateView = {
  candidateHash: string;
  revision: number;
  tools: McpToolDefinition[];
  diff: McpCatalogDiff;
};

export type McpToolView = McpPinnedTool & { mode: McpToolMode };

/** One server in `GET /api/mcp/servers`. No credential, only flags. */
export type McpServerView = {
  id: string;
  label: string;
  url: string;
  origin: string;
  authKind: McpAuthKind;
  authSet: boolean;
  revision: number;
  catalogState: McpCatalogState;
  approvedHash: string | null;
  lastCheckedAt: string | null;
  lastOkAt: string | null;
  error: string | null;
  /** The pinned tools with their modes, in canonical order. Empty until the first approval. */
  tools: McpToolView[];
  /** The last tested list, when there is one, with its diff against the pin. */
  candidate: McpCandidateView | null;
  createdAt: string;
  updatedAt: string;
};

/** `GET /api/mcp/servers`. */
export type McpServersResponse = { servers: McpServerView[] };
/** `POST /api/mcp/servers`, 201. */
export type McpCreatedResponse = { id: string; server: McpServerView };
/** `PATCH .../[id]`, `POST .../[id]/approve` and `PUT .../[id]/permissions`, 200. */
export type McpServerResponse = { server: McpServerView };
/** `POST .../[id]/approve`, 409 when the list changed since review: the fresh list and its diff. */
export type McpApprovalConflict = McpCandidateView & { error: string };
/** Every refusal and failure. A failed test or approval holds one of MCP_ERROR_TEXT. */
export type McpErrorResponse = { error: string };

export type McpCallStatus = "waiting" | "allowed" | "dispatching" | "succeeded" | "failed" | "denied" | "expired" | "not-sent" | "unknown";
export type McpExpiredReason = "permission-changed" | "turned-off" | "disconnected" | "catalog-changed" | "connection-changed" | "policy" | "skipped" | "sign-in";
export type McpNotSentReason = "unreachable" | "catalog-changed" | "sign-in" | "invalid";

export const MCP_EXPIRED_REASONS = [
  "permission-changed", "turned-off", "disconnected", "catalog-changed", "connection-changed", "policy", "skipped", "sign-in",
] as const satisfies readonly McpExpiredReason[];
export const MCP_NOT_SENT_REASONS = ["unreachable", "catalog-changed", "sign-in", "invalid"] as const satisfies readonly McpNotSentReason[];

/** A call's state. Only the two statuses that carry a reason have one, and only a claim names its process. */
export type McpCallState =
  | { status: "waiting" }
  | { status: "allowed" }
  | { status: "dispatching"; claimedBy: string }
  | { status: "succeeded" }
  | { status: "failed" }
  | { status: "denied" }
  | { status: "expired"; reason: McpExpiredReason }
  | { status: "not-sent"; reason: McpNotSentReason }
  | { status: "unknown" };

export const MCP_EXPIRED_TEXT: Record<McpExpiredReason, string> = {
  "permission-changed": "Permission changed",
  "turned-off": "Turned off in this chat",
  disconnected: "Disconnected",
  "catalog-changed": "Server tools changed",
  "connection-changed": "Connection changed",
  policy: "Blocked by hosting policy",
  skipped: "Skipped",
  "sign-in": "Sign in again",
};

export const MCP_NOT_SENT_TEXT = "Failed before sending";
export const MCP_UNKNOWN_TEXT = "Outcome unknown — check the remote service before trying again";

/** The exact text an approval card and the model result show for a state. */
export function mcpCallText(state: McpCallState): string {
  switch (state.status) {
    case "waiting": return "Waiting for approval";
    case "allowed": return "Allowed";
    case "dispatching": return "Running";
    case "succeeded": return "Succeeded";
    case "failed": return "Failed";
    case "denied": return "Denied";
    case "expired": return MCP_EXPIRED_TEXT[state.reason];
    case "not-sent": return MCP_NOT_SENT_TEXT;
    case "unknown": return MCP_UNKNOWN_TEXT;
  }
}

/** What a chat shows for one MCP call. The server builds it from the call row; the browser never recomputes it. */
export type McpCallView = {
  callId: string;
  toolCallId: string;
  /** The AI SDK approval id an Ask card submits. Absent for an Always call. */
  approvalId?: string;
  serverLabel: string;
  /** The destination origin, port included. */
  origin: string;
  /** The server's real tool name, not the model alias. */
  toolName: string;
  hints: McpHints;
  mode: "ask" | "always";
  state: McpCallState;
  /** mcpCallText(state). */
  text: string;
};

/** The part a chat reply carries for each MCP call. A tool part pairs with it by toolCallId. History reads refresh its state. */
export type McpCallPart = { type: "data-mcp-call"; id: string; data: McpCallView };

/** POST /api/mcp/approvals/[id]/decision: 200 with the stored call, or 409 with it when the answer conflicts or the call is no longer waiting. */
export type McpDecisionResponse = { call: McpCallView; error?: string };
