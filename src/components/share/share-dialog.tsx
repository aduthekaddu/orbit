"use client";

import { useCallback, useEffect, useId, useReducer, useRef, useState, type ReactNode, type RefObject } from "react";
import { useAuiState } from "@assistant-ui/react";
import { CheckIcon, ShareNetworkIcon } from "@phosphor-icons/react";
import { SHARE_EXPIRIES, SHARE_LINK_CHANGED, type ChatShare } from "@/lib/share/contract";
import { useLatestRequest } from "@/lib/request-json";
import { cn } from "@/lib/utils";
import { useCopy } from "@/components/chat/use-copy";
import { OrbitMark } from "@/components/orbit-mark";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useDesktop } from "@/components/use-desktop";
import { asksBeforeClose, hasUnsavedExpiry, linkStatus, publishAction, shareTransition, startShare, type LinkStatus, type PublishAction, type ShareEvent, type ShareFlow, type CandidateState, type ShareLeaf, type ShareNotice } from "./share-flow";
import { requestLink, requestPreview, requestPublish, requestRevoke } from "./share-requests";
import { EXPIRY_LABEL, leftOutText, shareDate } from "./share-summary";
import { SharedPage } from "./shared-thread";
import { useNowUntil } from "./use-now-until";

type Dispatch = (event: ShareEvent) => void;

const STATUS: Record<LinkStatus, { label: string; dot: string }> = {
  checking: { label: "Checking link", dot: "bg-muted-foreground/40" },
  unknown: { label: "Could not check the link", dot: "bg-destructive" },
  none: { label: "Not shared", dot: "bg-muted-foreground/40" },
  current: { label: "Shared", dot: "bg-positive" },
  live: { label: "Shared", dot: "bg-positive" },
  unsaved: { label: "Shared, expiry not saved", dot: "bg-warning" },
  outdated: { label: "Shared, older version", dot: "bg-warning" },
  expired: { label: "Link expired", dot: "bg-muted-foreground" },
};

/** One sentence on who can read what, and what the next press does. Dates are the reader's own. */
function statusLine(status: LinkStatus, share: ChatShare | null, unsaved: boolean): string | null {
  const expiry = unsaved ? " and the new expiry" : "";
  const ending = share?.expiresAt ? `ends on ${shareDate(share.expiresAt)}` : "never expires";
  switch (status) {
    case "none":
      return "Create a link to publish the preview. Anyone with the link can read it without signing in.";
    case "current":
      return "Anyone with the link can read the preview without signing in.";
    case "live":
      return share ? `Anyone with the link can read the version from ${shareDate(share.updatedAt)}.` : null;
    case "unsaved":
      return share ? `The link still ${ending}. Update it to save the new expiry.` : null;
    case "outdated":
      if (!share) return null;
      return `The link still shows the version from ${shareDate(share.updatedAt)}${unsaved ? ` and ${ending}` : ""}. Update it to publish the preview${expiry}.`;
    case "expired":
      return share?.expiresAt ? `The link stopped working on ${shareDate(share.expiresAt)}. Renew it to publish the preview${expiry} at the same address.` : null;
    default:
      return null;
  }
}

const ACTION_LABEL: Record<Exclude<PublishAction, null>, { idle: string; busy: string }> = {
  create: { idle: "Create link", busy: "Creating link" },
  update: { idle: "Update link", busy: "Updating link" },
  renew: { idle: "Renew link", busy: "Renewing link" },
};

function noticeText(state: ShareFlow, status: LinkStatus): { text: string; alert: boolean } | null {
  const { notice, candidate } = state;
  if (notice?.kind === "failed") {
    const fallback = notice.action === "stop" ? "Could not stop sharing" : "Could not publish the link";
    return { text: notice.error ?? fallback, alert: true };
  }
  if (notice?.kind === "link-changed") {
    return { text: SHARE_LINK_CHANGED, alert: true };
  }
  if (candidate.status === "ready" && candidate.changed) {
    return { text: status === "current" ? "The chat changed. The link already shows the new preview." : "The chat changed. Check the new preview, then try again.", alert: false };
  }
  if (notice?.kind === "published" && status !== "expired") {
    if (notice.created) return { text: "Link created. Copy it to share.", alert: false };
    return { text: status === "current" ? "Link updated. It now shows the preview." : "Link updated.", alert: false };
  }
  if (notice?.kind === "stopped") return { text: "Sharing stopped. The old link no longer works.", alert: false };
  return null;
}

