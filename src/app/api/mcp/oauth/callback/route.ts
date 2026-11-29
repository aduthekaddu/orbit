import { completeSignIn, orbitUrl, SIGN_IN_FLAG, type SignInEnd } from "@/lib/mcp/oauth";
import { viewerNetwork } from "@/lib/mcp/routes";
import { r } from "@/lib/route-schema";
import { sessionFrom, unauthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = r.object({
  state: r.text(512).optional(),
  code: r.text(4096).optional(),
  error: r.text(200).optional(),
  iss: r.text(2000).optional(),
});

// Back to Tools on Orbit's own origin, never to a URL from the request. `server` names the owner's server when the
// state matched one.
function backToTools(outcome: SignInEnd): Response {
  const target = orbitUrl("/tools");
  target.searchParams.set(SIGN_IN_FLAG, outcome.kind === "signed-in" ? "done" : "failed");
  if (outcome.serverId) target.searchParams.set("server", outcome.serverId);
  // next.config.ts sets Referrer-Policy: same-origin on every path and replaces a route's own value. A redirect hop
  // never becomes a referrer, so the callback URL and its code are not sent on.
  return new Response(null, { status: 303, headers: { location: target.href, "cache-control": "no-store" } });
}

// The OAuth issuer returns here. The state is bound to the signed-in user and the session that began sign-in, and it
// is spent once. A failed, foreign or replayed callback sends no token and returns to Tools with a sign-in error.
export async function GET(request: Request) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const query = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success) return backToTools({ kind: "failed" });
  return backToTools(await completeSignIn({
    userId: session.user.id, sessionId: session.session.id, network: viewerNetwork(session.user), ...query.data,
  }));
}
