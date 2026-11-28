import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { mcpCalls } from "@/lib/db/schema";
import { invalid, notFound, readBody } from "@/lib/mcp/routes";
import { LIMITS, r } from "@/lib/route-schema";
import { sessionFrom, unauthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const paramsSchema = r.object({ id: r.text(LIMITS.id).min(1) });
// The answer only. The server loads the call, its arguments and its chat itself.
const bodySchema = r.object({ approved: r.boolean() }).strict();

type Context = { params: Promise<{ id: string }> };

// Records one answer for the owner's waiting call. Recording decisions arrives with the approval phase.
export async function POST(request: Request, context: Context) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success) return notFound();
  const body = await readBody(request);
  if (!body.ok) return body.response;
  if (!bodySchema.safeParse(body.json).success) return invalid();
  const call = getDb().select({ id: mcpCalls.id }).from(mcpCalls)
    .where(and(eq(mcpCalls.id, params.data.id), eq(mcpCalls.userId, session.user.id))).get();
  if (!call) return notFound();
  return Response.json({ error: "Approvals are not available yet." }, { status: 501 });
}
