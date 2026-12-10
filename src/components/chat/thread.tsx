"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { ThreadPrimitive, useAuiState } from "@assistant-ui/react";
import { ArrowDownIcon } from "@phosphor-icons/react";
import { FeatureBoundary, lazyFeature } from "@/components/lazy-feature";
import { MIN_TURNS, turnsFromKey, turnsKey } from "@/lib/thread-map";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Composer } from "./composer";
import { BranchFocus } from "./branch-picker";
import { useSavedPartsReady, type SavedParts } from "./message-parts";
import { MessageList, useMessageWindow } from "./message-window";
import { RecentChats } from "./recent-chats";

// turnAnchor="top" scrolls a prompt taller than `tallerThan` so only its last `visibleHeight` stays in view, and it
// measures the whole user message. On touch that holds the 44px Copy and Edit row and its 6px gap under the bubble,
// about 3.125em, so the touch clamp adds that to both defaults (10em and 6em): the same prompts clamp as with a mouse,
// and the same part of the bubble stays in view instead of one cut line above the actions.
const TOUCH_ANCHOR_CLAMP = { tallerThan: "13.125em", visibleHeight: "9.125em" };

// assistant-ui reads the clamp once, when the viewport mounts. It writes no markup, so reading the pointer in a state
// initializer keeps the server render and hydration the same.
function anchorClamp() {
  return typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches ? TOUCH_ANCHOR_CLAMP : undefined;
}

// The runtime loads saved messages in an effect after hydration, and its isLoading turns false once before that load
// starts, so until the first message arrives the layout follows what the server saw: saved messages or none. Saved
// messages also wait for the code that draws them.
// The prompt rail, its list and its shortcuts load once a thread has enough prompts to need them. A new chat does not
// download them for its first prompts, and the rail is out of the thread's flow, so it moves nothing when it arrives.
const threadMap = lazyFeature(() => import("./thread-map").then((module) => module.ThreadMap));

function LazyThreadMap(props: { viewport: RefObject<HTMLElement | null>; stripSlot: HTMLElement | null; reveal: (messageId: string) => void }) {
  const key = useAuiState((state) => turnsKey(state.thread.messages));
  const mapped = useMemo(() => turnsFromKey(key).length >= MIN_TURNS, [key]);
  if (!mapped) return null;
  return (
    <FeatureBoundary loading={null}>
      <threadMap.Feature {...props} />
    </FeatureBoundary>
  );
}

type ThreadView = "empty" | "loading" | "messages";

