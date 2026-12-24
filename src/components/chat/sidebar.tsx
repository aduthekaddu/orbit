"use client";

import { useEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { BooksIcon, BrainIcon, CubeIcon, GearSixIcon, MagnifyingGlassIcon, NotePencilIcon, ShieldCheckIcon, SidebarSimpleIcon, SignOutIcon, SlidersHorizontalIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { forgetDrafts } from "@/lib/composer-drafts";
import { homePath, newDraftId } from "@/lib/home-path";
import { idleSubmit, submitTransition } from "@/lib/submit-state";
import type { Role } from "@/lib/session";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useDesktop } from "@/components/use-desktop";
import { groupChatsByRecency, type Today } from "@/components/shell/chat-groups";
import { subscribeToday, todaySnapshot } from "@/components/shell/today";
import { ShortcutKbd, type ShortcutName } from "@/components/shell/shortcuts";
import { useAnyLeaving, useLeaving } from "@/components/shell/leaving";
import { preloadPalette } from "@/components/shell/command-palette";
import { ChatRow, focusChatRow, type ChatSummary, type DeleteInput, type NavigateEvent } from "./chat-row-menu";

// Hydration reuses the server's day, so the first browser render matches the server HTML.
function useToday(serverToday: Today | null) {
  return useSyncExternalStore(subscribeToday, todaySnapshot, () => serverToday);
}

// A row's shortcut, shown on hover or focus (proto/core/css/sidebar.css .hint): plain small text, no box.
const rowKbd = "ml-auto p-0 inset-ring-0";

// A rail tooltip opens 18px to the right of the row's icon (proto/core/js/tooltip.js). The row keeps its full width in
// the rail, so the offset reaches back from the row's right edge: the row is the sidebar less its padding, and its icon
// ends 26px into it, so the gap is 1.125rem - (16.5rem - 1rem - 1.625rem).
const RAIL_TIP_REM = 1.125 - (16.5 - 1 - 1.625);

function railTipOffset() {
  if (typeof document === "undefined") return 0;
  return RAIL_TIP_REM * parseFloat(getComputedStyle(document.documentElement).fontSize);
}

/** A row's tooltip, which only the rail shows, where the row's label is hidden. */
function RailTip({ rail, label, shortcut, children }: { rail: boolean; label: string; shortcut?: ShortcutName; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      {rail ? (
        <TooltipContent side="right" sideOffset={railTipOffset()} className="flex items-center gap-2">
          {label}
          {shortcut ? <ShortcutKbd name={shortcut} /> : null}
        </TooltipContent>
      ) : null}
    </Tooltip>
  );
}

const DESTINATIONS = [
  { href: "/memory", label: "Memory", Icon: BrainIcon },
  { href: "/tools", label: "Tools", Icon: SlidersHorizontalIcon },
  { href: "/artifacts", label: "Artifacts", Icon: CubeIcon },
  // The library drawing, so it never reads as the header's chat files or the composer's attach.
  { href: "/files", label: "Files", Icon: BooksIcon },
  { href: "/settings", label: "Settings", Icon: GearSixIcon },
] as const;

function HomeLink({ href, rail, onNavigate }: { href: string; rail: boolean; onNavigate: (href: string, event: NavigateEvent) => void }) {
  const leaving = useLeaving(href);
  const anyLeaving = useAnyLeaving();
  // While any page opened from here is on its way the wordmark shimmers, and the home link is busy.
  return (
    <Link
      href={href}
      data-home-link=""
      onNavigate={(event) => onNavigate(href, event)}
      aria-busy={anyLeaving || undefined}
      tabIndex={rail ? -1 : undefined}
      className={cn("-mx-1 rounded-md px-1 text-wordmark font-heading tracking-[-0.01em] text-foreground", leaving && "bg-fill-selected")}
    >
      <span data-slot="sidebar-wordmark" className={cn(anyLeaving && "shimmer-text")}>Orbit</span>
    </Link>
  );
}

// RailTip's trigger passes its props and ref to the row, so the row spreads them.
function NewChatRow(props: React.ComponentProps<"button">) {
  const leaving = useLeaving("/new");
  return (
    <button {...props} type="button" data-slot="sidebar-row" data-rail-item="" aria-label="New chat" aria-busy={leaving || undefined}>
      <NotePencilIcon weight="bold" className="size-4 shrink-0" />
      <span data-slot="row-label" className="min-w-0 flex-1 truncate text-left">New chat</span>
      <ShortcutKbd name="newChat" className={rowKbd} />
    </button>
  );
}

function SearchRow({ rail, ...props }: React.ComponentProps<"button"> & { rail: boolean }) {
  // The rail hides the chat rows and wordmark, so the palette's button shows the wait for a chat.
  const desktop = useDesktop();
  const openingChat = useAnyLeaving(rail && desktop ? "/c/" : null);
  return (
    <button
      {...props}
      type="button"
      data-slot="sidebar-row"
      data-rail-item=""
      data-row="search"
      aria-haspopup="dialog"
      aria-busy={openingChat || undefined}
      aria-description={openingChat ? "Opening chat" : undefined}
    >
      <MagnifyingGlassIcon weight="bold" className="size-4 shrink-0" />
      <span data-slot="row-label" className="min-w-0 flex-1 truncate text-left">Search</span>
      <ShortcutKbd name="palette" className={rowKbd} />
    </button>
  );
}

function DestinationLink({ href, label, Icon, onNavigate, ...props }: Omit<React.ComponentProps<"a">, "href"> & { href: string; label: string; Icon: typeof BrainIcon; onNavigate: (href: string, event: NavigateEvent) => void }) {
  const pathname = usePathname();
  const leaving = useLeaving(href);
  return (
    <Link {...props} href={href} data-slot="sidebar-row" data-rail-item="" onNavigate={(event) => onNavigate(href, event)} aria-current={pathname === href ? "page" : undefined} aria-busy={leaving || undefined}>
      <Icon weight="bold" className="size-4 shrink-0" />
      <span data-slot="row-label" className="min-w-0 flex-1 truncate">
        {label}
      </span>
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
  onToggle,
  rail = false,
  writing = null,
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
  /** Collapses the desktop sidebar to its rail, or opens it from there. The phone drawer has no toggle. */
  onToggle?: () => void;
  /** The desktop sidebar is collapsed to its rail. */
  rail?: boolean;
  /** The chat whose reply is being written, which shows a dot on its row. */
  writing?: string | null;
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

  const toggleLabel = rail ? "Open sidebar" : "Close sidebar";
  return (
    <div data-slot="sidebar-body" className="flex h-full flex-col px-(--sidebar-pad)">
      <div data-slot="sidebar-top" className="flex h-(--header-h) shrink-0 items-center justify-between pl-(--row-pad) max-md:h-14">
        <HomeLink href={homeHref} rail={rail} onNavigate={onNavigate} />
        {onToggle && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={onToggle}
                aria-label={toggleLabel}
                data-sidebar-collapse=""
                // The press, color and fill of a button, and the rail's 4px nudge on the sidebar's own curve.
                style={{ transition: "color var(--dur-1) var(--ease-out), background-color var(--dur-1) var(--ease-out), scale var(--dur-2) var(--ease-out), translate var(--dur-5) var(--ease-move)" }}
              >
                <SidebarSimpleIcon weight="bold" />
              </Button>
            </TooltipTrigger>
            {/* To the right, over the empty top bar, so it never covers New chat or Search below it. */}
            <TooltipContent side="right" className="flex items-center gap-2">
              {toggleLabel} <ShortcutKbd name="sidebar" />
            </TooltipContent>
          </Tooltip>
        )}
      </div>

      <div className="flex shrink-0 flex-col">
        <RailTip rail={rail} label="New chat" shortcut="newChat">
          <NewChatRow onClick={onNewChat} />
        </RailTip>
        <RailTip rail={rail} label="Search" shortcut="palette">
          <SearchRow rail={rail} onClick={onSearch} onPointerEnter={preloadPalette} onFocus={preloadPalette} />
        </RailTip>
      </div>

      {/* Headings and rows are siblings in one list, so a regroup after hydration (a first visit, a new zone, or midnight)
          gives no row a new parent and React keeps every row. */}
      <nav inert={rail} className="-mx-(--sidebar-pad) flex min-h-0 flex-1 scroll-py-2 flex-col overflow-x-hidden overflow-y-auto px-(--sidebar-pad) pb-3 scrollbar-thin">
        {groups.flatMap((group) => [
          group.label && (
            <h2 key={group.label} className="shrink-0 px-(--row-pad) pt-5 pb-1.5 text-[length:max(0.75rem,12px)] leading-4 font-label text-tertiary">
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
                writing={writing === chat.id}
                onNavigate={rowHandlers.navigate}
                onRename={rowHandlers.rename}
                onDelete={rowHandlers.remove}
              />
            );
          }),
        ])}
      </nav>

      <div data-slot="sidebar-foot" className="-mx-(--sidebar-pad) flex shrink-0 flex-col px-(--sidebar-pad) pt-3 pb-2">
        {[...DESTINATIONS, ...(role === "admin" ? [{ href: "/admin", label: "Admin", Icon: ShieldCheckIcon } as const] : [])].map(({ href, label, Icon }) => (
          <RailTip key={href} rail={rail} label={label}>
            <DestinationLink href={href} label={label} Icon={Icon} onNavigate={onNavigate} />
          </RailTip>
        ))}
        <div data-slot="sidebar-account" className="relative mt-1 flex h-11 items-center gap-2.5 pr-0 pl-(--row-pad) pointer-coarse:h-12 max-md:h-12">
          <span aria-hidden data-slot="avatar" className="-ml-[0.1875rem] grid size-[1.375rem] shrink-0 place-items-center rounded-full bg-foreground/14 text-[length:max(0.71875rem,12px)] leading-none font-title text-foreground uppercase transition-opacity duration-(--dur-2)">
            {email.charAt(0)}
          </span>
          <span data-slot="account-email" className="min-w-0 flex-1 truncate text-foreground">
            {email}
          </span>
          <SignOut beforeSignOut={beforeSignOut} rail={rail} />
        </div>
      </div>
    </div>
  );
}

function SignOut({ beforeSignOut, rail }: { beforeSignOut: () => Promise<boolean>; rail: boolean }) {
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
              data-sign-out=""
              onBlur={() => {
                quietTip.current = false;
              }}
              onPointerEnter={() => {
                quietTip.current = false;
              }}
              className="text-tertiary"
            >
              <SignOutIcon weight="bold" />
            </Button>
          </DialogTrigger>
        </TooltipTrigger>
        {/* Above, as the foot's controls open (proto/core/js/tooltip.js); in the rail it opens to the right. */}
        <TooltipContent side={rail ? "right" : "top"}>Sign out</TooltipContent>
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
