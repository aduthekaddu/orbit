import { beginSignIn } from "@/lib/mcp/oauth";
import { invalid, notFound, viewerNetwork } from "@/lib/mcp/routes";
import { getServer } from "@/lib/mcp/store";
import { LIMITS, r } from "@/lib/route-schema";
import { sessionFrom, unauthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const paramsSchema = r.object({ id: r.text(LIMITS.id).min(1) });

type Context = { params: Promise<{ id: string }> };

const noStore = { "cache-control": "no-store" };

// Begins OAuth sign-in for the owner's server from this browser session. The browser gets only the authorization
// URL, after every URL discovery found passed the viewer's network policy.
export async function POST(request: Request, context: Context) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success) return notFound();
  const server = getServer(session.user.id, params.data.id);
  if (!server) return notFound();
  if (server.authKind !== "oauth") return invalid("This server does not use OAuth.");
  try {
    const started = await beginSignIn(server, session.session.id, viewerNetwork(session.user), request.signal);
    switch (started.kind) {
      case "started": return Response.json({ authorizationUrl: started.authorizationUrl }, { headers: noStore });
      case "stale": return Response.json({ error: "Connection changed" }, { status: 409, headers: noStore });
      case "failed": return Response.json({ error: started.error }, { status: 502, headers: noStore });
    }
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    throw error;
  }
}
