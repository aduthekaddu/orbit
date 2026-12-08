"use client";

import { useEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { BrainIcon, CubeIcon, GearSixIcon, PaperclipIcon, MagnifyingGlassIcon, NotePencilIcon, ShieldCheckIcon, SidebarSimpleIcon, SignOutIcon, WarningCircleIcon, WrenchIcon } from "@phosphor-icons/react";
import { forgetDrafts } from "@/lib/composer-drafts";
import { homePath, newDraftId } from "@/lib/home-path";
import { idleSubmit, submitTransition } from "@/lib/submit-state";
import type { Role } from "@/lib/session";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { OrbitMark } from "@/components/orbit-mark";
import { groupChatsByRecency, type Today } from "@/components/shell/chat-groups";
import { subscribeToday, todaySnapshot } from "@/components/shell/today";
import { ShortcutKbd } from "@/components/shell/shortcuts";
import { useAnyLeaving, useLeaving } from "@/components/shell/leaving";
import { preloadPalette } from "@/components/shell/command-palette";
import { ChatRow, focusChatRow, type ChatSummary, type DeleteInput, type NavigateEvent } from "./chat-row-menu";

// Hydration reuses the server's day, so the first browser render matches the server HTML.
function useToday(serverToday: Today | null) {
  return useSyncExternalStore(subscribeToday, todaySnapshot, () => serverToday);
}

const footerLinkClass =
  "flex h-8 items-center gap-2 rounded-md px-1.5 text-sm transition-colors pointer-coarse:h-11";

function HomeLink({ href, onNavigate }: { href: string; onNavigate: (href: string, event: NavigateEvent) => void }) {
  const leaving = useLeaving(href);
  const anyLeaving = useAnyLeaving();
  return (
    <Link
      href={href}
      data-home-link=""
      onNavigate={(event) => onNavigate(href, event)}
      aria-busy={leaving || undefined}
      className={cn("mr-auto flex items-center gap-2 rounded-md px-1 py-1", leaving && "bg-fill-selected")}
    >
      <OrbitMark className="size-5" busy={anyLeaving} />
      <span className="text-sm font-medium tracking-tight">orbit</span>
    </Link>
  );
}

function NewChatButton({ onClick }: { onClick: () => void }) {
  const leaving = useLeaving("/new");
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          onClick={onClick}
          aria-label="New chat"
          aria-busy={leaving || undefined}
          className={cn("text-muted-foreground hover:text-foreground", leaving && "bg-fill-selected text-foreground transition-none")}
        >
          <NotePencilIcon weight="light" className="size-[18px]" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="flex items-center gap-2">
        New chat <ShortcutKbd name="newChat" />
      </TooltipContent>
    </Tooltip>
  );
}

function FooterLink({ href, label, Icon, onNavigate }: {
  href: string;
  label: string;
  Icon: typeof BrainIcon;
  onNavigate: (href: string, event: NavigateEvent) => void;
}) {
  const pathname = usePathname();
  const leaving = useLeaving(href);
  return (
    <Link
      href={href}
      onNavigate={(event) => onNavigate(href, event)}
      aria-current={pathname === href ? "page" : undefined}
      aria-busy={leaving || undefined}
      className={cn(
        footerLinkClass,
        pathname === href || leaving ? "bg-fill-selected text-foreground" : "text-muted-foreground hover:bg-fill-hover hover:text-foreground",
        // A press shows at once. A fade would keep the old fill on screen for the first frames after the tap.
        leaving && "transition-none",
      )}
    >
      <Icon weight="light" className="size-[18px] shrink-0" />
      {label}
    </Link>
  );
}