export function Thread({ ready, needsOwnConnection, focusMessageId, saved, actions = null }: {
  ready: boolean;
  needsOwnConnection: boolean;
  focusMessageId?: string | null;
  /** What the chat's saved messages need drawn, or "none" for a chat with none. */
  saved: SavedParts;
  /** The saved chat's actions. They render in the header, or over the thread's top edge when the header is hidden. */
  actions?: ReactNode;
}) {
  const hasHistory = saved !== "none";
  const partsReady = useSavedPartsReady(saved);
  const loaded = useAuiState((state): ThreadView => (state.thread.messages.length > 0 ? "messages" : hasHistory ? "loading" : "empty"));
  // Only a chat that opened with saved messages waits for their code. A message on screen is never swapped for the
  // skeleton: a chat that started empty shows its first prompt at once, and its reply's parts load in place.
  const [waitsForParts] = useState(hasHistory);
  const view = loaded === "messages" && waitsForParts && !partsReady ? "loading" : loaded;
  // Saved messages open at the bottom, except a ?m= search hit, which centers. A chat that started empty skips that
  // first scroll: its first prompt is already at the top, and assistant-ui never anchors the first message, so the
  // scroll would follow the first reply down. Fixed at mount: hasHistory turns true when the finished reply
  // refreshes the page, and assistant-ui would run the first-load scroll then. ChatPanel remounts per chat and ?m=.
  const [scrollToBottomOnLoad] = useState(hasHistory && !focusMessageId);
  const viewport = useRef<HTMLDivElement>(null);
  const [clamp] = useState(anchorClamp);
  const messageWindow = useMessageWindow(viewport, focusMessageId);
  // The thread map puts its Prompts button here when the rail does not fit and the header is hidden.
  const [promptsSlot, setPromptsSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const root = viewport.current;
    if (!focusMessageId || view !== "messages" || !root) return;
    let ring: number | undefined;
    const focus = () => {
      const el = root.querySelector(`[data-message-id="${CSS.escape(focusMessageId)}"]`);
      if (!(el instanceof HTMLElement)) return;
      observer.disconnect();
      el.scrollIntoView({ block: "center" });
      el.dataset.flash = "";
      ring = window.setTimeout(() => {
        delete el.dataset.flash;
      }, 1600);
    };
    const observer = new MutationObserver(focus);
    observer.observe(root, { childList: true, subtree: true });
    focus();
    return () => {
      observer.disconnect();
      window.clearTimeout(ring);
    };
  }, [view, focusMessageId]);
  return (
    <TooltipProvider>
      <ThreadPrimitive.Root className="@container/thread relative flex h-full min-h-0 flex-col">
        {/* turnAnchor="top" scrolls each new prompt to the top once and never follows the reply down, so the reader
            starts at the beginning of the answer. */}
        <ThreadPrimitive.Viewport
          ref={viewport}
          turnAnchor="top"
          topAnchorMessageClamp={clamp}
          scrollToBottomOnInitialize={scrollToBottomOnLoad}
          data-pane-move="half"
          className="thread-scroll flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-thin"
        >
          {view === "empty" ? (
            <EmptyState />
          ) : (
            <>
              <div className="thread-column thread">
                {view === "loading" ? (
                  <MessagesSkeleton />
                ) : (
                  <BranchFocus>
                    <MessageList messageWindow={messageWindow} />
                  </BranchFocus>
                )}
              </div>
              {/* Below the fade everything is opaque, and the strip holds its height while messages load and while the
                  button is hidden, so text never shows behind the button and the composer never moves. */}
              <ThreadPrimitive.ViewportFooter className="pointer-events-none sticky bottom-0 mt-auto">
                <div aria-hidden className="h-4 bg-gradient-to-t from-background to-transparent" />
                <div className="pointer-events-auto bg-background pb-[max(1rem,env(safe-area-inset-bottom))]">
                  <div data-jump-strip className="relative flex h-11 items-center justify-center bg-background">
                    {view === "messages" && (
                      <ThreadPrimitive.ScrollToBottom
                        data-scroll-to-bottom
                        className={cn(
                          buttonVariants({ variant: "default", size: "xs" }),
                          "translate-x-[calc(var(--offset,0px)/2)] bg-card text-muted-foreground shadow-float inset-ring-0 [transition:opacity_var(--dur-3)_var(--ease-out),color_var(--dur-1)_var(--ease-out),scale_var(--dur-2)_var(--ease-out)] hover:text-foreground disabled:pointer-events-none disabled:opacity-0 pointer-coarse:h-10",
                        )}
                      >
                        <ArrowDownIcon weight="bold" className="size-3.5" />
                        Jump to latest
                      </ThreadPrimitive.ScrollToBottom>
                    )}
                    <div ref={setPromptsSlot} className="absolute inset-y-0 right-0 flex items-center" />
                  </div>
                  <div className="thread-column max-w-chat">
                    <Composer ready={ready} needsOwnConnection={needsOwnConnection} />
                  </div>
                </div>
              </ThreadPrimitive.ViewportFooter>
            </>
          )}
        </ThreadPrimitive.Viewport>
        {view === "messages" ? <LazyThreadMap viewport={viewport} stripSlot={promptsSlot} reveal={messageWindow.reveal} /> : null}
        {actions}
      </ThreadPrimitive.Root>
    </TooltipProvider>
  );
}

// The shapes of a prompt and a reply while a saved chat's code arrives; Skeleton stops its sweep under reduced motion.
function MessagesSkeleton() {
  return (
    <>
      <div className="msg-person flex w-full justify-end">
        <Skeleton className="h-11 w-2/5 rounded-[var(--r-16)_var(--r-16)_var(--r-tail)_var(--r-16)]" />
      </div>
      <div className="msg-reply flex w-full flex-col gap-2.5 pt-1">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-3/5" />
      </div>
    </>
  );
}

// An empty chat: the composer in the middle of the pane and the three most recent chats under it. On a short pane the
// composer rises so the chats end 16px above the edge. The first send swaps this for the thread.
function EmptyState() {
  return (
    <div data-empty-chat className="flex flex-1 flex-col">
      {/* Zero bases, not 0%: the pane's height is not definite here, and 0% would count the recent chats. */}
      <div className="min-h-4 flex-1 basis-0" />
      <div className="thread-column max-w-chat">
        <Composer ready />
      </div>
      <div className="flex min-h-[calc(0.625rem+3*var(--row-h)+1rem)] flex-1 basis-0 flex-col">
        <RecentChats className="thread-column max-w-chat" />
      </div>
    </div>
  );
}
