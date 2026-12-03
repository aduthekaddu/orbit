import { AssistantChatTransport } from "@assistant-ui/react-ai-sdk";
import { generateId, type UIMessage, type UIMessageChunk } from "ai";
import { chatRefusal } from "./chat-refusal";
import type { ModelChoice } from "./model-choice";
import { LIMITS, r } from "./route-schema";
import { createSendOutcomes } from "./send-outcome";
import { SERVER_TIME_HEADER } from "./thought-time";

class OrbitChatTransport extends AssistantChatTransport<UIMessage> {
  protected processResponseStream(stream: ReadableStream<Uint8Array<ArrayBufferLike>>) {
    let terminalSeen = false;
    return super.processResponseStream(stream).pipeThrough(new TransformStream<UIMessageChunk, UIMessageChunk>({
      transform(chunk, controller) {
        if (chunk.type === "finish" || chunk.type === "abort" || chunk.type === "error") terminalSeen = true;
        controller.enqueue(chunk);
      },
      flush() {
        if (!terminalSeen) throw new TypeError("Network connection ended before the reply finished.");
      },
    }));
  }
}

// The AI SDK throws a refused response as an Error whose message is the whole body. Orbit routes
// refuse with `{ "error": "..." }`, so the composer would show that JSON. This passes the text on, and tells
// `onAnswer` the route's reason when the route says its chat does not hold the request's prompt.
function plainRefusals(send: typeof fetch, onAnswer: (notSaved: string | null) => void): typeof fetch {
  return async (input, init) => {
    const response = await send(input, init);
    if (response.ok) {
      onAnswer(null);
      return response;
    }
    const refusal = chatRefusal.safeParse(await response.clone().json().catch(() => null));
    onAnswer(refusal.success && refusal.data.saved === false ? refusal.data.error : null);
    if (!refusal.success) return response;
    return new Response(refusal.data.error, { status: response.status, statusText: response.statusText });
  };
}

const sentRequest = r.object({
  trigger: r.text(40),
  messageId: r.text(LIMITS.id).optional(),
  editMessageId: r.text(LIMITS.id).optional(),
  messages: r.history.list(r.looseObject({ id: r.text(LIMITS.id), role: r.text(40) })),
});

const promptParts = r.looseObject({
  parts: r.history.list(r.looseObject({ type: r.text(LIMITS.partType), text: r.history.text().optional() })),
});

// The new prompt a request carries: its last message, when a user wrote it in the composer or an edit, the saved
// message an edit replaces, and its text. A Regenerate or a continued reply retries a prompt the chat can already
// hold, so it has none.
function newPromptOf(init: RequestInit | undefined): { prompt: string; replaces: string | null; text: string } | null {
  if (typeof init?.body !== "string") return null;
  const sent = sentRequest.safeParse(JSON.parse(init.body));
  if (!sent.success || sent.data.trigger !== "submit-message" || sent.data.messageId !== undefined) return null;
  const tail = sent.data.messages.at(-1);
  if (tail?.role !== "user") return null;
  const parts = promptParts.safeParse(tail).data?.parts ?? [];
  const text = parts.flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : [])).join("\n\n");
  return { prompt: tail.id, replaces: sent.data.editMessageId ?? null, text };
}

// Waits for `pending` unless `signal` aborts first, and then rejects with the abort reason the way fetch does.
function unlessAborted(pending: Promise<void> | undefined, signal: AbortSignal | null | undefined): Promise<void> {
  if (!pending || !signal) return pending ?? Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

export function orbitChatTransport(
  chatId: string,
  options?: {
    editMessageId?: () => string | null;
    modelChoice?: () => ModelChoice | null;
    api?: string;
    headers?: Record<string, string>;
    fetch?: typeof fetch;
    onReplyId?: (replyId: string) => void;
    // A send can commit its rows on the server long before its headers come back.
    onSend?: () => void;
    onReconnectResponse?: (status: number) => void;
    onServerTime?: (serverTime: number) => void;
    // A draft's first send carries the tools it turned off. A saved chat returns undefined, since the server reads the row.
    disabledTools?: () => string[] | undefined;
    // Awaited before the request leaves, so a tools save still in flight applies to this reply. Stop ends the wait,
    // and the request never leaves. A saved chat's body carries no tools list, so the wait can follow its body.
    beforeSend?: () => Promise<void>;
  },
) {
  // assistant-ui copies a transport with its constructor and init options, so the copy shares `sends` through these closures.
  const sends = createSendOutcomes();
  const transport = new OrbitChatTransport({
    api: options?.api ?? "/api/chat",
    headers: options?.headers,
    fetch: (input, init) => {
      const sending = init?.method === "GET" ? null : newPromptOf(init);
      const prompt = sending?.prompt ?? null;
      sends.begin(prompt, sending?.replaces ?? null, sending?.text ?? "");
      return plainRefusals(async (request, requestInit) => {
        if (requestInit?.method !== "GET") {
          try {
            await unlessAborted(options?.beforeSend?.(), requestInit?.signal);
            requestInit?.signal?.throwIfAborted();
          } catch (error) {
            sends.record(prompt, { type: requestInit?.signal?.aborted ? "stopped" : "settled" });
            throw error;
          }
          sends.record(prompt, { type: "left" });
          options?.onSend?.();
        }
        let response: Response;
        try {
          response = await (options?.fetch ?? fetch)(request, requestInit);
        } catch (error) {
          sends.record(prompt, { type: requestInit?.signal?.aborted ? "cut" : "settled" });
          throw error;
        }
        if (!requestInit?.signal?.aborted) {
          if (response.ok) {
            const rawTime = response.headers.get(SERVER_TIME_HEADER);
            if (rawTime && /^\d+$/.test(rawTime)) options?.onServerTime?.(Number(rawTime));
          }
          if (requestInit?.method === "GET") options?.onReconnectResponse?.(response.status);
          else if (response.ok) {
            const replyId = response.headers.get("x-resumable-stream-id");
            if (replyId) options?.onReplyId?.(replyId);
          }
        }
        return response;
      }, (notSaved) => sends.record(prompt, notSaved === null ? { type: "settled" } : { type: "saved-nothing", error: notSaved }))(input, init);
    },
    prepareReconnectToStreamRequest: ({ body }) => {
      const replyId = typeof body?.replyId === "string" ? body.replyId : null;
      const query = replyId ? `?${new URLSearchParams({ replyId })}` : "";
      return { api: `/api/chats/${encodeURIComponent(chatId)}/stream${query}` };
    },
    // assistant-ui replaces the request id with its local thread id. The open chat id has to win.
    prepareSendMessagesRequest: ({ body, messages, trigger, messageId }) => ({
      body: {
        ...body,
        id: chatId,
        messages,
        trigger,
        messageId,
        regenerationId: trigger === "regenerate-message" ? generateId() : undefined,
        editMessageId: trigger === "submit-message" ? options?.editMessageId?.() ?? undefined : undefined,
        modelChoice: options?.modelChoice?.() ?? undefined,
        disabledTools: options?.disabledTools?.(),
      },
    }),
  });
  return Object.assign(transport, { sends });
}
