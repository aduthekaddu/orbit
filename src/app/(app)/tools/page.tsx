import { McpServers, type McpSignInReturn } from "@/components/tools/mcp-servers";
import { ToolsList } from "@/components/tools/tools-list";
import { SIGN_IN_FLAG } from "@/lib/mcp/oauth";
import { listServerViews } from "@/lib/mcp/store";
import type { McpServerView } from "@/lib/mcp/types";
import { requireUser } from "@/lib/session";
import { listToolViews } from "@/lib/tools/status";

export const dynamic = "force-dynamic";

type Query = Record<string, string | string[] | undefined>;

// The OAuth callback returns here with `?mcpSignIn=done|failed&server=<id>`. Only one of this user's servers opens.
function signInReturn(query: Query, servers: readonly McpServerView[]): McpSignInReturn | null {
  const result = query[SIGN_IN_FLAG];
  if (result !== "done" && result !== "failed") return null;
  const server = servers.find((entry) => entry.id === query.server);
  return { result, serverId: server?.id ?? null };
}

export default async function ToolsPage({ searchParams }: { searchParams: Promise<Query> }) {
  const { user } = await requireUser();
  const servers = listServerViews(user.id);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
      <div className="mx-auto flex w-full max-w-page flex-col gap-6 px-4 pt-6 pb-10 sm:px-6 sm:pt-10">
        <h1 className="text-xl font-semibold tracking-tight">Tools</h1>
        <ToolsList initial={listToolViews(user)} />
        <McpServers initial={servers} signIn={signInReturn(await searchParams, servers)} />
      </div>
    </div>
  );
}
