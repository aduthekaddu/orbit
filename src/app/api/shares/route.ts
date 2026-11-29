import { sessionFrom, unauthorized } from "@/lib/session";
import { SHARE_NO_STORE } from "@/lib/share/owner-http";
import { listShares } from "@/lib/share/store";

export async function GET(request: Request) {
  const session = await sessionFrom(request);
  if (!session) return unauthorized();
  return Response.json({ shares: listShares(session.user.id) }, { headers: SHARE_NO_STORE });
}
