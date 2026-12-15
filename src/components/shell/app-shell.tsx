"use client";

import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { usePathname, useRouter } from "next/navigation";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { ListIcon, NotePencilIcon } from "@phosphor-icons/react";
import { z } from "zod";
import { afterPaint } from "@/lib/after-paint";
import { forgetOtherAccounts } from "@/lib/composer-drafts";
import { requestJson } from "@/lib/request-json";
import { LIMITS } from "@/lib/route-schema";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogOverlay, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useBackLayer } from "@/components/ui/use-back-layer";
import { focusChatRow, type ChatSummary, type DeleteInput, type NavigateEvent } from "@/components/chat/chat-row-menu";
import { Sidebar } from "@/components/chat/sidebar";
import type { Role, UserId } from "@/lib/session";
import { DESKTOP_QUERY } from "@/components/use-desktop";
import { chatDeleteReducer, hiddenChatIds, initialChatDelete, undoReopensChat, type ChatDeleteEvent } from "./chat-delete";
import { CommandPalette } from "./command-palette";
import { ChatListContext } from "./chat-list";
import { ChatShellContext, headerButton, headerIcon, HeaderSlotContext, type ChatShell } from "./header-slot";
import { createLeaving, LeavingContext, useLeaving } from "./leaving";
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

type Pane = "full" | "rail";

// The parts a collapse or an expansion moves, and the animations that move them.
type PaneMove = { parts: HTMLElement[]; animations: Animation[] };

// A length token as the browser holds it ("16.5rem"), in px at the current root size.
function lengthPx(text: string) {
  const value = parseFloat(text);
  return text.trim().endsWith("rem") ? value * parseFloat(getComputedStyle(document.documentElement).fontSize) : value;
}

// A duration token as the browser holds it ("320ms" or ".32s"), in ms.
function durationMs(text: string) {
  const value = parseFloat(text);
  return text.trim().endsWith("ms") ? value : value * 1000;
}

const PAGE_TITLES: Readonly<Record<string, string | undefined>> = { "/settings": "Settings", "/memory": "Memory", "/tools": "Tools", "/artifacts": "Artifacts", "/files": "Files" };

