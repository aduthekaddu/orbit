"use client";

import { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { flushSync } from "react-dom";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { NotePencilIcon, SidebarSimpleIcon } from "@phosphor-icons/react";
import { z } from "zod";
import { afterPaint } from "@/lib/after-paint";
import { forgetOtherAccounts } from "@/lib/composer-drafts";
import { requestJson } from "@/lib/request-json";
import { LIMITS } from "@/lib/route-schema";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogOverlay, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { chatLabel, focusChatRow, type ChatSummary, type DeleteInput, type NavigateEvent } from "@/components/chat/chat-row-menu";
import { Sidebar } from "@/components/chat/sidebar";
import type { Role, UserId } from "@/lib/session";
import { DESKTOP_QUERY } from "@/components/use-desktop";
import { chatDeleteReducer, hiddenChatIds, initialChatDelete, undoReopensChat, type ChatDeleteEvent } from "./chat-delete";
import { CommandPalette } from "./command-palette";
import { ChatListContext } from "./chat-list";
import { HeaderSlotContext } from "./header-slot";
import { createLeaving, LeavingContext } from "./leaving";
import { ShortcutKbd, useShortcuts } from "./shortcuts";
import type { Today } from "./chat-groups";
import { saveSidebarCookie, SIDEBAR_COOKIE, TIME_ZONE_COOKIE } from "./sidebar-cookie";
import { browserTimeZone } from "./today";
import { DraftLeavesUndoFocus, focusUndo, Notices, TimedAlert, UndoToast, useUndoCountdown } from "./undo-toast";

const renamedChat = z.object({ id: z.string(), title: z.string() });
// DELETE answers 204 with no body.
const deletedChat = z.undefined();

// A rename shows at once. `base` is the server's title when it was sent: once the server's list shows another
// title, the edit has landed or someone else renamed the chat, and the list wins. `previous` is the saved rename
// a failure falls back to while the list has not caught up with it yet.
type SavedTitle = { title: string; base: string; seq: number; saved: true };
type TitleEdit = SavedTitle | { title: string; base: string; seq: number; saved: false; previous: SavedTitle | null };

function chatApi(id: string) {
  return `/api/chats/${encodeURIComponent(id)}`;
}

// The reply checkpoint ReplyLink keeps for this chat (`orbit-stream:<id>` in reply-link.tsx).
function forgetReplyCheckpoint(id: string) {
  try {
    window.sessionStorage.removeItem(`orbit-stream:${id}`);
  } catch {
    // Nothing was stored when the browser blocks storage.
  }
}

// Chats whose DELETE left as the page went away. A reload renders its sidebar before that DELETE lands, so the
// next page in this tab hides them and sends the DELETE again, which answers 404 once the first one has landed.
const LEAVING_DELETES = "orbit-leaving-deletes";
const leavingDeletes = z.array(z.string().max(LIMITS.id)).max(100).catch([]);

function readLeavingDeletes(): string[] {
  try {
    return leavingDeletes.parse(JSON.parse(window.sessionStorage.getItem(LEAVING_DELETES) ?? "[]"));
  } catch {
    // Blocked storage or a broken entry holds nothing to send.
    return [];
  }
}

function writeLeavingDeletes(ids: string[]) {
  try {
    if (ids.length === 0) window.sessionStorage.removeItem(LEAVING_DELETES);
    else window.sessionStorage.setItem(LEAVING_DELETES, JSON.stringify(ids));
  } catch {
    // With storage blocked, the next page lists the chat until its list refreshes.
  }
}

function withTitle(chat: ChatSummary, edit: TitleEdit | undefined): ChatSummary {
  return edit && edit.base === chat.title ? { ...chat, title: edit.title } : chat;
}

const PAGE_TITLES: Readonly<Record<string, string | undefined>> = { "/settings": "Settings", "/memory": "Memory", "/tools": "Tools", "/artifacts": "Artifacts", "/files": "Files" };

export function AppShell({
  chats,
  accountId,
  email,
  role,
  initialCollapsed,
  today,
  children,
}: {
  chats: ChatSummary[];
  accountId: UserId;
  email: string;
  role: Role;
  initialCollapsed: boolean;
  /** The reader's day as the server rendered it, or null before the browser has saved its zone. */
  today: Today | null;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  // Another account's unsent text does not stay on a browser this account signed in to.
  useEffect(() => forgetOtherAccounts(accountId), [accountId]);
  // `animate` turns on at the first toggle, so the server-rendered state never slides on load.
  const [sidebar, setSidebar] = useState({ collapsed: initialCollapsed, animate: false });
  const [drawerOpen, setDrawerOpen] = useState(false);
  // The control whose page is on its way. The controls that show it subscribe, so a tap does not render the shell.
  const [leaving] = useState(createLeaving);
  // Counts the navigations `leave` started, so their commit ends the wait even when the path stays the same.
  const [navigations, setNavigations] = useState(0);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);

  const [titleEdits, setTitleEdits] = useState<ReadonlyMap<string, TitleEdit>>(() => new Map());
  const latestRename = useRef(new Map<string, number>());
  const renameSeq = useRef(0);
  // Keys the "Could not rename" alert, so a second failure restarts its time. 0 shows none.
  const [renameFailure, setRenameFailure] = useState(0);

  const [deletes, setDeletes] = useState(initialChatDelete);
  // Browser departure can happen in the same event as a delete or Undo, before React renders again.
  const liveDeletes = useRef(initialChatDelete);
  const draftLeavesUndoFocus = useRef(false);
  // `later` records the event now and shows it after the next frame, for a delete whose wait must be on that frame.
  // Until that frame has run, no other event shows the state, or it would show this delete's row removal early.
  const shownLater = useRef(0);
  const dispatchDelete = useCallback((event: ChatDeleteEvent, when: "now" | "later" = "now") => {
    const next = chatDeleteReducer(liveDeletes.current, event);
    liveDeletes.current = next;
    if (when === "now") {
      if (shownLater.current === 0) setDeletes(next);
      return;
    }
    shownLater.current += 1;
    afterPaint(() => {
      shownLater.current -= 1;
      flushSync(() => setDeletes(liveDeletes.current));
    });
  }, []);
  // Deleted on the server, but still in `chats` until the refresh lands.
  const [deletedIds, setDeletedIds] = useState<ReadonlySet<string>>(() => new Set());
  const sentDeletes = useRef(new Map<string, Promise<boolean>>());
  const refreshAfterDeletes = useRef(false);

  const hidden = hiddenChatIds(deletes);
  const removedIds: ReadonlySet<string> = new Set([...hidden, ...deletedIds]);
  const visibleChats = chats.flatMap((chat) => (removedIds.has(chat.id) ? [] : [withTitle(chat, titleEdits.get(chat.id))]));

  // The commit that shows the next page ends the wait before it paints, so a phone keeps the drawer on screen until
  // then. `/new` only redirects to a new draft, so a wait for it lasts until the draft arrives. A navigation that
  // overtakes the wait, such as Undo going back to the deleted chat, ends it too.
  useLayoutEffect(() => {
    if (pathname === "/new") return;
    setDrawerOpen(false);
    leaving.write(null);
  }, [leaving, pathname, navigations]);

  // CSS hides the drawer on desktop, but an open modal would still block every click.
  useEffect(() => {
    const query = window.matchMedia(DESKTOP_QUERY);
    const close = () => {
      if (query.matches) setDrawerOpen(false);
    };
    query.addEventListener("change", close);
    return () => query.removeEventListener("change", close);
  }, []);

  function setCollapsed(collapsed: boolean) {
    saveSidebarCookie(SIDEBAR_COOKIE, collapsed ? "collapsed" : "open");
    setSidebar({ collapsed, animate: true });
  }

  useEffect(() => {
    const timeZone = browserTimeZone();
    if (timeZone !== today?.timeZone) saveSidebarCookie(TIME_ZONE_COOKIE, timeZone);
  }, [today]);

  function openSidebar() {
    if (window.matchMedia(DESKTOP_QUERY).matches) setCollapsed(false);
    else setDrawerOpen(true);
  }

  function toggleSidebar() {
    if (window.matchMedia(DESKTOP_QUERY).matches) setCollapsed(!sidebar.collapsed);
    else setDrawerOpen((open) => !open);
  }

  const onScreen = (href: string) => new URL(href, window.location.href).pathname === window.location.pathname;

  // `leaving` marks the control whose page is on its way.
  function leave(href: string) {
    if (href === leaving.read()) return;
    leaving.write(href);
    startTransition(() => {
      router.push(href);
      setNavigations((count) => count + 1);
    });
  }

  // A link to the page already on screen, such as a chat opened at one message, closes the drawer at once and
  // navigates as before.
  function followLink(href: string, event: NavigateEvent) {
    if (onScreen(href)) {
      setDrawerOpen(false);
      return;
    }
    event.preventDefault();
    leave(href);
  }

  function pick(href: string) {
    if (onScreen(href)) {
      setDrawerOpen(false);
      router.push(href);
    } else {
      leave(href);
    }
  }

  // A draft gets its chats row only when its first message commits, so New chat writes nothing.
  function newChat() {
    leave("/new");
  }

  useShortcuts({
    palette: () => setPaletteOpen(!paletteOpen),
    newChat,
    sidebar: toggleSidebar,
  });

  // Edits whose request finished leave once the server's list has caught up. A deleted chat's edit leaves too.
  useEffect(() => {
    setTitleEdits((edits) => {
      let next: Map<string, TitleEdit> | null = null;
      for (const [id, edit] of edits) {
        const server = chats.find((chat) => chat.id === id)?.title;
        if (server !== undefined && (!edit.saved || (server !== edit.title && server === edit.base))) continue;
        next ??= new Map(edits);
        next.delete(id);
      }
      return next ?? edits;
    });
    // A draft can reuse a deleted chat's id after Back, so an id the list no longer holds is forgotten.
    setDeletedIds((ids) => {
      const listed = new Set(chats.map((chat) => chat.id));
      const kept = [...ids].filter((id) => listed.has(id));
      return kept.length === ids.size ? ids : new Set(kept);
    });
  }, [chats]);

  function renameChat(chat: ChatSummary, title: string) {
    const base = chats.find((item) => item.id === chat.id)?.title ?? chat.title;
    const seq = ++renameSeq.current;
    latestRename.current.set(chat.id, seq);
    setTitleEdits((edits) => {
      const previous = edits.get(chat.id);
      return new Map(edits).set(chat.id, { title, base, seq, saved: false, previous: previous?.saved ? previous : null });
    });
    setRenameFailure(0);
    void requestJson(chatApi(chat.id), { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ title }) }, {
      parse: renamedChat,
      onOk: (saved) => {
        if (latestRename.current.get(chat.id) !== seq) return;
        latestRename.current.delete(chat.id);
        setTitleEdits((edits) => {
          const edit = edits.get(chat.id);
          return edit?.seq === seq ? new Map(edits).set(chat.id, { title: saved.title, base: edit.base, seq, saved: true }) : edits;
        });
        router.refresh();
      },
      onFailed: () => {
        if (latestRename.current.get(chat.id) !== seq) return;
        latestRename.current.delete(chat.id);
        setTitleEdits((edits) => {
          const edit = edits.get(chat.id);
          if (edit?.seq !== seq || edit.saved) return edits;
          const next = new Map(edits);
          if (edit.previous) next.set(chat.id, edit.previous);
          else next.delete(chat.id);
          return next;
        });
        setRenameFailure(seq);
        // An earlier rename may have landed, so the list reloads instead of trusting the old title.
        router.refresh();
      },
    });
  }

  const commitDeletes = useCallback(() => liveDeletes.current.committing.map(({ id }) => {
    const existing = sentDeletes.current.get(id);
    if (existing) return existing;

    let resolve!: (removed: boolean) => void;
    const promise = new Promise<boolean>((done) => {
      resolve = done;
    });
    sentDeletes.current.set(id, promise);
    function settle(removed: boolean) {
      writeLeavingDeletes(readLeavingDeletes().filter((leaving) => leaving !== id));
      if (removed) {
        forgetReplyCheckpoint(id);
        setDeletedIds((ids) => new Set(ids).add(id));
        refreshAfterDeletes.current = true;
      }
      dispatchDelete({ type: removed ? "committed" : "failed", id });
      sentDeletes.current.delete(id);
      resolve(removed);
    }
    // Keepalive lets the DELETE outlive a reload or closed tab.
    void requestJson(chatApi(id), { method: "DELETE", keepalive: true }, {
      parse: deletedChat,
      onOk: () => settle(true),
      onFailed: (failure) => settle(failure.kind === "http" && failure.status === 404),
    });
    return promise;
  }), [dispatchDelete]);

  const setUndoPaused = useUndoCountdown(deletes.pending, (subject) => {
    if (liveDeletes.current.pending !== subject) return;
    dispatchDelete({ type: "expire" });
    commitDeletes();
  });

  useEffect(() => {
    if (deletes.committing.length > 0 || !refreshAfterDeletes.current) return;
    refreshAfterDeletes.current = false;
    router.refresh();
  }, [deletes.committing, router]);

  // A reload or a closed tab ends the undo window. Effects may not run before the page goes, so the DELETE
  // leaves from inside the event.
  useEffect(() => {
    function commitPending() {
      dispatchDelete({ type: "expire" });
      const leaving = liveDeletes.current.committing.map((chat) => chat.id);
      if (leaving.length === 0) return;
      writeLeavingDeletes([...new Set([...readLeavingDeletes(), ...leaving])]);
      commitDeletes();
    }
    function onVisibilityChange() {
      if (document.visibilityState === "hidden") commitPending();
    }
    window.addEventListener("pagehide", commitPending);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("pagehide", commitPending);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [commitDeletes, dispatchDelete]);

  // Sign out ends the session and leaves without a pagehide, and a DELETE that reaches the server after it answers
  // 401. A delete still waiting for Undo is sent now, and Sign out waits until every DELETE in flight has an answer.
  async function settleDeletes() {
    dispatchDelete({ type: "expire" });
    return (await Promise.all(commitDeletes())).every(Boolean);
  }

  // The list this page rendered with can still hold chats the last page deleted as it went away.
  const firstChats = useRef(chats);
  useEffect(() => {
    const leaving = new Set(readLeavingDeletes());
    if (leaving.size === 0) return;
    const listed = firstChats.current.filter((chat) => leaving.has(chat.id));
    // A chat the list no longer holds is already gone.
    writeLeavingDeletes(listed.map((chat) => chat.id));
    dispatchDelete({ type: "commit", chats: listed });
    commitDeletes();
  }, [commitDeletes, dispatchDelete]);

  // A server reply keeps running when the chat closes, so Undo can reopen it mid-stream.
  function deleteChat(chat: ChatSummary, input: DeleteInput) {
    if (removedIds.has(chat.id) || hiddenChatIds(liveDeletes.current).has(chat.id)) return;
    const wasOpen = pathname === `/c/${chat.id}`;
    // Deleting the open chat leaves for a draft, and the wait for it is what the next frame must show. The row's
    // removal, the toast and the closing menu follow that frame. The delete is recorded and queued now either way.
    if (wasOpen) leave("/new");
    dispatchDelete({ type: "delete", chat, wasOpen }, wasOpen ? "later" : "now");
    commitDeletes();
    if (input === "keyboard") {
      draftLeavesUndoFocus.current = wasOpen;
      // The toast is this chat's, so a later delete's toast takes no focus from the one that was asked for.
      if (wasOpen) afterPaint(() => window.setTimeout(() => focusUndo(chat.id), 0));
      else window.setTimeout(() => focusUndo(chat.id), 0);
    }
  }

  // A toast undoes the chat it was shown for. A newer delete has taken the one Undo, and the older toast does nothing.
  function undoDelete(id: string) {
    const pending = liveDeletes.current.pending;
    if (pending?.chat.id !== id) return;
    draftLeavesUndoFocus.current = false;
    dispatchDelete({ type: "undo" });
    if (undoReopensChat(pending, window.location.href)) router.push(`/c/${pending.chat.id}`);
    else window.setTimeout(() => focusChatRow(pending.chat.id), 0);
  }

  // Every sidebar chat has two Tab stops, so the first one on the page skips past them to the composer or the page.
  function skipToContent(event: React.MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    const content = document.getElementById("content");
    const composer = pathname.startsWith("/c/")
      ? content?.querySelector<HTMLTextAreaElement>("textarea[data-chat-composer]:not([disabled])")
      : null;
    (composer ?? content)?.focus();
  }

  const current = visibleChats.find((chat) => pathname === `/c/${chat.id}`);
  const title = pathname === "/admin" && role === "admin" ? "Admin" : PAGE_TITLES[pathname] ?? (current && chatLabel(current.title));

  // An open drawer hides the rest of the page from screen readers and clicks, so the notices go inside it then.
  const notices =
    deletes.pending || deletes.failed || renameFailure ? (
      <Notices>
        {deletes.pending ? <UndoToast key={deletes.pending.chat.id} chatId={deletes.pending.chat.id} onUndo={undoDelete} onPausedChange={setUndoPaused} /> : null}
        {deletes.failed ? (
          <TimedAlert key={`delete:${deletes.failed.id}`} onDone={() => dispatchDelete({ type: "dismiss" })}>
            Could not delete
          </TimedAlert>
        ) : null}
        {renameFailure ? (
          <TimedAlert key={`rename:${renameFailure}`} onDone={() => setRenameFailure(0)}>
            Could not rename
          </TimedAlert>
        ) : null}
      </Notices>
    ) : null;

  const sidebarProps = {
    chats: visibleChats,
    serverToday: today,
    email,
    role,
    onNewChat: newChat,
    onSearch: () => setPaletteOpen(true),
    onRename: renameChat,
    onDelete: deleteChat,
    beforeSignOut: settleDeletes,
    onNavigate: followLink,
  };

  return (
    <LeavingContext.Provider value={leaving}>
      <HeaderSlotContext.Provider value={headerSlot}>
        <div className="flex h-dvh overflow-hidden bg-background">
          <a
            href="#content"
            onClick={skipToContent}
            className="sr-only focus:not-sr-only focus:fixed focus:left-[max(0.5rem,env(safe-area-inset-left))] focus:top-[max(0.5rem,env(safe-area-inset-top))] focus:z-[70] focus:rounded-lg focus:border focus:bg-popover focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-float"
          >
            {pathname.startsWith("/c/") ? "Skip to chat" : "Skip to content"}
          </a>
          <aside
            inert={sidebar.collapsed}
            className={cn(
              "hidden shrink-0 overflow-hidden md:block",
              sidebar.animate && "transition-[width] duration-200 ease-out",
              sidebar.collapsed ? "w-0" : "w-64 border-r",
            )}
          >
            <Sidebar {...sidebarProps} onCollapse={() => setCollapsed(true)} />
          </aside>

          <Dialog open={drawerOpen} onOpenChange={setDrawerOpen}>
            <DialogPortal>
              <DialogOverlay className="md:hidden" />
              <DialogPrimitive.Content
                aria-describedby={undefined}
                onOpenAutoFocus={(event) => {
                  // Focusing the first button would pop its tooltip over the drawer.
                  event.preventDefault();
                  (event.currentTarget as HTMLElement).focus();
                }}
                onEscapeKeyDown={(event) => {
                  // Escape in a rename field cancels the rename and keeps the drawer open.
                  if (event.target instanceof HTMLElement && event.target.closest("[data-chat-rename]")) event.preventDefault();
                }}
                className="fixed inset-y-0 left-0 z-50 border-r bg-background shadow-float outline-none duration-200 ease-out data-[state=closed]:animate-out data-[state=closed]:slide-out-to-left data-[state=open]:animate-in data-[state=open]:slide-in-from-left md:hidden"
              >
                <DialogTitle className="sr-only">Chats</DialogTitle>
                <Sidebar {...sidebarProps} />
                {drawerOpen ? notices : null}
              </DialogPrimitive.Content>
            </DialogPortal>
          </Dialog>

          <div className="flex min-w-0 flex-1 flex-col">
            <header className={cn("flex h-11 shrink-0 items-center gap-1.5 border-b px-2", !sidebar.collapsed && "md:hidden")}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="ghost" size="icon" onClick={openSidebar} aria-label="Open sidebar" className="text-muted-foreground hover:text-foreground">
                    <SidebarSimpleIcon weight="light" className="size-[18px]" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom" className="flex items-center gap-2">
                  Open sidebar <ShortcutKbd name="sidebar" />
                </TooltipContent>
              </Tooltip>
              <h1 className="min-w-0 flex-1 truncate text-sm font-medium">{title}</h1>
              {/* Page actions, such as the thread's Prompts button on phones, render here. */}
              <div ref={setHeaderSlot} className="contents" />
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="ghost" size="icon" onClick={newChat} aria-label="New chat" className="text-muted-foreground hover:text-foreground">
                    <NotePencilIcon weight="light" className="size-[18px]" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom" className="flex items-center gap-2">
                  New chat <ShortcutKbd name="newChat" />
                </TooltipContent>
              </Tooltip>
            </header>
            <main id="content" tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
              <DraftLeavesUndoFocus.Provider value={draftLeavesUndoFocus}>
                <ChatListContext.Provider value={visibleChats}>{children}</ChatListContext.Provider>
              </DraftLeavesUndoFocus.Provider>
            </main>
          </div>

          <CommandPalette
            open={paletteOpen}
            onOpenChange={setPaletteOpen}
            chats={visibleChats}
            role={role}
            hiddenChatIds={removedIds}
            onPick={pick}
          />

          {drawerOpen ? null : notices}
        </div>
      </HeaderSlotContext.Provider>
    </LeavingContext.Provider>
  );
}
