import { z } from "zod";
import { requestJson, type RequestHandlers } from "@/lib/request-json";
import { chatShareResponseSchema, sharePreviewSchema, shareResponseSchema, shareRevisionTag, type ChatShareState, type PublishedShare, type ShareExpiry, type SharePreview } from "@/lib/share/contract";

type Handlers<T> = Omit<RequestHandlers<T>, "parse">;

const shareUrl = (chatId: string) => `/api/chats/${encodeURIComponent(chatId)}/share`;

function sendJson(method: "POST" | "PUT", body: unknown, signal: AbortSignal, headers?: Record<string, string>): RequestInit {
  return { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal };
}

export function requestLink(chatId: string, signal: AbortSignal, handlers: Handlers<ChatShareState>) {
  return requestJson(shareUrl(chatId), { signal }, { parse: chatShareResponseSchema, ...handlers });
}

export function requestPreview(chatId: string, leafId: string, signal: AbortSignal, handlers: Handlers<SharePreview>) {
  return requestJson(`${shareUrl(chatId)}/preview`, sendJson("POST", { leafId }, signal), { parse: sharePreviewSchema, ...handlers });
}

export function requestPublish(
  chatId: string,
  { revision, ...body }: { leafId: string; expiry: ShareExpiry; previewHash: string; revision: number },
  signal: AbortSignal,
  handlers: Handlers<PublishedShare>,
) {
  return requestJson(shareUrl(chatId), sendJson("PUT", body, signal, { "if-match": shareRevisionTag(revision) }), { parse: shareResponseSchema, ...handlers });
}

/** The chat's Share dialog and the Settings list both revoke through here. The server answers 204 with no body. */
export function requestRevoke(chatId: string, revision: number, signal: AbortSignal, handlers: Handlers<undefined>) {
  return requestJson(shareUrl(chatId), { method: "DELETE", headers: { "if-match": shareRevisionTag(revision) }, signal }, { parse: z.undefined(), ...handlers });
}
