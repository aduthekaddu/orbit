import { cookies } from "next/headers";
import { AppShell } from "@/components/shell/app-shell";
import { todayIn } from "@/components/shell/chat-groups";
import { parseTimeZone, SIDEBAR_COOKIE, TIME_ZONE_COOKIE } from "@/components/shell/sidebar-cookie";
import { TooltipProvider } from "@/components/ui/tooltip";
import { listChats } from "@/lib/messages";
import { requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await requireUser();
  const chats = listChats(session.user.id);
  const jar = await cookies();
  const collapsed = jar.get(SIDEBAR_COOKIE)?.value === "collapsed";
  const timeZone = parseTimeZone(jar.get(TIME_ZONE_COOKIE)?.value);
  return (
    <TooltipProvider>
      <AppShell chats={chats} accountId={session.user.id} email={session.user.email} role={session.user.role} initialCollapsed={collapsed} today={timeZone ? todayIn(timeZone, Date.now()) : null}>
        {children}
      </AppShell>
    </TooltipProvider>
  );
}
