import { invalid, notFound, readBody, viewerNetwork } from "@/lib/mcp/routes";
import { deleteServer, updateServer } from "@/lib/mcp/store";
import { MCP_AUTH_KINDS, MCP_LIMITS, type McpServerResponse } from "@/lib/mcp/types";
import { LIMITS, r } from "@/lib/route-schema";
import { sessionFrom, unauthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const paramsSchema = r.object({ id: r.text(LIMITS.id).min(1) });

const patchSchema = r.object({
  label: r.requiredText(MCP_LIMITS.label).optional(),
  url: r.requiredText(MCP_LIMITS.url).optional(),
  authKind: r.enum(MCP_AUTH_KINDS).optional(),
  bearerToken: r.requiredText(MCP_LIMITS.bearer).optional(),
}).refine((patch) => Object.values(patch).some((value) => value !== undefined));

type Context = { params: Promise<{ id: string }> };

// A new label keeps the reviewed tools. A new URL or auth starts the server over: test and approve it again.
export async function PATCH(request: Request, context: Context) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success) return notFound();
  const body = await readBody(request);
  if (!body.ok) return body.response;
  const parsed = patchSchema.safeParse(body.json);
  if (!parsed.success) return invalid("Check the label, URL and auth.");
  const saved = updateServer(session.user.id, params.data.id, viewerNetwork(session.user), parsed.data);
  if (saved.ok) return Response.json({ server: saved.server } satisfies McpServerResponse);
  if (saved.reason === "invalid") return invalid(saved.error);
  return notFound();
}

export async function DELETE(request: Request, context: Context) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success || !deleteServer(session.user.id, params.data.id)) return notFound();
  return new Response(null, { status: 204 });
}
