import { r } from "./route-schema";

/**
 * The body of a refused or failed `POST /api/chat`. `saved` describes the request's incoming prompt, its last user
 * message, and nothing else a request may have written: `true` when the chat holds that prompt id in its messages,
 * `false` when it does not, so the browser may take the prompt off its thread and give its text back. The route reads
 * it from the database when it builds the answer, so a replay of a prompt an earlier submission saved says `true`, and a
 * write that rolled back says `false`. A body the route cannot read names no prompt, so it says `false`. An answer
 * with no flag did not come from the route, as with a gateway error, and the outcome is unknown. So does a 401, which
 * the sign-in check answers before the route runs and which means the user has to sign in again anyway.
 */
export const chatRefusal = r.object({ error: r.text(1_000), saved: r.boolean().optional() });

export function refusal(error: string, status: number, saved: boolean) {
  return Response.json({ error, saved }, { status });
}
