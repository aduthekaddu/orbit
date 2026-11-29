import { LIMITS, r } from "@/lib/route-schema";
import { sessionFrom, unauthorized } from "@/lib/session";
import { SHARE_EXPIRIES, SHARE_HASH_PATTERN } from "@/lib/share/contract";
import { SHARE_NO_STORE, readShareBody, shareNotFound, shareSnapshotError } from "@/lib/share/owner-http";
import { chatShare, publishShare, revokeShare } from "@/lib/share/store";

const paramsSchema = r.object({ id: r.text(LIMITS.id).min(1) });
const publishSchema = r.strictObject({
  leafId: r.text(LIMITS.id).min(1),
  expiry: r.enum(SHARE_EXPIRIES),
  previewHash: r.text(LIMITS.shareHash).length(LIMITS.shareHash).regex(SHARE_HASH_PATTERN),
});

type ChatParams = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: ChatParams) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success) return shareNotFound();
  const result = chatShare({ chatId: params.data.id, userId: session.user.id });
  if (result.kind !== "found") return shareNotFound();
  return Response.json({ share: result.share }, { headers: SHARE_NO_STORE });
}

export async function PUT(request: Request, context: ChatParams) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success) return shareNotFound();
  const input = await readShareBody(request, publishSchema);
  if (!input.ok) return input.response;

  const result = publishShare({ ...input.data, chatId: params.data.id, userId: session.user.id });
  if (result.kind === "changed") {
    return Response.json({ error: "Preview changed", ...result.preview }, { status: 409, headers: SHARE_NO_STORE });
  }
  if (result.kind !== "published") return shareSnapshotError(result.kind);
  return Response.json({ share: result.share }, { headers: SHARE_NO_STORE });
}

export async function DELETE(request: Request, context: ChatParams) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success || !revokeShare({ chatId: params.data.id, userId: session.user.id })) return shareNotFound();
  return new Response(null, { status: 204, headers: SHARE_NO_STORE });
}
