// What an MCP approval card shows and may do, read from the reply as the server sent or stored it. The card never
// works out a call's state, arguments or destination: the `data-mcp-call` part and the tool part carry them.
import type { UIMessage } from "ai";
import { isToolPartType } from "@/lib/chat-parts";
import type { McpCallView } from "@/lib/mcp/types";
import { isMcpToolName } from "@/lib/tools/metadata";
import { mcpCallSchema } from "./mcp-view";

type Part = UIMessage["parts"][number];
type ToolPart = Extract<Part, { toolCallId: string; state: string }>;

export type McpCardModel = {
  call: McpCallView;
  /** The tool part's input: the arguments the server checked and saved. */
  args: unknown;
  output: unknown;
  /** Allow once and Deny show: the call waits and the reply still holds its approval request. */
  canDecide: boolean;
  /** This card holds the reply's Continue: every card in the last step is answered and the reply has not resumed. */
  offerContinue: boolean;
};

/** One answer the runtime still needs before the reply can continue. The server reconciles it from its own row. */
export type PendingAnswer = { approvalId: string; approved: boolean; reason?: string };

const isToolPart = (part: Part): part is ToolPart => isToolPartType(part.type);
const isMcpPart = (part: Part): part is ToolPart => isToolPart(part) && isMcpToolName(part.type.startsWith("tool-") ? part.type.slice(5) : "");

function callsOf(message: UIMessage): Map<string, McpCallView> {
  const calls = new Map<string, McpCallView>();
  for (const part of message.parts) {
    if (part.type !== "data-mcp-call") continue;
    const parsed = mcpCallSchema.safeParse((part as { data?: unknown }).data);
    if (parsed.success) calls.set(parsed.data.toolCallId, parsed.data);
  }
  return calls;
}

function lastStep(message: UIMessage): Part[] {
  const start = message.parts.findLastIndex((part) => part.type === "step-start");
  return message.parts.slice(start + 1);
}

const approvalIdOf = (part: ToolPart) => (part as { approval?: { id?: unknown } }).approval?.id;

/** Answers the runtime is missing: requests still open in the last step whose calls the server has already decided. */
export function pendingAnswers(message: UIMessage): PendingAnswer[] {
  const calls = callsOf(message);
  return lastStep(message).filter(isMcpPart).flatMap((part) => {
    const call = calls.get(part.toolCallId);
    const approvalId = approvalIdOf(part);
    if (part.state !== "approval-requested" || !call || call.state.status === "waiting" || typeof approvalId !== "string") return [];
    const approved = call.state.status === "allowed" || call.state.status === "dispatching" || call.state.status === "succeeded"
      || call.state.status === "failed" || call.state.status === "unknown";
    return [approved ? { approvalId, approved } : { approvalId, approved, reason: call.text }];
  });
}

/** True when the reply waits only on Continue: no card in its last step waits for an answer. */
function continueReady(message: UIMessage): boolean {
  const calls = callsOf(message);
  const parts = lastStep(message).filter(isMcpPart);
  const asking = parts.filter((part) => part.state === "approval-requested" || part.state === "approval-responded");
  if (asking.length === 0) return false;
  return asking.every((part) => part.state === "approval-responded" || (calls.get(part.toolCallId)?.state.status ?? "waiting") !== "waiting");
}

/**
 * The card for one MCP tool call, or null when the reply has no call part for it yet. `busy` is true while the chat
 * streams, submits or reconnects, when no Continue is offered.
 */
export function mcpCardModel(messages: readonly UIMessage[], toolCallId: string, busy: boolean): McpCardModel | null {
  const index = messages.findIndex((message) => message.parts.some((part) => isToolPart(part) && part.toolCallId === toolCallId));
  if (index === -1) return null;
  const message = messages[index];
  const call = callsOf(message).get(toolCallId);
  const part = message.parts.find((candidate): candidate is ToolPart => isToolPart(candidate) && candidate.toolCallId === toolCallId);
  if (!call || !part) return null;
  const canDecide = call.state.status === "waiting" && part.state === "approval-requested" && call.approvalId !== undefined
    && approvalIdOf(part) === call.approvalId;
  const isLast = index === messages.length - 1 && message.role === "assistant";
  const asking = lastStep(message).filter((candidate) => isMcpPart(candidate) && (candidate.state === "approval-requested" || candidate.state === "approval-responded"));
  const offerContinue = !busy && isLast && asking.at(-1) === part && continueReady(message);
  return {
    call,
    args: part.input,
    output: part.state === "output-available" ? part.output : undefined,
    canDecide,
    offerContinue,
  };
}

/** The messages with the server's copy of one call put in place of its data part. Unchanged messages keep identity. */
export function withCall<M extends UIMessage>(messages: readonly M[], call: McpCallView): M[] {
  return messages.map((message) => {
    const at = message.parts.findIndex((part) => part.type === "data-mcp-call" && (part as { id?: string }).id === call.callId);
    if (at === -1) return message;
    const parts = message.parts.slice();
    parts[at] = { ...parts[at], data: call } as M["parts"][number];
    return { ...message, parts };
  });
}

/** Every call a chat history read holds, by call id: what reconciling a card after a lost answer reads. */
export function callsInHistory(messages: readonly { message: UIMessage }[]): Map<string, McpCallView> {
  const calls = new Map<string, McpCallView>();
  for (const { message } of messages) for (const call of callsOf(message).values()) calls.set(call.callId, call);
  return calls;
}
