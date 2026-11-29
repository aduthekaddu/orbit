import { LIMITS, readJsonBody } from "../route-schema";

export const SHARE_NO_STORE = { "Cache-Control": "no-store" };
export const shareNotFound = () => Response.json({ error: "Not found" }, { status: 404 });

type BodySchema<T> = { safeParse(input: unknown): { success: true; data: T } | { success: false } };

export async function readShareBody<T>(request: Request, schema: BodySchema<T>) {
  const body = await readJsonBody(request, LIMITS.shareRequestBytes);
  if (!body.ok && body.reason === "too-large") {
    return { ok: false, response: Response.json({ error: "Request body is too large." }, { status: 413 }) } as const;
  }
  const parsed = body.ok ? schema.safeParse(body.json) : null;
  if (!parsed?.success) {
    return { ok: false, response: Response.json({ error: "Invalid share request" }, { status: 400 }) } as const;
  }
  return { ok: true, data: parsed.data } as const;
}

export function shareSnapshotError(kind: "not-found" | "too-large") {
  return kind === "not-found" ? shareNotFound() : Response.json({ error: "Share snapshot is too large." }, { status: 413 });
}
