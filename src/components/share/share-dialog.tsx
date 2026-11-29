"use client";

import { useEffect, useId, useReducer, useRef, useState } from "react";
import { useAuiState } from "@assistant-ui/react";
import { CheckIcon, ShareNetworkIcon } from "@phosphor-icons/react";
import { SHARE_EXPIRIES, type ShareSummary } from "@/lib/share/contract";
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
import { shareTransition, startShare, type ShareEvent, type ShareFlow, type ShareNotice } from "./share-flow";
import { requestPreview, requestPublish, requestRevoke } from "./share-requests";
import { EXPIRY_LABEL, isExpired, leftOutLine } from "./share-summary";
import { SharedThread } from "./shared-thread";

type Reviewing = Extract<ShareFlow, { preview: unknown }>;
type Dispatch = (event: ShareEvent) => void;

function Waiting({ label }: { label: string }) {
  return (
    <p role="status" className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
      <OrbitMark busy tone="accent" className="size-4" />
      {label}
    </p>
  );
}

function noticeText(notice: ShareNotice, hasShare: boolean): string {
  switch (notice.kind) {
    case "changed":
      return "Preview changed";
    case "published":
      return notice.created ? "Link created" : "Link updated";
    case "revoked":
      return "Link revoked";
    case "failed":
      return notice.error ?? (notice.action === "revoke" ? "Could not revoke link" : hasShare ? "Could not update link" : "Could not create link");
  }
}

function NoticeLine({ notice, hasShare }: { notice: ShareNotice; hasShare: boolean }) {
  const failed = notice.kind === "failed";
  return (
    <p
      role={failed ? "alert" : "status"}
      className={cn("shrink-0 text-sm break-words", failed ? "text-destructive" : notice.kind === "changed" ? "font-medium text-warning" : "text-muted-foreground")}
    >
      {noticeText(notice, hasShare)}
    </p>
  );
}

function LinkRow({ share }: { share: ShareSummary }) {
  const { copied, failed, copy } = useCopy();
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border bg-surface-sunken py-1.5 pr-1.5 pl-3">
      <p data-evidence-redact className="min-w-0 flex-1 font-mono text-meta break-all select-all">{share.url}</p>
      {isExpired(share, Date.now()) ? <span className="text-meta text-muted-foreground">Expired</span> : null}
      <span aria-live="polite" className="sr-only">{copied ? "Copied" : failed ? "Copy failed" : ""}</span>
      <Button variant="outline" size="sm" onClick={() => copy(share.url)} className="pointer-coarse:h-11">
        {copied ? <CheckIcon weight="regular" className="size-3.5" /> : null}
        Copy link
      </Button>
    </div>
  );
}

