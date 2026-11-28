import { discoverCatalog } from "@/lib/mcp/discover";
import { invalid, notFound, readBody, remoteFailure, viewerNetwork } from "@/lib/mcp/routes";
import { approveCatalog, getServer, recordDiscovery } from "@/lib/mcp/store";
import { MCP_EXPIRED_TEXT, type McpApprovalConflict, type McpServerResponse } from "@/lib/mcp/types";
import { LIMITS, r } from "@/lib/route-schema";
import { sessionFrom, unauthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const paramsSchema = r.object({ id: r.text(LIMITS.id).min(1) });
const bodySchema = r.object({
  candidateHash: r.text(64).regex(/^[0-9a-f]{64}$/),
  revision: r.number().int().min(1),
});

type Context = { params: Promise<{ id: string }> };

// Re-lists the tools on the current connection and publishes them only when they match the reviewed list and
// revision. A stale review gets 409 with the fresh list and its diff.
export async function POST(request: Request, context: Context) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success) return notFound();
  const body = await readBody(request);
  if (!body.ok) return body.response;
  const parsed = bodySchema.safeParse(body.json);
  if (!parsed.success) return invalid();
  const userId = session.user.id;
  const server = getServer(userId, params.data.id);
  if (!server) return notFound();
  try {
    const discovery = await discoverCatalog(server, viewerNetwork(session.user), request.signal);
    if (!discovery.ok) {
      const written = recordDiscovery(userId, server.id, server.revision, discovery);
      return written.kind === "missing" ? notFound() : remoteFailure(discovery.code);
    }
    const approval = approveCatalog(userId, server.id, server.revision, parsed.data, discovery);
    switch (approval.kind) {
      case "approved": return Response.json({ server: approval.server } satisfies McpServerResponse);
      case "invalid": return remoteFailure("invalid");
      case "conflict": return Response.json({ error: MCP_EXPIRED_TEXT["catalog-changed"], ...approval.candidate } satisfies McpApprovalConflict, { status: 409 });
      case "stale": return Response.json({ error: "Connection changed" }, { status: 409 });
      case "missing": return notFound();
    }
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    throw error;
  }
}
