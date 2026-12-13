import { r } from "./route-schema";

/**
 * The body of a refused or failed `POST /api/chat`. `saved` describes the request's incoming prompt, its last user
 * message, and nothing else a request may have written: `true` when the chat holds that prompt id in its messages,
 * `false` when it does not, so the browser may take the prompt off its thread and give its text back. The route reads
 * it from the database when it builds the answer, so a replay of a prompt an earlier submission saved says `true`, and a
 * write that rolled back says `false`. A failed session check or an unreadable body stops the send before any write,
 * so it says `false`. Without the flag, as with a gateway error, the outcome is unknown.
 */
export const chatRefusal = r.object({ error: r.text(1_000), saved: r.boolean().optional() });

export function refusal(error: string, status: number, saved: boolean) {
  return Response.json({ error, saved }, { status });
}

export function unauthorizedChat() {
  return refusal("Unauthorized", 401, false);
}
