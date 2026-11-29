import { readBody, viewerNetwork } from "@/lib/mcp/routes";
import { createServer, listServerViews } from "@/lib/mcp/store";
import { MCP_AUTH_KINDS, MCP_LIMITS, type McpCreatedResponse, type McpServersResponse } from "@/lib/mcp/types";
import { r } from "@/lib/route-schema";
import { sessionFrom, unauthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const postSchema = r.object({
  label: r.requiredText(MCP_LIMITS.label),
  url: r.requiredText(MCP_LIMITS.url),
  authKind: r.enum(MCP_AUTH_KINDS),
  bearerToken: r.requiredText(MCP_LIMITS.bearer).optional(),
});

export async function GET(request: Request) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  return Response.json({ servers: listServerViews(session.user.id) } satisfies McpServersResponse);
}

// Saving checks the URL against the viewer's network and contacts nobody. Testing the connection is a separate step.
export async function POST(request: Request) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const body = await readBody(request);
  if (!body.ok) return body.response;
  const parsed = postSchema.safeParse(body.json);
  if (!parsed.success) return Response.json({ error: "Check the label, URL and auth." }, { status: 400 });
  const saved = createServer(session.user.id, viewerNetwork(session.user), parsed.data);
  if (saved.ok) return Response.json({ id: saved.server.id, server: saved.server } satisfies McpCreatedResponse, { status: 201 });
  if (saved.reason === "limit") return Response.json({ error: `You can connect up to ${MCP_LIMITS.servers} servers.` }, { status: 409 });
  if (saved.reason === "invalid") return Response.json({ error: saved.error }, { status: 400 });
  return Response.json({ error: "Not found" }, { status: 404 });
}
