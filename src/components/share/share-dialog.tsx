"use client";

import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode, type RefObject } from "react";
import { useAuiState } from "@assistant-ui/react";
import { ShareNetworkIcon } from "@phosphor-icons/react";
import { useLatestRequest } from "@/lib/request-json";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { FeatureBoundary, FeatureLoading, lazyFeature, preloadAfterFirstUse } from "@/components/lazy-feature";
import { useDesktop } from "@/components/use-desktop";
import { asksBeforeClose, shareTransition, startShare, visibleNotice, type ShareLeaf } from "./share-flow";
import { requestLink, requestPreview, requestPublish, requestRevoke } from "./share-requests";
import { useNowUntil } from "./use-now-until";

// The link panel and the preview, with its markdown renderer, load when Share first opens. The session that sends the
// requests is here, so the link loads while that code downloads and a write survives the toolbar moving.
const shareView = lazyFeature(() => import("./share-view").then((module) => module.ShareFlowView));
preloadAfterFirstUse(shareView.preload);

function leafOf(kind: ShareLeaf["kind"], id: string | null): ShareLeaf {
  return kind === "saved" && id !== null ? { kind, id } : { kind: kind === "saved" ? "unsaved" : kind };
}

/**
 * One share session. It renders its own dialog or sheet and outlives a close, so closing never cancels a write and a
 * resize between dialog and sheet keeps its state. The link loads once, the preview follows the branch on screen while
 * open, and each request runs on entering its state.
 */
function ShareSession({ chatId, savedIds, open, onOpenChange, onReopen, trigger }: {
  chatId: string;
  savedIds: ReadonlySet<string>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onReopen: (reopen: boolean) => void;
  trigger: RefObject<HTMLButtonElement | null>;
}) {
  const desktop = useDesktop();
  const lastId = useAuiState((state) => state.thread.messages.at(-1)?.id ?? null);
  const running = useAuiState((state) => state.thread.isRunning);
  const leafKind: ShareLeaf["kind"] = running ? "running" : lastId !== null && savedIds.has(lastId) ? "saved" : "unsaved";
  const leafId = leafKind === "saved" ? lastId : null;
  const [state, dispatch] = useReducer(shareTransition, leafOf(leafKind, leafId), startShare);
  const linkRequest = useLatestRequest();
  const previewRequest = useLatestRequest();
  const writeRequest = useLatestRequest();
  const now = useNowUntil(state.link.status === "ready" ? [state.link.share?.expiresAt ?? null] : []);

  useEffect(() => dispatch({ type: "leaf", leaf: leafOf(leafKind, leafId) }), [leafKind, leafId]);

  const { link, candidate, pending, notice } = state;
  const writing = pending?.kind === "publish" || pending?.kind === "stop";
  const refused = notice?.kind === "failed" || notice?.kind === "publish-changed" ? notice : null;
  const refusalDrawn = refused === null || visibleNotice(state) === refused;
  const shownRefusal = useRef<typeof refused>(null);
  // A write that is sending, or one refused while the dialog was closed, must be on screen at the next open.
  useEffect(() => {
    if (open && refusalDrawn) shownRefusal.current = refused;
    onReopen(writing || (refused !== null && refused !== shownRefusal.current));
  }, [open, writing, refused, refusalDrawn, onReopen]);

  useEffect(() => {
    if (link.status !== "loading") return;
    void requestLink(chatId, linkRequest(), {
      onOk: (link) => dispatch({ type: "link-loaded", ...link }),
      onFailed: () => dispatch({ type: "link-failed" }),
    });
  }, [link, chatId, linkRequest]);

  useEffect(() => {
    if (!open || candidate.status !== "loading") return;
    const { leafId: previewed } = candidate;
    void requestPreview(chatId, previewed, previewRequest(), {
      onOk: (preview) => dispatch({ type: "preview-loaded", leafId: previewed, preview }),
      onFailed: (failure) => dispatch({ type: "preview-failed", leafId: previewed, tooLarge: failure.kind === "http" && failure.status === 413 }),
    });
  }, [open, candidate, chatId, previewRequest]);

  useEffect(() => {
    if (pending?.kind === "publish") {
      void requestPublish(chatId, pending.input, writeRequest(), {
        onOk: (link) => dispatch({ type: "published", ...link }),
        onFailed: (failure) => {
          if (failure.kind === "http" && failure.status === 412) return dispatch({ type: "link-changed" });
          if (failure.kind === "http" && failure.status === 409) return dispatch({ type: "publish-changed" });
          dispatch({ type: "publish-failed", error: failure.kind === "http" ? failure.error : null });
        },
      });
    } else if (pending?.kind === "stop") {
      void requestRevoke(chatId, pending.revision, writeRequest(), {
        onOk: () => dispatch({ type: "stopped" }),
        onFailed: (failure) => dispatch(failure.kind === "http" && failure.status === 412
          ? { type: "link-changed" }
          : { type: "stop-failed", error: failure.kind === "http" ? failure.error : null }),
      });
    }
  }, [pending, chatId, writeRequest]);

  const restoreFocus = (event: Event) => {
    event.preventDefault();
    trigger.current?.focus();
  };
  const changeOpen = (next: boolean) => {
    if (!next && asksBeforeClose(state)) dispatch({ type: "close" });
    else onOpenChange(next);
  };
  const view = (
    <FeatureBoundary loading={<FeatureLoading className="min-h-0 flex-1 px-4 sm:px-6" />}>
      <shareView.Feature state={state} dispatch={dispatch} now={now} onClose={() => onOpenChange(false)} />
    </FeatureBoundary>
  );
  return desktop ? (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={restoreFocus}
        className="flex h-share-dialog-height flex-col gap-0 p-0 sm:max-w-[min(var(--container-share-dialog),calc(100%-var(--spacing)*8))]"
      >
        <div className="flex shrink-0 items-center px-6 pt-5 pb-4">
          <DialogTitle className="pr-8">Share chat</DialogTitle>
        </div>
        {view}
      </DialogContent>
    </Dialog>
  ) : (
    <Sheet open={open} onOpenChange={changeOpen}>
      <SheetContent onCloseAutoFocus={restoreFocus} className="h-sheet-height">
        <div className="flex shrink-0 items-center px-4 pt-4 pb-3">
          <SheetTitle>Share chat</SheetTitle>
        </div>
        {view}
      </SheetContent>
    </Sheet>
  );
}

