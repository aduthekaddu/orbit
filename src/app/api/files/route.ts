import { FILE_ID, FILE_LIMITS } from "@/lib/files/limits";
import { listFiles, uploadFile, validCursor } from "@/lib/files/store";
import { LIMITS, r } from "@/lib/route-schema";
import { sessionFrom, unauthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const uploadQuery = r.object({
  name: r.text(FILE_LIMITS.rawNameChars),
  uploadKey: r.text(36).regex(FILE_ID),
});

const listQuery = r.object({
  q: r.text(LIMITS.query).optional(),
  cursor: r.text(64).refine(validCursor).optional(),
  chat: r.text(LIMITS.id).min(1).optional(),
});

const NO_STORE = { "cache-control": "private, no-store" };

function query(request: Request) {
  return Object.fromEntries(new URL(request.url).searchParams);
}

export async function GET(request: Request) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const parsed = listQuery.safeParse(query(request));
  if (!parsed.success) return Response.json({ error: "Invalid file search" }, { status: 400 });
  const { q, cursor, chat } = parsed.data;
  return Response.json(listFiles(session.user.id, { q, cursor, chatId: chat }), { headers: NO_STORE });
}

export async function POST(request: Request) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const parsed = uploadQuery.safeParse(query(request));
  if (!parsed.success) {
    await request.body?.cancel().catch(() => {});
    return Response.json({ error: "Invalid upload" }, { status: 400 });
  }
  const header = request.headers.get("content-length");
  const declared = header !== null && /^\d{1,16}$/.test(header) ? Number(header) : null;
  if (header !== null && declared === null) {
    await request.body?.cancel().catch(() => {});
    return Response.json({ error: "Invalid upload" }, { status: 400 });
  }
  const result = await uploadFile(session.user.id, {
    rawName: parsed.data.name,
    uploadKey: parsed.data.uploadKey,
    declaredLength: declared,
    body: request.body,
    signal: request.signal,
  });
  if ("receipt" in result) return Response.json(result.receipt, { status: result.status, headers: NO_STORE });
  const headers: Record<string, string> = { ...NO_STORE };
  if (result.retryAfter) headers["retry-after"] = String(result.retryAfter);
  return Response.json({ error: result.error }, { status: result.status, headers });
}
