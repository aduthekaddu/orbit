import { claimConnectionTest, discoverCatalog } from "@/lib/mcp/discover";
import { notFound, remoteFailure, viewerNetwork } from "@/lib/mcp/routes";
import { candidateView, getServer, recordDiscovery } from "@/lib/mcp/store";
import type { McpCandidateView } from "@/lib/mcp/types";
import { LIMITS, r } from "@/lib/route-schema";
import { sessionFrom, unauthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const paramsSchema = r.object({ id: r.text(LIMITS.id).min(1) });

type Context = { params: Promise<{ id: string }> };

// Lists the server's tools for review. It never calls a tool and never publishes the list: only approval does.
export async function POST(request: Request, context: Context) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success) return notFound();
  const userId = session.user.id;
  const server = getServer(userId, params.data.id);
  if (!server) return notFound();
  const claim = claimConnectionTest(userId, server.id, server.revision);
  if (!claim.ok) {
    return Response.json({ error: "Wait a moment before testing again." }, { status: 429, headers: { "Retry-After": String(claim.retryAfter) } });
  }
  try {
    const discovery = await discoverCatalog(server, viewerNetwork(session.user), request.signal);
    const written = recordDiscovery(userId, server.id, server.revision, discovery.ok ? { ok: true, catalog: discovery } : discovery);
    if (written.kind === "missing") return notFound();
    if (written.kind === "stale") return Response.json({ error: "Connection changed" }, { status: 409 });
    if (written.kind === "invalid") return remoteFailure("invalid");
    if (!discovery.ok) return remoteFailure(discovery.code);
    return Response.json(candidateView(written.server, discovery) satisfies McpCandidateView);
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    throw error;
  } finally {
    claim.release();
  }
}