function Waiting({ label }: { label: string }) {
  return (
    <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <OrbitMark busy tone="accent" className="size-4" />
      {label}
    </p>
  );
}

const fullWidth = "w-full sm:w-auto lg:w-full pointer-coarse:h-11 aria-disabled:cursor-default aria-disabled:opacity-50";
const askButton = "flex-1 pointer-coarse:h-11 aria-disabled:cursor-default aria-disabled:opacity-50";

function Ask({ label, text, children }: { label: string; text: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-3 rounded-lg border bg-surface-raised p-3 lg:mt-auto">
      <p className="text-sm">{text}</p>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}

function LinkField({ share, primary, copyRef }: { share: ChatShare; primary: boolean; copyRef: RefObject<HTMLButtonElement | null> }) {
  const { copied, failed, copy } = useCopy();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <p data-evidence-redact className="h-9 min-w-0 flex-1 truncate rounded-md border bg-surface-sunken px-3 font-mono text-meta leading-9 select-all">{share.url}</p>
        <Button ref={copyRef} variant={primary ? "default" : "outline"} onClick={() => copy(share.url)} className="shrink-0 pointer-coarse:h-11">
          {copied ? <CheckIcon weight="regular" className="size-3.5" /> : null}
          Copy link
        </Button>
      </div>
      <span aria-live="polite" className="sr-only">{copied ? "Copied" : ""}</span>
      {failed ? <p role="alert" className="text-meta text-destructive">Could not copy. Select the link and copy it.</p> : null}
    </div>
  );
}

