import { invalid, notFound, readBody } from "@/lib/mcp/routes";
import { setToolMode } from "@/lib/mcp/store";
import { MCP_EXPIRED_TEXT, MCP_LIMITS, MCP_TOOL_MODES, type McpServerResponse } from "@/lib/mcp/types";
import { LIMITS, r } from "@/lib/route-schema";
import { sessionFrom, unauthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const paramsSchema = r.object({ id: r.text(LIMITS.id).min(1) });
const bodySchema = r.object({
  toolName: r.text(MCP_LIMITS.toolName).min(1), mode: r.enum(MCP_TOOL_MODES),
  approvedHash: r.text(64).regex(/^[0-9a-f]{64}$/), revision: r.number().int().min(1),
});

type Context = { params: Promise<{ id: string }> };

// Off, Ask or Always for one reviewed tool. A change expires that tool's unsent calls in the same write.
export async function PUT(request: Request, context: Context) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success) return notFound();
  const body = await readBody(request);
  if (!body.ok) return body.response;
  const parsed = bodySchema.safeParse(body.json);
  if (!parsed.success) return invalid();
  const saved = setToolMode(session.user.id, params.data.id, parsed.data);
  if (saved.kind === "stale") return Response.json({ error: MCP_EXPIRED_TEXT["catalog-changed"] }, { status: 409 });
  return saved.kind === "saved" ? Response.json({ server: saved.server } satisfies McpServerResponse) : notFound();
}