/**
 * The Share button and its session, returned apart. The toolbar moves between the header and the thread as the layout
 * changes, which remounts the button, so the caller keeps `session` at a place that does not move and a write in flight
 * survives the move. It loads nothing until opened, so a chat that is never shared never asks for a preview. Each open
 * starts a fresh session, unless a write from the last one is still sending or was refused while closed: then that session
 * reopens and shows it.
 */
export function useShareAction(chatId: string, savedIds: ReadonlySet<string>): { button: ReactNode; session: ReactNode } {
  const [open, setOpen] = useState(false);
  const [session, setSession] = useState(0);
  const reopen = useRef(false);
  const onReopen = useCallback((value: boolean) => { reopen.current = value; }, []);
  const trigger = useRef<HTMLButtonElement>(null);
  const button = (
    <Button
      ref={trigger}
      variant="ghost"
      size="icon-sm"
      aria-label="Share"
      aria-haspopup="dialog"
      aria-expanded={open}
      onPointerEnter={shareView.preload}
      onFocus={shareView.preload}
      onClick={() => {
        if (!reopen.current) setSession((count) => count + 1);
        setOpen(true);
      }}
      className="text-muted-foreground hover:text-foreground"
    >
      <ShareNetworkIcon weight="light" className="size-[18px]" />
    </Button>
  );
  return {
    button,
    session: session > 0 ? <ShareSession key={session} chatId={chatId} savedIds={savedIds} open={open} onOpenChange={setOpen} onReopen={onReopen} trigger={trigger} /> : null,
  };
}
