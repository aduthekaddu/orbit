import { redirect } from "next/navigation";
import { draftPath, newDraftId } from "@/lib/home-path";
import { requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function NewChatPage() {
  await requireUser();
  redirect(draftPath(newDraftId()));
}
