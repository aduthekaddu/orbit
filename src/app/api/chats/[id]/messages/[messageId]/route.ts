import { getChatForUser, touchChat, updateMessageText } from "@/lib/messages";
import { LIMITS, r, readJsonBody } from "@/lib/route-schema";
import { sessionFrom, unauthorized } from "@/lib/session";
import { requestRedactor } from "@/lib/request-redactor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const patchSchema = r.object({
  text: r.requiredText(LIMITS.assistantText),
  partIndex: r.number().int().nonnegative().optional(),
});

// The longest text, with every character written as a six-byte JSON escape, plus room for the other fields.
const PATCH_BYTES = LIMITS.assistantText * 6 + 1024;

const paramsSchema = r.object({
  id: r.text(LIMITS.id).min(1),
  messageId: r.text(LIMITS.id).min(1),
});

export async function PATCH(request: Request, context: { params: Promise<{ id: string; messageId: string }> }) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success) return Response.json({ error: "Not found" }, { status: 404 });
  const { id, messageId } = params.data;
  const chat = getChatForUser(id, session.user.id);
  if (!chat) return Response.json({ error: "Not found" }, { status: 404 });
  const body = await readJsonBody(request, PATCH_BYTES);
  if (!body.ok) {
    if (body.reason === "too-large") return Response.json({ error: "Request body is too large." }, { status: 413 });
    return Response.json({ error: "Invalid message text" }, { status: 400 });
  }
  const parsed = patchSchema.safeParse(body.json);
  if (!parsed.success) return Response.json({ error: "Invalid message text" }, { status: 400 });
  const redact = requestRedactor(session.user);
  if (!updateMessageText(chat.id, messageId, parsed.data.text, redact, parsed.data.partIndex)) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  touchChat(chat.id);
  return Response.json({ ok: true });
}
