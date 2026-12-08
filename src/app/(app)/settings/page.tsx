import { PageFrame } from "@/components/page/page-frame";
import { AppearanceSettings } from "@/components/settings/appearance-settings";
import { MemorySettings } from "@/components/settings/memory-settings";
import { ModelSettings } from "@/components/settings/model-settings";
import { SettingsForm } from "@/components/settings/settings-form";
import { SharedLinks } from "@/components/settings/shared-links";
import { getModelDefaults } from "@/lib/connections";
import { getInstance } from "@/lib/instance-settings";
import { policyFor } from "@/lib/policy";
import { getPreferences } from "@/lib/preferences";
import { publicConnections } from "@/lib/request-redactor";
import { requireUser } from "@/lib/session";
import { toolViewFor } from "@/lib/tools/status";
import { toPublicGithub } from "@/lib/user-github";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const { user } = await requireUser();
  const { memory, ...appearance } = getPreferences(user.id);
  const canManageConnections = policyFor(getInstance().hostingMode).mayCreateConnection(user);
  return (
    <PageFrame title="Settings">
      <AppearanceSettings initial={appearance} />
      <ModelSettings key={String(canManageConnections)} initialConnections={publicConnections(user)} initialDefaults={getModelDefaults(user.id)} canManageConnections={canManageConnections} />
      <MemorySettings initial={memory} tool={toolViewFor(user, "memory")} />
      <SharedLinks />
      <SettingsForm initial={toPublicGithub(user.id)} />
    </PageFrame>
  );
}
