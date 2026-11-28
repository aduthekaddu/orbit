import { FILE_ID } from "@/lib/files/limits";
import { deleteFile, openFile, removePending } from "@/lib/files/store";
import { r } from "@/lib/route-schema";
import { sessionFrom, unauthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

const paramsSchema = r.object({ id: r.text(36).regex(FILE_ID) });
const getQuery = r.object({ preview: r.literal("1").optional() });
const deleteQuery = r.object({ if: r.literal("pending").optional() });

// An absent id and another account's id answer the same, so a response never says whose file an id is.
const notFound = () => Response.json({ error: "Not found" }, { status: 404, headers: { "cache-control": "private, no-store" } });

function query(request: Request) {
  return Object.fromEntries(new URL(request.url).searchParams);
}

// A header value is ASCII. The quoted name drops what it cannot carry; filename* keeps the whole name.
function disposition(type: "inline" | "attachment", name: string) {
  const fallback = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "file";
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export async function GET(request: Request, context: Context) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const params = paramsSchema.safeParse(await context.params);
  const options = getQuery.safeParse(query(request));
  if (!params.success || !options.success) return notFound();
  const opened = openFile(session.user.id, params.data.id);
  if (!opened) return notFound();
  const { row, body } = opened;
  // Only a raster image the upload sniffed opens in place. An SVG is text and always downloads.
  const inline = options.data.preview === "1" && row.kind === "image";
  return new Response(body, {
    headers: {
      "content-type": row.kind === "text" ? "text/plain; charset=utf-8" : row.mediaType,
      "content-length": String(row.size),
      "content-disposition": disposition(inline ? "inline" : "attachment", row.name),
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
}

export async function DELETE(request: Request, context: Context) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const params = paramsSchema.safeParse(await context.params);
  const options = deleteQuery.safeParse(query(request));
  if (!params.success || !options.success) return notFound();
  if (options.data.if === "pending") {
    const outcome = removePending(session.user.id, params.data.id);
    if (outcome === "not-found") return notFound();
    if (outcome === "sent") return Response.json({ error: "This file is part of a sent message." }, { status: 409 });
    return new Response(null, { status: 204 });
  }
  if (!deleteFile(session.user.id, params.data.id)) return notFound();
  return new Response(null, { status: 204 });
}
