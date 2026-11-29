import { LIMITS, r } from "@/lib/route-schema";
import { sessionFrom, unauthorized } from "@/lib/session";
import { SHARE_NO_STORE, readShareBody, shareNotFound, shareSnapshotError } from "@/lib/share/owner-http";
import { previewShare } from "@/lib/share/store";

const paramsSchema = r.object({ id: r.text(LIMITS.id).min(1) });
const previewSchema = r.strictObject({ leafId: r.text(LIMITS.id).min(1) });

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success) return shareNotFound();
  const input = await readShareBody(request, previewSchema);
  if (!input.ok) return input.response;

  const result = previewShare({ ...input.data, chatId: params.data.id, userId: session.user.id });
  if (result.kind !== "preview") return shareSnapshotError(result.kind);
  return Response.json(result.preview, { headers: SHARE_NO_STORE });
}