function HeaderNewChat({ onClick }: { onClick: () => void }) {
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
          className={cn(headerButton, "md:hidden aria-busy:bg-fill-selected! aria-busy:text-foreground aria-busy:transition-none")}
        >
          <NotePencilIcon weight="bold" className={headerIcon} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="flex items-center gap-2">
        New chat <ShortcutKbd name="newChat" />
      </TooltipContent>
    </Tooltip>
  );
}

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
  const [collapsed, setCollapsedState] = useState(initialCollapsed);
  // The pane's geometry: it follows `collapsed` once the collapse motion has ended.
  const [pane, setPane] = useState<Pane>(initialCollapsed ? "rail" : "full");
  const shell = useRef<HTMLDivElement>(null);
  const paneMove = useRef<PaneMove | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerOpener = useRef<HTMLButtonElement | null>(null);
  const drawer = useBackLayer(drawerOpen, setDrawerOpen);
  // The control whose page is on its way. The controls that show it subscribe, so a tap does not render the shell.
  const [leaving] = useState(createLeaving);
  // Counts the navigations `leave` started, so their commit ends the wait even when the path stays the same.
  const [navigations, setNavigations] = useState(0);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  const [modelSlot, setModelSlot] = useState<HTMLElement | null>(null);
  // The chat whose reply is being written, as its open ChatPanel reports it.
  const [writing, setWritingChat] = useState<string | null>(null);
  const setWriting = useCallback((chatId: string, on: boolean) => {
    setWritingChat((current) => (on ? chatId : current === chatId ? null : current));
  }, []);
  const chatShell = useMemo<ChatShell>(() => ({ modelSlot, setWriting }), [modelSlot, setWriting]);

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
    // The new page owns focus, even if the drawer is still animating out.
    drawerOpener.current = null;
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

  function setCollapsed(next: boolean) {
    saveSidebarCookie(SIDEBAR_COOKIE, next ? "collapsed" : "open");
    setCollapsedState(next);
  }

  // The pane keeps its geometry while the panel slides: its parts move by transform (the title by the whole change, a
  // page by half, so a centered column stays centered), and the offset snaps once the motion ends. Nothing inside the
  // thread lays out between frames (proto/core/js/sidebar.js movePane). A reversal starts from where each part is
  // drawn. While the layout is the rail's, the title keeps the width the open sidebar will leave it, so it never
  // passes under the page's buttons on its way.
  const toPane: Pane = collapsed ? "rail" : "full";
  useLayoutEffect(() => {
    const root = shell.current;
    if (!root) return;
    const running = paneMove.current;
    const drawn = new Map((running?.parts ?? []).map((part) => [part, new DOMMatrixReadOnly(getComputedStyle(part).transform).m41]));
    running?.animations.forEach((animation) => animation.cancel());
    running?.parts.forEach((part) => part.style.removeProperty("margin-right"));
    paneMove.current = null;
    if (!running && root.dataset.pane === toPane) return;
    const style = getComputedStyle(root);
    const px = (name: string) => lengthPx(style.getPropertyValue(name));
    const dx = toPane === "rail" ? px("--rail-w") - px("--sidebar-w") : px("--sidebar-w") - px("--rail-w");
    const phone = !window.matchMedia(DESKTOP_QUERY).matches;
    if (phone || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setPane(toPane);
      return;
    }
    const timing = { duration: durationMs(style.getPropertyValue("--dur-5")), easing: style.getPropertyValue("--ease-move").trim() };
    const parts = [...root.querySelectorAll<HTMLElement>("[data-pane-move], #content > :not([data-pane-frame])")];
    const stays = root.dataset.pane === toPane;
    const animations: Animation[] = [];
    for (const part of parts) {
      const whole = part.dataset.paneMove === "full" ? dx : dx / 2;
      const from = drawn.get(part) ?? 0;
      const to = stays ? 0 : whole;
      if (root.dataset.pane === "rail" && part.dataset.paneMove === "full") part.style.marginRight = "var(--sidebar-w)";
      if (Math.abs(to - from) < 0.5) continue;
      const share = Math.min(1, Math.abs(to - from) / Math.abs(whole));
      animations.push(part.animate({ transform: [`translateX(${from}px)`, `translateX(${to}px)`] }, { ...timing, duration: timing.duration * share }));
    }
    const move: PaneMove = { parts, animations };
    paneMove.current = move;
    Promise.all(animations.map((animation) => animation.finished)).then(
      () => {
        if (paneMove.current !== move) return;
        paneMove.current = null;
        if (!stays) flushSync(() => setPane(toPane));
        parts.forEach((part) => part.style.removeProperty("margin-right"));
        animations.forEach((animation) => animation.cancel());
      },
      () => {},
    );
  }, [toPane]);

  useEffect(() => {
    const timeZone = browserTimeZone();
    if (timeZone !== today?.timeZone) saveSidebarCookie(TIME_ZONE_COOKIE, timeZone);
  }, [today]);

  function openSidebar(event: React.MouseEvent<HTMLButtonElement>) {
    if (window.matchMedia(DESKTOP_QUERY).matches) return setCollapsed(false);
    drawerOpener.current = event.currentTarget;
    setDrawerOpen(true);
  }

  function toggleSidebar() {
    if (window.matchMedia(DESKTOP_QUERY).matches) setCollapsed(!collapsed);
    else setDrawerOpen((open) => !open);
  }

  const onScreen = (href: string) => new URL(href, window.location.href).pathname === window.location.pathname;

  // `leaving` marks the control whose page is on its way.
  function leave(href: string) {
    if (href === leaving.read()) return;
    leaving.write(href);
    startTransition(() => {
      drawer.navigate(href);
      setNavigations((count) => count + 1);
    });
  }

  function pick(href: string, event?: NavigateEvent) {
    const samePage = onScreen(href);
    if (samePage && event && !drawerOpen) return;
    event?.preventDefault();
    if (samePage) drawer.closeThen(() => router.push(href));
    else leave(href);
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
  // A chat that is still the stored default reads New chat, as in the prototype. The sidebar says Untitled for it, so the list does not repeat the New chat button.
  const title = pathname === "/admin" && role === "admin" ? "Admin" : PAGE_TITLES[pathname] ?? current?.title;

  // An open drawer hides the rest of the page from screen readers and clicks, so the notices go inside it then.
  const notices =
    deletes.pending || deletes.failed || renameFailure ? (
      <Notices>
        {deletes.pending ? <UndoToast key={deletes.pending.chat.id} chatId={deletes.pending.chat.id} onUndo={undoDelete} onPausedChange={setUndoPaused} /> : null}
        {deletes.failed ? (
          <TimedAlert key={`delete:${deletes.failed.id}`} id={`delete:${deletes.failed.id}`} onDone={() => dispatchDelete({ type: "dismiss" })}>
            Could not delete
          </TimedAlert>
        ) : null}
        {renameFailure ? (
          <TimedAlert key={`rename:${renameFailure}`} id={`rename:${renameFailure}`} onDone={() => setRenameFailure(0)}>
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
    writing,
    onNavigate: pick,
  };

  // The header's hairline follows the first 12px the page's own scroller moves (proto/core/css/header.css). A scroll
  // timeline would do this in CSS, but its animation never finishes, and every check that waits for animations to end
  // would wait for ever. The scroller is the first target in the page that scrolls up and down: a code block or a table
  // scrolls sideways and says nothing about the page. The 12px is resolved once, not on every scroll event.
  const header = useRef<HTMLElement>(null);
  useEffect(() => {
    const line = header.current;
    const content = document.getElementById("content");
    if (!line || !content) return;
    const reach = lengthPx("0.75rem");
    let scroller: HTMLElement | null = null;
    line.style.setProperty("--header-line", "0");
    const onScroll = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || !content.contains(target)) return;
      if (target !== scroller) {
        if (target.scrollWidth > target.clientWidth || target.closest("[data-message-role]")) return;
        scroller = target;
      }
      line.style.setProperty("--header-line", String(Math.min(1, scroller.scrollTop / reach)));
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", onScroll, { capture: true });
  }, [pathname]);

  const isChat = pathname.startsWith("/c/");
  return (
    <LeavingContext.Provider value={leaving}>
      <HeaderSlotContext.Provider value={headerSlot}>
        <ChatShellContext.Provider value={chatShell}>
        <div ref={shell} data-slot="app-shell" data-sidebar={collapsed ? "collapsed" : "open"} data-pane={pane} className="fixed inset-0 overflow-hidden bg-background">
          <a
            href="#content"
            onClick={skipToContent}
            className="sr-only focus:not-sr-only focus:fixed focus:left-[max(0.5rem,env(safe-area-inset-left))] focus:top-[max(0.5rem,env(safe-area-inset-top))] focus:z-[70] focus:rounded-md focus:bg-popover focus:px-3 focus:py-2 focus:text-sm focus:text-foreground focus:shadow-float"
          >
            {isChat ? "Skip to chat" : "Skip to content"}
          </a>
          {/* The panel slides to the rail by translate; the 264px column stays and lets the pane take the events. */}
          <aside className="pointer-events-none absolute inset-y-0 left-0 z-20 hidden w-(--sidebar-w) overflow-hidden md:block">
            <div data-slot="sidebar-panel" className="pointer-events-auto absolute inset-0 overflow-hidden bg-sidebar shadow-[inset_-1px_0_0_var(--line)]">
              <Sidebar {...sidebarProps} rail={collapsed} onToggle={() => setCollapsed(!collapsed)} />
            </div>
          </aside>

          <Dialog open={drawerOpen} onOpenChange={setDrawerOpen}>
            <DialogPortal>
              <DialogOverlay className="md:hidden" />
              <DialogPrimitive.Content
                aria-describedby={undefined}
                data-slot="sidebar-drawer"
                onOpenAutoFocus={(event) => {
                  // Focusing the first button would pop its tooltip over the drawer.
                  event.preventDefault();
                  (event.currentTarget as HTMLElement).focus();
                }}
                onCloseAutoFocus={() => {
                  const opener = drawerOpener.current;
                  drawerOpener.current = null;
                  if (document.activeElement === document.body && !leaving.read()) opener?.focus();
                }}
                onEscapeKeyDown={(event) => {
                  // Escape in a rename field cancels the rename and keeps the drawer open.
                  if (event.target instanceof HTMLElement && event.target.closest("[data-chat-rename]")) event.preventDefault();
                }}
                className="fixed inset-y-0 left-0 z-50 w-[min(19rem,86vw)] bg-sidebar pb-[env(safe-area-inset-bottom)] shadow-float outline-none duration-(--dur-5) ease-out-strong data-[state=closed]:animate-out data-[state=closed]:slide-out-to-left data-[state=closed]:duration-(--dur-4) data-[state=open]:animate-in data-[state=open]:slide-in-from-left md:hidden"
              >
                <DialogTitle className="sr-only">Chats</DialogTitle>
                <Sidebar {...sidebarProps} />
                {drawerOpen ? notices : null}
              </DialogPrimitive.Content>
            </DialogPortal>
          </Dialog>

          <div data-slot="pane" className="absolute inset-0 flex flex-col">
            <header ref={header} data-slot="chat-header" className="relative z-10 flex h-12 shrink-0 items-center gap-0.5 bg-background px-1 md:h-(--header-h) md:pr-3 md:pl-4">
              <Button variant="ghost" size="icon" onClick={openSidebar} aria-label="Open sidebar" className={cn(headerButton, "md:hidden")}>
                <ListIcon weight="bold" className={headerIcon} />
              </Button>
              {/* The title keeps its place when another page changes the buttons beside it, so a page arriving shifts
                  nothing; the prototype's phone title is centered. */}
              <div data-slot="header-left" data-pane-move="full" className="flex min-w-0 flex-1 flex-col items-start px-1 md:px-0">
                {/* A page that is not a chat holds its own heading on desktop, so its title shows here only on a phone. */}
                <h1 data-slot="header-title" className={cn("max-w-full truncate text-title font-title text-foreground max-md:text-[0.9375rem]", !isChat && "md:hidden")}>
                  {title}
                </h1>
                <div ref={setModelSlot} data-slot="header-model" className="hidden max-w-full truncate text-meta text-tertiary empty:hidden md:block" />
              </div>
              {/* Page actions, such as the chat's Share and Files and the thread's Prompts button, render here. */}
              <div ref={setHeaderSlot} className="contents" />
              <HeaderNewChat onClick={newChat} />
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
        </ChatShellContext.Provider>
      </HeaderSlotContext.Provider>
    </LeavingContext.Provider>
  );
}