function ExpiryField({ state, share, now, dispatch }: { state: ShareFlow; share: ChatShare | null; now: number; dispatch: Dispatch }) {
  const id = useId();
  const busy = state.pending?.kind === "publish";
  const ends = share?.expiresAt && state.expiry === share.expiry && Date.parse(share.expiresAt) > now ? `Ends ${shareDate(share.expiresAt)}` : null;
  return (
    <>
      <dt><Label htmlFor={id} className="text-meta font-normal text-muted-foreground">Expires</Label></dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <Select
          value={state.expiry ?? "never"}
          disabled={state.expiry === null || busy}
          onValueChange={(value) => {
            const expiry = SHARE_EXPIRIES.find((option) => option === value);
            if (expiry) dispatch({ type: "choose-expiry", expiry });
          }}
        >
          <SelectTrigger id={id} size="sm" className="w-28 pointer-coarse:min-h-touch"><SelectValue placeholder="Never" /></SelectTrigger>
          <SelectContent>
            {SHARE_EXPIRIES.map((expiry) => (
              <SelectItem key={expiry} value={expiry} className="pointer-coarse:min-h-touch">{EXPIRY_LABEL[expiry]}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {ends ? <span className="text-meta text-muted-foreground">{ends}</span> : null}
      </dd>
    </>
  );
}

/**
 * Moves focus to the control that takes over when the focused one goes away. The dialog's focus trap parks focus on the
 * dialog itself when a focused button unmounts, so focus on an ancestor of the panel counts as lost too. Focus the owner
 * put elsewhere, such as in the preview, stays where it is.
 */
function useHandOff(panel: RefObject<HTMLElement | null>, target: RefObject<HTMLElement | null>, when: unknown, enabled = true) {
  const handled = useRef<unknown>(null);
  useEffect(() => {
    const root = panel.current;
    if (!enabled || when === null || !root || handled.current === when) return;
    handled.current = when;
    const active = document.activeElement;
    if (active && active !== document.body && !root.contains(active) && !active.contains(root)) return;
    target.current?.focus();
  }, [panel, target, when, enabled]);
}

/** Who can read the link, what it shows, and the one next step. It comes before the preview, so Tab reaches it first. */
function LinkPanel({ state, dispatch, now, onClose, className }: { state: ShareFlow; dispatch: Dispatch; now: number; onClose: () => void; className?: string }) {
  const panel = useRef<HTMLElement>(null);
  const copyRef = useRef<HTMLButtonElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const stopRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const status = linkStatus(state, now);
  const action = publishAction(status);
  const share = state.link.status === "ready" ? state.link.share : null;
  const { pending, candidate } = state;
  const publishing = pending?.kind === "publish";
  const confirming = pending?.kind === "confirm-stop" || pending?.kind === "stop";
  const canPublish = candidate.status === "ready" && pending === null;
  const left = candidate.status === "ready" ? leftOutText(candidate.preview.leftOut) : null;
  const notice = noticeText(state, status);
  const [answered, setAnswered] = useState<{ back: "stop" | "action" } | null>(null);
  const discarding = pending?.kind === "confirm-discard";

  // A pending confirmation can defer new preview focus, but cannot replay an already handled preview.
  useHandOff(panel, action ? primaryRef : copyRef, candidate.status === "ready" && candidate.changed ? candidate : null, pending === null);
  useHandOff(panel, copyRef, state.notice?.kind === "published" ? state.notice : null);
  useHandOff(panel, primaryRef, state.notice?.kind === "stopped" && state.link.status === "ready" ? state.notice : null);
  useHandOff(panel, cancelRef, pending?.kind === "confirm-stop" ? pending : null);
  useHandOff(panel, answered?.back === "action" ? primaryRef : stopRef, answered);
  useEffect(() => { if (discarding) keepRef.current?.focus(); }, [discarding]);

  const { label, dot } = STATUS[status];
  const line = statusLine(status, share, hasUnsavedExpiry(state));
  return (
    <section ref={panel} aria-label="Link" className={cn("flex min-w-0 flex-col gap-4 sm:gap-5", className)}>
      <div className="flex min-w-0 flex-col gap-1.5">
        <p className="flex items-center gap-2 text-sm font-medium" data-link-status={status}>
          {status === "checking" ? <OrbitMark busy tone="accent" className="size-4" /> : <span aria-hidden className={cn("size-2 shrink-0 rounded-full", dot)} />}
          {label}
        </p>
        {line ? <p className="text-sm text-muted-foreground">{line}</p> : null}
        {status === "unknown" ? (
          <Button variant="outline" size="sm" onClick={() => dispatch({ type: "link-retry" })} className="w-fit pointer-coarse:h-11">Retry</Button>
        ) : null}
      </div>

      {state.link.status === "ready" ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3 text-sm">
          {left ? (
            <>
              <dt className="text-meta text-muted-foreground">Left out</dt>
              <dd className="min-w-0 break-words">{left}</dd>
            </>
          ) : null}
          <ExpiryField state={state} share={share} now={now} dispatch={dispatch} />
        </dl>
      ) : null}

      {share ? <LinkField share={share} primary={action === null && status !== "expired"} copyRef={copyRef} /> : null}

      {action ? (
        <Button
          ref={primaryRef}
          aria-disabled={!canPublish || undefined}
          aria-busy={publishing || undefined}
          onClick={() => { if (canPublish) dispatch({ type: "publish" }); }}
          className={fullWidth}
        >
          {publishing ? <OrbitMark busy tone="mono" className="size-4" /> : null}
          {publishing ? ACTION_LABEL[action].busy : ACTION_LABEL[action].idle}
        </Button>
      ) : null}

      <div aria-live="polite" className="-mt-2 empty:hidden">
        {notice ? <p role={notice.alert ? "alert" : "status"} className={cn("text-sm break-words", notice.alert ? "text-destructive" : "text-muted-foreground")}>{notice.text}</p> : null}
      </div>

      {confirming ? (
        <Ask label="Stop sharing" text="The link stops working for everyone. Sharing again makes a new link.">
          <Button
            ref={cancelRef}
            variant="ghost"
            aria-disabled={pending?.kind === "stop" || undefined}
            onClick={() => {
              if (pending?.kind !== "confirm-stop") return;
              dispatch({ type: "keep" });
              setAnswered({ back: "stop" });
            }}
            className={askButton}
          >
            Cancel
          </Button>
          <Button
            variant="destructive"
            aria-disabled={pending?.kind === "stop" || undefined}
            aria-busy={pending?.kind === "stop" || undefined}
            onClick={() => dispatch({ type: "confirm-stop" })}
            className={askButton}
          >
            {pending?.kind === "stop" ? "Stopping" : "Stop sharing"}
          </Button>
        </Ask>
      ) : discarding ? (
        <Ask label="Unsaved expiry" text="The new expiry is not saved.">
          <Button
            ref={keepRef}
            variant="ghost"
            onClick={() => {
              dispatch({ type: "keep" });
              setAnswered({ back: "action" });
            }}
            className={askButton}
          >
            Keep editing
          </Button>
          <Button variant="outline" onClick={onClose} className={askButton}>Discard</Button>
        </Ask>
      ) : share ? (
        <div className="border-t pt-4 lg:mt-auto">
          <Button ref={stopRef} variant="ghost" aria-disabled={pending !== null || undefined} onClick={() => dispatch({ type: "stop" })} className={cn(fullWidth, "text-destructive hover:text-destructive")}>
            Stop sharing
          </Button>
        </div>
      ) : status === "none" ? (
        <p className="border-t pt-4 text-meta text-muted-foreground lg:mt-auto">You can stop sharing at any time, here or in Settings.</p>
      ) : null}
    </section>
  );
}

function PreviewPane({ state, dispatch, className }: { state: ShareFlow; dispatch: Dispatch; className?: string }) {
  const { candidate } = state;
  let body: ReactNode;
  switch (candidate.status) {
    case "ready":
      body = <SharedPage snapshot={candidate.preview.snapshot} artifacts="preview" heading="h3" meta="Read-only copy · Preview" />;
      break;
    case "loading":
      body = <Waiting label="Loading preview" />;
      break;
    case "waiting":
      body = <Waiting label={candidate.reason === "running" ? "Reply in progress" : "Not saved yet"} />;
      break;
    case "failed":
      body = (
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-sm text-destructive">
            {candidate.tooLarge ? "This branch is too large to share. The limit is 5 MB." : "Could not load the preview."}
          </p>
          <Button variant="outline" size="sm" onClick={() => dispatch({ type: "preview-retry" })} className="pointer-coarse:h-11">Retry</Button>
        </div>
      );
      break;
  }
  return (
    <div role="region" aria-label="Preview" tabIndex={0} className={cn("min-h-0 min-w-0 overflow-x-hidden overflow-y-auto overscroll-contain rounded-lg border bg-background px-4 py-6 outline-none scrollbar-thin focus-visible:ring-focus focus-visible:ring-ring/50 sm:px-6", className)}>
      {body}
    </div>
  );
}

/** Nothing here sends a request, so each state renders the same in a test as in the dialog. */
export function ShareFlowView({ state, dispatch, now, onClose }: { state: ShareFlow; dispatch: Dispatch; now: number; onClose: () => void }) {
  return (
    <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(var(--spacing-share-preview-min),1fr)] gap-5 overflow-y-auto px-4 pb-4 scrollbar-thin sm:px-6 sm:pb-6 lg:grid-cols-[minmax(0,1fr)_var(--spacing-share-panel)] lg:grid-rows-1 lg:gap-6 lg:pt-1">
      <LinkPanel state={state} dispatch={dispatch} now={now} onClose={onClose} className="lg:col-start-2 lg:row-start-1" />
      <PreviewPane state={state} dispatch={dispatch} className="lg:col-start-1 lg:row-start-1" />
    </div>
  );
}

/** What a write that did not land leaves for the owner to read: its failure, or the preview that changed under it. */
function refusal({ notice, candidate }: ShareFlow): ShareNotice | CandidateState | null {
  if (notice?.kind === "failed") return notice;
  return (candidate.status === "loading" || candidate.status === "ready") && candidate.changed ? candidate : null;
}

/** The panel draws a changed preview's line only once that preview has loaded. */
const drawn = (refused: ShareNotice | CandidateState) => !("status" in refused) || refused.status === "ready";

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

  const { link, candidate, pending } = state;
  const writing = pending?.kind === "publish" || pending?.kind === "stop";
  const refused = refusal(state);
  const shownRefusal = useRef<typeof refused>(null);
  // A write that is sending, or one refused while the dialog was closed, must be on screen at the next open.
  useEffect(() => {
    if (open && (refused === null || drawn(refused))) shownRefusal.current = refused;
    onReopen(writing || (refused !== null && refused !== shownRefusal.current));
  }, [open, writing, refused, onReopen]);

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
  const view = <ShareFlowView state={state} dispatch={dispatch} now={now} onClose={() => onOpenChange(false)} />;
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
