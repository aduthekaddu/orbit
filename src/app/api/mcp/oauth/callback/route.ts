import { notFound } from "@/lib/mcp/routes";
import { r } from "@/lib/route-schema";
import { sessionFrom, unauthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = r.object({
  state: r.text(512).optional(),
  code: r.text(4096).optional(),
  error: r.text(200).optional(),
});

// The OAuth issuer returns here with a one-use state bound to the signed-in user. Until the OAuth phase stores a
// state, no callback matches one.
export async function GET(request: Request) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  const query = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success) return notFound();
  return notFound();
}
