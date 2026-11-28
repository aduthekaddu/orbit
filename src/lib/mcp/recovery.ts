import { createUIMessageStreamResponse, type UIMessageChunk } from "ai";
import { RESUMABLE_STREAM_ID_HEADER } from "../reply-runs";
import { derivedKey } from "../secrets";
import { SERVER_TIME_HEADER } from "../thought-time";

/** The 409 text for a Continue while one of the reply's calls still waits for its answer. */
export const APPROVAL_WAITING = "Approval still waiting";

/**
 * The answer to a transport retry whose reply is no longer running: the reply's id and an empty finished stream,
 * without a model call. The browser then reads the saved reply and its call states from history.
 */
export function savedReplyResponse(replyId: string, now = Date.now): Response {
  const chunks: UIMessageChunk[] = [{ type: "start", messageId: replyId }, { type: "finish" }];
  return createUIMessageStreamResponse({
    stream: new ReadableStream<UIMessageChunk>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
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