export function Sidebar({
  chats,
  serverToday,
  email,
  role,
  onNewChat,
  onSearch,
  onRename,
  onDelete,
  beforeSignOut,
  onCollapse,
  onNavigate,
}: {
  chats: ChatSummary[];
  /** The reader's day in the server render, or null when the server does not know the reader's zone. */
  serverToday: Today | null;
  email: string;
  role: Role;
  onNewChat: () => void;
  onSearch: () => void;
  onRename: (chat: ChatSummary, title: string) => void;
  onDelete: (chat: ChatSummary, input: DeleteInput) => void;
  /** Runs before Sign out ends the session. */
  beforeSignOut: () => Promise<boolean>;
  onCollapse?: () => void;
  /** Called when a link is followed, including the current page's. `event.preventDefault()` takes the navigation over. */
  onNavigate: (href: string, event: NavigateEvent) => void;
}) {
  const pathname = usePathname();
  const today = useToday(serverToday);
  // A link to `/` would show an empty page while `/` redirects, so the link names its target. The server and the
  // browser would mint different draft ids, so the id comes after hydration, and each page gets a fresh one.
  const [draftId, setDraftId] = useState<string | null>(null);
  useEffect(() => setDraftId(newDraftId()), [pathname]);
  const homeHref = draftId === null ? "/" : homePath(chats, draftId);
  const groups = today === null ? [{ label: null, chats }] : groupChatsByRecency(chats, today);

  function remove(chat: ChatSummary, active: boolean, input: DeleteInput) {
    const order = groups.flatMap((group) => group.chats);
    const index = order.findIndex((item) => item.id === chat.id);
    const neighbor = order[index + 1] ?? order[index - 1];
    onDelete(chat, input);
    if (input === "pointer" && !active && neighbor) window.setTimeout(() => focusChatRow(neighbor.id), 0);
  }

  // Every row gets these same functions, so a memoized row skips the render when only another row changed. They call
  // the latest props, which a row reads only from its events.
  const latest = useRef({ onNavigate, onRename, remove });
  useLayoutEffect(() => {
    latest.current = { onNavigate, onRename, remove };
  });
  const [rowHandlers] = useState(() => ({
    navigate: (href: string, event: NavigateEvent) => latest.current.onNavigate(href, event),
    rename: (chat: ChatSummary, title: string) => latest.current.onRename(chat, title),
    remove: (chat: ChatSummary, active: boolean, input: DeleteInput) => latest.current.remove(chat, active, input),
  }));

  return (
    <div className="flex h-full w-64 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-1 pr-2 pl-3 pointer-coarse:h-14">
        <HomeLink href={homeHref} onNavigate={onNavigate} />
        {onCollapse && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" onClick={onCollapse} aria-label="Close sidebar" className="text-muted-foreground hover:text-foreground">
                <SidebarSimpleIcon weight="light" className="size-[18px]" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="flex items-center gap-2">
              Close sidebar <ShortcutKbd name="sidebar" />
            </TooltipContent>
          </Tooltip>
        )}
        <NewChatButton onClick={onNewChat} />
      </div>

      <button
        type="button"
        onClick={onSearch}
        onPointerEnter={preloadPalette}
        onFocus={preloadPalette}
        className="mx-2 flex h-8 pointer-coarse:h-11 shrink-0 cursor-pointer items-center gap-2 rounded-md border bg-sunken pr-1.5 pl-2.5 text-sm text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground"
      >
        <MagnifyingGlassIcon weight="regular" className="size-3.5" />
        <span className="flex-1 text-left">Search</span>
        <ShortcutKbd name="palette" />
      </button>

      {/* Headings and rows are siblings in one list, so a regroup after hydration (a first visit, a new zone, or midnight)
          gives no row a new parent and React keeps every row. With the 1px gap, mt-3.75 keeps 16px between groups. */}
      <nav className="scrollbar-thin mt-3 flex min-h-0 flex-1 flex-col gap-px overflow-y-auto scroll-py-2 px-2 pb-3">
        {groups.flatMap((group) => [
          group.label && (
            <h2 key={group.label} className="mt-3.75 px-2.5 pb-1 text-meta font-medium text-muted-foreground first:mt-0">
              {group.label}
            </h2>
          ),
          ...group.chats.map((chat) => {
            const href = `/c/${chat.id}`;
            const active = pathname === href;
            return (
              <ChatRow
                key={chat.id}
                chat={chat}
                active={active}
                onNavigate={rowHandlers.navigate}
                onRename={rowHandlers.rename}
                onDelete={rowHandlers.remove}
              />
            );
          }),
        ])}
      </nav>

      <div className="flex shrink-0 flex-col gap-px border-t p-2">
        {(
          [
            { href: "/memory", label: "Memory", Icon: BrainIcon },
            { href: "/tools", label: "Tools", Icon: WrenchIcon },
            { href: "/artifacts", label: "Artifacts", Icon: CubeIcon },
            { href: "/files", label: "Files", Icon: PaperclipIcon },
            { href: "/settings", label: "Settings", Icon: GearSixIcon },
            ...(role === "admin" ? [{ href: "/admin", label: "Admin", Icon: ShieldCheckIcon }] : []),
          ] as const
        ).map(({ href, label, Icon }) => (
          <FooterLink key={href} href={href} label={label} Icon={Icon} onNavigate={onNavigate} />
        ))}
        <div className="mt-1 flex items-center gap-2 pl-1.5">
          <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-full border bg-card text-meta font-medium text-foreground uppercase">
            {email.charAt(0)}
          </span>
          <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{email}</span>
          <SignOut beforeSignOut={beforeSignOut} />
        </div>
      </div>
    </div>
  );
}

