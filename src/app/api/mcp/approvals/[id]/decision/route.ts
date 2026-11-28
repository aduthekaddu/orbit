import { callView, decideCall } from "@/lib/mcp/calls";
import { invalid, notFound, readBody } from "@/lib/mcp/routes";
import type { McpDecisionResponse } from "@/lib/mcp/types";
import { requestRedactor } from "@/lib/request-redactor";
import { LIMITS, r } from "@/lib/route-schema";
import { sessionFrom, unauthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const paramsSchema = r.object({ id: r.text(LIMITS.id).min(1) });
// The answer only. The server loads the call, its arguments and its chat itself.
const bodySchema = r.object({ approved: r.boolean() }).strict();

type Context = { params: Promise<{ id: string }> };

const ALREADY_ANSWERED = "Already answered";

/**
 * Records one answer for the owner's waiting Ask call. 200 with the stored call when the answer is recorded, or
 * when the same answer was recorded before; 409 with it when the call was answered the other way or can no longer
 * be answered. Another user's call, or an unknown id, is 404. Nothing here sends the call: only the chat does.
 */
export async function POST(request: Request, context: Context) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success) return notFound();
  const body = await readBody(request);
  if (!body.ok) return body.response;
  const parsed = bodySchema.safeParse(body.json);
  if (!parsed.success) return invalid();
  const decision = decideCall(session.user.id, params.data.id, parsed.data.approved);
  if (decision.kind === "missing") return notFound();
  const call = requestRedactor(session.user).value(callView(decision.row)) as McpDecisionResponse["call"];
  if (decision.kind === "recorded") return Response.json({ call } satisfies McpDecisionResponse);
  const error = decision.conflict ? ALREADY_ANSWERED : call.text;
  return Response.json({ call, error } satisfies McpDecisionResponse, { status: 409 });
}