function Controls({ state, dispatch }: { state: Reviewing; dispatch: Dispatch }) {
  const id = useId();
  const share = state.preview.share;
  const busy = state.step === "publishing";
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-3">
      <Label htmlFor={id} className="text-meta font-normal text-muted-foreground">Expires</Label>
      <Select
        value={state.expiry}
        disabled={busy}
        onValueChange={(value) => {
          const expiry = SHARE_EXPIRIES.find((option) => option === value);
          if (expiry) dispatch({ type: "choose-expiry", expiry });
        }}
      >
        <SelectTrigger id={id} size="sm" className="w-28 pointer-coarse:min-h-touch"><SelectValue /></SelectTrigger>
        <SelectContent>
          {SHARE_EXPIRIES.map((expiry) => (
            <SelectItem key={expiry} value={expiry} className="pointer-coarse:min-h-touch">{EXPIRY_LABEL[expiry]}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
        {share ? (
          <Button variant="ghost" disabled={busy} onClick={() => dispatch({ type: "revoke" })} className="text-destructive hover:text-destructive pointer-coarse:h-11">
            Revoke link
          </Button>
        ) : null}
        <Button disabled={busy} onClick={() => dispatch({ type: "publish" })} className="pointer-coarse:h-11">
          {share ? "Update link" : "Create link"}
        </Button>
      </div>
    </div>
  );
}

function RevokeConfirm({ state, dispatch }: { state: Reviewing; dispatch: Dispatch }) {
  const busy = state.step === "revoking";
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
      <p className="min-w-0 flex-1 basis-48 text-sm">The link stops working for everyone.</p>
      <Button variant="ghost" disabled={busy} onClick={() => dispatch({ type: "keep" })} className="pointer-coarse:h-11">Cancel</Button>
      <Button variant="destructive" disabled={busy} onClick={() => dispatch({ type: "confirm-revoke" })} className="pointer-coarse:h-11">Revoke</Button>
    </div>
  );
}

function Review({ state, dispatch }: { state: Reviewing; dispatch: Dispatch }) {
  const { preview } = state;
  const left = leftOutLine(preview.leftOut);
  const notice = state.step === "review" ? state.notice : null;
  return (
    <>
      <div className="flex shrink-0 flex-col gap-1">
        <p className="text-sm font-medium text-foreground">Anyone with the link can see exactly this thread.</p>
        {left ? <p className="text-meta text-muted-foreground">{left}</p> : null}
        {notice ? <NoticeLine notice={notice} hasShare={preview.share !== null} /> : null}
      </div>
      <div role="region" aria-label="Preview" tabIndex={0} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain rounded-lg border bg-background px-4 py-5 outline-none scrollbar-thin focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <h3 className="mx-auto mb-6 max-w-chat text-h4 font-semibold text-balance break-words">{preview.snapshot.title}</h3>
        <SharedThread snapshot={preview.snapshot} artifacts="preview" />
      </div>
      {preview.share ? <LinkRow share={preview.share} /> : null}
      {state.step === "confirming" || state.step === "revoking"
        ? <RevokeConfirm state={state} dispatch={dispatch} />
        : <Controls state={state} dispatch={dispatch} />}
    </>
  );
}

/** Nothing here sends a request, so each step renders the same in a test as in the dialog. */
export function ShareFlowView({ state, dispatch }: { state: ShareFlow; dispatch: Dispatch }) {
  switch (state.step) {
    case "loading":
      return (
        <div className="flex flex-col gap-1">
          {state.notice ? <NoticeLine notice={state.notice} hasShare={false} /> : null}
          <Waiting label="Loading preview" />
        </div>
      );
    case "unavailable":
      return (
        <div className="flex flex-col items-start gap-3 py-2">
          <p role="alert" className="text-sm text-destructive">Preview unavailable</p>
          <Button variant="outline" size="sm" onClick={() => dispatch({ type: "retry" })} className="pointer-coarse:h-11">Retry</Button>
        </div>
      );
    default:
      return <Review state={state} dispatch={dispatch} />;
  }
}

/** One saved leaf's flow. Its parent remounts it when the leaf changes, which drops the old preview and its hash. */
function ShareLeaf({ chatId, leafId }: { chatId: string; leafId: string }) {
  const [state, dispatch] = useReducer(shareTransition, startShare);
  const latest = useLatestRequest();
  useEffect(() => {
    if (state.step === "loading") {
      void requestPreview(chatId, leafId, latest(), {
        onOk: (preview) => dispatch({ type: "loaded", preview }),
        onFailed: () => dispatch({ type: "load-failed" }),
      });
    } else if (state.step === "publishing") {
      void requestPublish(chatId, { leafId, expiry: state.expiry, previewHash: state.preview.previewHash }, latest(), {
        onOk: ({ share }) => dispatch({ type: "published", share }),
        // 409 means the branch changed since this preview, so load the new one and wait for another press.
        onFailed: (failure) => dispatch(failure.kind === "http" && failure.status === 409
          ? { type: "changed" }
          : { type: "publish-failed", error: failure.kind === "http" ? failure.error : null }),
      });
    } else if (state.step === "revoking") {
      void requestRevoke(chatId, latest(), {
        onOk: () => dispatch({ type: "revoked" }),
        onFailed: (failure) => dispatch({ type: "revoke-failed", error: failure.kind === "http" ? failure.error : null }),
      });
    }
  }, [state, chatId, leafId, latest]);
  return <ShareFlowView state={state} dispatch={dispatch} />;
}

/** The leaf is the last message on the branch on screen. Only a saved leaf with no reply running can be previewed. */
function ShareBody({ chatId, savedIds }: { chatId: string; savedIds: ReadonlySet<string> }) {
  const leafId = useAuiState((state) => state.thread.messages.at(-1)?.id ?? null);
  const running = useAuiState((state) => state.thread.isRunning);
  if (running) return <Waiting label="Reply in progress" />;
  if (leafId === null) return <Waiting label="Loading preview" />;
  if (!savedIds.has(leafId)) return <Waiting label="Not saved yet" />;
  return <ShareLeaf key={leafId} chatId={chatId} leafId={leafId} />;
}

/** It loads nothing until opened, so a chat that is never shared never asks for a preview. */
export function ShareAction({ chatId, savedIds }: { chatId: string; savedIds: ReadonlySet<string> }) {
  const desktop = useDesktop();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = (event: Event) => {
    event.preventDefault();
    trigger.current?.focus();
  };
  const body = open ? <ShareBody chatId={chatId} savedIds={savedIds} /> : null;
  return (
    <>
      <Button ref={trigger} variant="ghost" size="icon-sm" aria-label="Share" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)} className="text-muted-foreground hover:text-foreground">
        <ShareNetworkIcon weight="light" className="size-[18px]" />
      </Button>
      {desktop ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent aria-describedby={undefined} onCloseAutoFocus={restoreFocus} className="flex max-h-[min(85dvh,56rem)] flex-col gap-4 sm:max-w-2xl">
            <DialogTitle className="pr-8">Share chat</DialogTitle>
            {body}
          </DialogContent>
        </Dialog>
      ) : (
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent onCloseAutoFocus={restoreFocus}>
            <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
              <SheetTitle>Share chat</SheetTitle>
              {body}
            </div>
          </SheetContent>
        </Sheet>
      )}
    </>
  );
}