function SignOut({ beforeSignOut }: { beforeSignOut: () => Promise<boolean> }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [tip, setTip] = useState(false);
  // Closing the dialog hands focus back to Sign out. A tooltip opened by that focus would cover the drawer and take
  // the next Escape, so it stays shut until the button is left or pointed at again.
  const quietTip = useRef(false);
  const [state, dispatch] = useReducer(submitTransition, idleSubmit);
  // Stays locked after success too, while the page leaves for /login.
  const busy = state.status === "pending" || state.status === "succeeded";

  async function signOut() {
    if (busy) return;
    dispatch({ type: "submit" });
    if (!(await beforeSignOut())) {
      dispatch({ type: "fail", error: "Could not delete chat" });
      return;
    }
    // The auth client loads only for this. A network failure rejects, and an HTTP error resolves with `error`.
    const result = await import("@/lib/auth-client").then(({ authClient }) => authClient.signOut()).catch(() => null);
    if (!result || result.error) {
      dispatch({ type: "fail", error: "Could not sign out" });
      return;
    }
    forgetDrafts();
    dispatch({ type: "succeed" });
    router.push("/login");
    router.refresh();
  }

  function setDialog(next: boolean) {
    if (busy) return;
    setOpen(next);
    if (!next) dispatch({ type: "edit" });
  }

  return (
    <Dialog open={open} onOpenChange={setDialog}>
      <Tooltip
        open={tip}
        onOpenChange={(next) => {
          if (next && quietTip.current) return;
          setTip(next);
        }}
      >
        <TooltipTrigger asChild>
          <DialogTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Sign out"
              onBlur={() => {
                quietTip.current = false;
              }}
              onPointerEnter={() => {
                quietTip.current = false;
              }}
              className="text-muted-foreground hover:text-foreground"
            >
              <SignOutIcon weight="light" className="size-[18px]" />
            </Button>
          </DialogTrigger>
        </TooltipTrigger>
        <TooltipContent side="right">Sign out</TooltipContent>
      </Tooltip>
      <DialogContent
        aria-describedby={undefined}
        variant="calm"
        onCloseAutoFocus={() => {
          quietTip.current = true;
        }}
      >
        <DialogHeader>
          <DialogTitle>Sign out?</DialogTitle>
        </DialogHeader>
        {state.status === "failed" ? (
          <p role="alert" className="flex items-center gap-2 text-meta text-destructive">
            <WarningCircleIcon weight="regular" className="size-3.5 shrink-0" />
            {state.error}
          </p>
        ) : null}
        <DialogFooter>
          <Button data-autofocus onClick={() => setDialog(false)} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={signOut} disabled={busy}>
            Sign out
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
