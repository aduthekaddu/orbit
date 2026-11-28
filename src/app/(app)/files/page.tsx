import { FileLibrary } from "@/components/files/file-library";
import { listFiles } from "@/lib/files/store";
import { requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function FilesPage() {
  const session = await requireUser();
  return <FileLibrary initial={listFiles(session.user.id)} />;
}
