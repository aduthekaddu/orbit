import { getChatForUser } from "@/lib/messages";
import { LIMITS, r } from "@/lib/route-schema";
import { sessionFrom, unauthorized } from "@/lib/session";
import { SHARE_EXPIRIES, SHARE_HASH_PATTERN, SHARE_LINK_CHANGED, shareRevisionTag } from "@/lib/share/contract";
import { SHARE_NO_STORE, readShareBody, shareNotFound, shareSnapshotError } from "@/lib/share/owner-http";
import { chatShare, publishShare, revokeShare } from "@/lib/share/store";

const paramsSchema = r.object({ id: r.text(LIMITS.id).min(1) });
const revisionSchema = r.text(18).regex(/^"(0|[1-9][0-9]*)"$/)
  .transform((tag) => Number(tag.slice(1, -1))).pipe(r.number().int().nonnegative());
const publishSchema = r.strictObject({
  leafId: r.text(LIMITS.id).min(1),
  expiry: r.enum(SHARE_EXPIRIES),
  previewHash: r.text(LIMITS.shareHash).length(LIMITS.shareHash).regex(SHARE_HASH_PATTERN),
});

type ChatParams = { params: Promise<{ id: string }> };

function readRevision(request: Request) {
  const header = request.headers.get("if-match");
  if (header === null) {
    return { ok: false, response: Response.json({ error: "Share revision required" }, { status: 428, headers: SHARE_NO_STORE }) } as const;
  }
  const parsed = revisionSchema.safeParse(header);
  if (!parsed.success) {
    return { ok: false, response: Response.json({ error: "Invalid share revision" }, { status: 400 }) } as const;
  }
  return { ok: true, revision: parsed.data } as const;
}

const revisionHeaders = (revision: number) => ({ ...SHARE_NO_STORE, ETag: shareRevisionTag(revision) });
const staleLink = () => Response.json({ error: SHARE_LINK_CHANGED }, { status: 412, headers: SHARE_NO_STORE });

export async function GET(request: Request, context: ChatParams) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success) return shareNotFound();
  const result = chatShare({ chatId: params.data.id, userId: session.user.id });
  if (result.kind !== "found") return shareNotFound();
  const { revision, share } = result;
  return Response.json({ revision, share }, { headers: revisionHeaders(revision) });
}

export async function PUT(request: Request, context: ChatParams) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success) return shareNotFound();
  const chatId = params.data.id;
  const userId = session.user.id;
  if (!getChatForUser(chatId, userId)) return shareNotFound();
  const input = await readShareBody(request, publishSchema);
  if (!input.ok) return input.response;
  const match = readRevision(request);
  if (!match.ok) return match.response;

  const result = publishShare({ ...input.data, revision: match.revision, chatId, userId });
  if (result.kind === "stale") return staleLink();
  if (result.kind === "changed") {
    return Response.json({ error: "Preview changed", ...result.preview }, { status: 409, headers: SHARE_NO_STORE });
  }
  if (result.kind !== "published") return shareSnapshotError(result.kind);
  const { revision, share } = result;
  return Response.json({ revision, share }, { headers: revisionHeaders(revision) });
}

export async function DELETE(request: Request, context: ChatParams) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success) return shareNotFound();
  const chatId = params.data.id;
  const userId = session.user.id;
  if (!getChatForUser(chatId, userId)) return shareNotFound();
  const match = readRevision(request);
  if (!match.ok) return match.response;
  const result = revokeShare({ revision: match.revision, chatId, userId });
  if (result.kind === "not-found") return shareNotFound();
  if (result.kind === "stale") return staleLink();
  return new Response(null, { status: 204, headers: revisionHeaders(result.revision) });
}
