import { redirect } from "next/navigation";
import { homePath, newDraftId } from "@/lib/home-path";
import { listChats } from "@/lib/messages";
import { requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const session = await requireUser();
  // Straight to a draft instead of through /new, so a first visit takes one redirect.
  redirect(homePath(listChats(session.user.id), newDraftId()));
}
