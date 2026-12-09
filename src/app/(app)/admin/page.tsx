import { PageFrame } from "@/components/page/page-frame";
import { AdminForm } from "@/components/admin/admin-form";
import { toPublicInstance } from "@/lib/instance-settings";
import { requireAdminPage } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const { user } = await requireAdminPage();
  return (
    <PageFrame title="Admin">
      <AdminForm initial={toPublicInstance(user.id)} />
    </PageFrame>
  );
}
