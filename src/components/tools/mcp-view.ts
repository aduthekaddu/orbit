// Browser-side parsers for the MCP routes' answers, and the pure rules the Tools page, the tools sheet and the
// approval card share. The shapes come from src/lib/mcp/types.ts; these only check that an answer has them.
import { z } from "zod";
import {
  MCP_AUTH_KINDS,
  MCP_EXPIRED_REASONS,
  MCP_NOT_SENT_REASONS,
  MCP_TOOL_MODES,
  type JsonObject,
  type JsonValue,
  type McpAuthKind,
  type McpCallView,
  type McpCandidateView,
  type McpCreatedResponse,
  type McpDecisionResponse,
  type McpHints,
  type McpServerResponse,
  type McpServersResponse,
  type McpServerView,
  type McpToolDefinition,
} from "@/lib/mcp/types";

const jsonValue: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([z.null(), z.boolean(), z.number(), z.string(), z.array(jsonValue), z.record(z.string(), jsonValue)]),
);
const jsonObject: z.ZodType<JsonObject> = z.record(z.string(), jsonValue);

const hints: z.ZodType<McpHints> = z.object({
  readOnlyHint: z.boolean().optional(),
  destructiveHint: z.boolean().optional(),
  idempotentHint: z.boolean().optional(),
  openWorldHint: z.boolean().optional(),
});

const definitionFields = {
  name: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  inputSchema: jsonObject,
  outputSchema: jsonObject.optional(),
  annotations: hints.optional(),
};
const definition: z.ZodType<McpToolDefinition> = z.object(definitionFields);

const candidateFields = {
  candidateHash: z.string(),
  revision: z.number(),
  tools: z.array(definition),
  diff: z.object({ added: z.array(z.string()), changed: z.array(z.string()), removed: z.array(z.string()) }),
};
export const mcpCandidateSchema: z.ZodType<McpCandidateView> = z.object(candidateFields);

export const mcpServerSchema: z.ZodType<McpServerView> = z.object({
  id: z.string(),
  label: z.string(),
  url: z.string(),
  origin: z.string(),
  authKind: z.enum(MCP_AUTH_KINDS),
  authSet: z.boolean(),
  revision: z.number(),
  catalogState: z.enum(["new", "ready", "changed"]),
  approvedHash: z.string().nullable(),
  lastCheckedAt: z.string().nullable(),
  lastOkAt: z.string().nullable(),
  error: z.string().nullable(),
  tools: z.array(z.object({ ...definitionFields, alias: z.string(), mode: z.enum(MCP_TOOL_MODES) })),
  candidate: mcpCandidateSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const mcpServersSchema: z.ZodType<McpServersResponse> = z.object({ servers: z.array(mcpServerSchema) });
export const mcpServerResponseSchema: z.ZodType<McpServerResponse> = z.object({ server: mcpServerSchema });
export const mcpCreatedSchema: z.ZodType<McpCreatedResponse> = z.object({ id: z.string(), server: mcpServerSchema });
export const mcpSignInSchema = z.object({ authorizationUrl: z.string().url().refine((url) => /^https?:/.test(url)) });

const callState = z.discriminatedUnion("status", [
  z.object({ status: z.literal("waiting") }),
  z.object({ status: z.literal("allowed") }),
  z.object({ status: z.literal("dispatching"), claimedBy: z.string() }),
  z.object({ status: z.literal("succeeded") }),
  z.object({ status: z.literal("failed") }),
  z.object({ status: z.literal("denied") }),
  z.object({ status: z.literal("expired"), reason: z.enum(MCP_EXPIRED_REASONS) }),
  z.object({ status: z.literal("not-sent"), reason: z.enum(MCP_NOT_SENT_REASONS) }),
  z.object({ status: z.literal("unknown") }),
]);

export const mcpCallSchema: z.ZodType<McpCallView> = z.object({
  callId: z.string(),
  toolCallId: z.string(),
  approvalId: z.string().optional(),
  serverLabel: z.string(),
  origin: z.string(),
  toolName: z.string(),
  hints,
  mode: z.enum(["ask", "always"]),
  state: callState,
  text: z.string(),
});

export const mcpDecisionSchema: z.ZodType<McpDecisionResponse> = z.object({ call: mcpCallSchema, error: z.string().optional() });

export const AUTH_LABELS: Record<McpAuthKind, string> = { none: "None", bearer: "Bearer token", oauth: "OAuth" };

/** The hints a server reported, as the words a review row and an approval card show. */
export function hintWords(value: McpHints | undefined): string[] {
  if (!value) return [];
  const words: string[] = [];
  if (value.readOnlyHint) words.push("Read-only");
  if (value.destructiveHint) words.push("Destructive");
  if (value.idempotentHint) words.push("Idempotent");
  if (value.openWorldHint) words.push("Open world");
  return words;
}

/** A tested list the owner still has to review: a new or changed server, or one whose list moved since the pin. */
export function needsReview(server: McpServerView): boolean {
  if (!server.candidate) return false;
  const { added, changed, removed } = server.candidate.diff;
  return server.catalogState !== "ready" || added.length + changed.length + removed.length > 0;
}

type ServerSummary = Pick<McpServerView, "id" | "label" | "catalogState" | "authKind" | "authSet" | "error">;

export type McpFailure = { state: "failing"; serverId: string; error: string };
export type McpStatus = { state: McpServerView["catalogState"]; error: string | null } | McpFailure;

const reviewed = (server: ServerSummary) => server.catalogState === "ready" && (server.authKind === "none" || server.authSet);

export function mcpStatus(server: ServerSummary): McpStatus {
  if (reviewed(server) && server.error) {
    return { state: "failing", serverId: server.id, error: server.error };
  }
  return { state: server.catalogState, error: server.error };
}

/** Keep a reviewed server's switch while it fails. The turn still skips its tools. */
export function mcpSheetTools(servers: readonly ServerSummary[]) {
  return servers
    .filter(reviewed)
    .map((server) => {
      const tool = { id: `mcp:${server.id}`, label: server.label };
      const status = mcpStatus(server);
      return status.state === "failing" ? { ...tool, failure: status } : tool;
    });
}
