import { createUIMessageStreamResponse, type UIMessageChunk } from "ai";
import { redactUIMessageStream } from "../chat-stream-redactor";
import type { Viewer } from "../policy";
import { requestRedactor } from "../request-redactor";
import { callsForReplies } from "./calls";
import { mcpOutcomeParts, restoreMcpOutcomes } from "./history";
import { RESUMABLE_STREAM_ID_HEADER } from "../reply-runs";
import { derivedKey } from "../secrets";
import { SERVER_TIME_HEADER } from "../thought-time";

/** The 409 text for a Continue while one of the reply's calls still waits for its answer. */
export const APPROVAL_WAITING = "Approval still waiting";

/**
 * Replays terminal call outcomes when the original stream is gone. The browser reads the full reply from history.
 */
export function savedReplyResponse(viewer: Viewer, chatId: string, replyId: string, now = Date.now): Response {
  restoreMcpOutcomes(viewer, chatId, replyId);
  const rows = callsForReplies(viewer.id, chatId, [replyId]).get(replyId) ?? [];
  const outcomes = mcpOutcomeParts(rows);
  const chunks: UIMessageChunk[] = [
    { type: "start", messageId: replyId },
    ...outcomes.flatMap(({ tool, card }): UIMessageChunk[] => [
      { type: "tool-input-available", toolCallId: tool.toolCallId, toolName: tool.type.slice("tool-".length), input: tool.input },
      tool.state === "output-available"
        ? { type: "tool-output-available", toolCallId: tool.toolCallId, output: tool.output }
        : { type: "tool-output-error", toolCallId: tool.toolCallId, errorText: tool.errorText },
      card,
    ]),
    { type: "finish" },
  ];
  return createUIMessageStreamResponse({
    stream: new ReadableStream<UIMessageChunk>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }).pipeThrough(redactUIMessageStream(requestRedactor(viewer))),
    headers: { [RESUMABLE_STREAM_ID_HEADER]: replyId, [SERVER_TIME_HEADER]: String(now()) },
  });
}

/**
 * The key the AI SDK signs approval requests with. Derived from this server's secret key for this purpose only, so
 * it is stable across restarts and differs from every other key. A signature supplements the stored call record.
 */
export function mcpApprovalSecret(): Uint8Array {
  return derivedKey("mcp-tool-approval:v1");
}
