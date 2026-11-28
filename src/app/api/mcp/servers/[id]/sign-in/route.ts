import { invalid, notFound } from "@/lib/mcp/routes";
import { getServer } from "@/lib/mcp/store";
import { MCP_ERROR_TEXT } from "@/lib/mcp/types";
import { LIMITS, r } from "@/lib/route-schema";
import { sessionFrom, unauthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const paramsSchema = r.object({ id: r.text(LIMITS.id).min(1) });

type Context = { params: Promise<{ id: string }> };

// Starts OAuth sign-in for the owner's server. The authorization flow arrives with the OAuth phase.
export async function POST(request: Request, context: Context) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success) return notFound();
  const server = getServer(session.user.id, params.data.id);
  if (!server) return notFound();
  if (server.authKind !== "oauth") return invalid("This server does not use OAuth.");
  return Response.json({ error: MCP_ERROR_TEXT["sign-in"] }, { status: 501 });
}
