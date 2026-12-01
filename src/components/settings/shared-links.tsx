"use client";

import { useEffect, useReducer, useState } from "react";
import Link from "next/link";
import { CheckIcon } from "@phosphor-icons/react";
import { SHARE_LINK_CHANGED, shareListSchema, type ShareList, type ShareSummary } from "@/lib/share/contract";
import { useLatestRequest, useLoaded, type Loaded } from "@/lib/request-json";
import { idleSubmit, submitTransition } from "@/lib/submit-state";
import { cn } from "@/lib/utils";
import { useCopy } from "@/components/chat/use-copy";
import { OrbitMark } from "@/components/orbit-mark";
import { requestRevoke } from "@/components/share/share-requests";
import { isExpired, shareDate } from "@/components/share/share-summary";
import { useNowUntil } from "@/components/share/use-now-until";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export function withoutShare(list: ShareList, chatId: string): ShareList {
  return { shares: list.shares.filter((share) => share.chatId !== chatId) };
}

function statusText(share: ShareSummary, now: number) {
  const updated = `Updated ${shareDate(share.updatedAt)}`;
  if (isExpired(share, now)) return `Expired ${shareDate(share.expiresAt ?? share.updatedAt)} · ${updated}`;
  return `${share.expiresAt === null ? "Never expires" : `Expires ${shareDate(share.expiresAt)}`} · ${updated}`;
}

const rowAction = "pointer-coarse:h-11";

function LinkRow({ share, now, onRevoke }: { share: ShareSummary; now: number; onRevoke: (share: ShareSummary) => void }) {
  const { copied, failed, copy } = useCopy();
  const expired = isExpired(share, now);
  return (
    <li data-share-row data-expired={expired || undefined} className="grid grid-cols-1 gap-x-4 gap-y-2 px-5 py-3.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
      <div className="min-w-0">
        <p className="flex min-w-0 items-center gap-2 text-sm">
          <span aria-hidden className={cn("size-2 shrink-0 rounded-full", expired ? "bg-muted-foreground" : "bg-positive")} />
          <span className="truncate">{share.title}</span>
        </p>
        <p className="mt-0.5 pl-4 text-meta text-muted-foreground">{statusText(share, now)}</p>
        {failed ? <p role="alert" className="mt-0.5 pl-4 text-meta text-destructive">Could not copy the link</p> : null}
      </div>
      <div className="-ml-2.5 flex shrink-0 flex-wrap items-center gap-1 pl-4 sm:-mr-2.5 sm:ml-0 sm:pl-0">
        <span aria-live="polite" className="sr-only">{copied ? "Copied" : ""}</span>
        {expired ? null : (
          <Button variant="ghost" size="xs" onClick={() => copy(share.url)} className={rowAction}>
            {copied ? <CheckIcon weight="regular" /> : null}
            Copy link
          </Button>
        )}
        <Button asChild variant="ghost" size="xs" className={rowAction}>
          <Link href={`/c/${encodeURIComponent(share.chatId)}`}>{expired ? "Open chat to renew" : "Open chat"}</Link>
        </Button>
        <Button variant="ghost" size="xs" onClick={() => onRevoke(share)} className={cn(rowAction, "text-destructive hover:text-destructive")}>Stop sharing</Button>
      </div>
    </li>
  );
}

/** Only a loaded answer can read as No shared links, so a slow or failed load never looks empty. */
export function SharedLinksView({ list, now, onRetry, onRevoke }: {
  list: Loaded<ShareList>;
  now: number;
  onRetry: () => void;
  onRevoke: (share: ShareSummary) => void;
}) {
  let body;
  if (list.status === "failed") {
    body = (
      <div className="flex items-center gap-3 px-5 py-3">
        <p role="alert" className="min-w-0 flex-1 text-sm text-destructive">Could not load shared links</p>
        <Button variant="outline" size="xs" onClick={onRetry} className="pointer-coarse:h-11">Retry</Button>
      </div>
    );
  } else if (list.status === "done" || list.status === "revalidating") {
    body = list.data.shares.length === 0
      ? <p className="px-5 py-3 text-sm text-muted-foreground">No shared links</p>
      : <ul className="divide-y">{list.data.shares.map((share) => <LinkRow key={share.chatId} share={share} now={now} onRevoke={onRevoke} />)}</ul>;
  } else {
    body = (
      <p role="status" className="flex items-center gap-2 px-5 py-3 text-sm text-muted-foreground">
        <OrbitMark busy tone="accent" className="size-4" />
        <span className="sr-only">Loading shared links</span>
      </p>
    );
  }
  return (
    <section id="shared-links" aria-labelledby="shared-links-heading" className="scroll-mt-6 rounded-xl border bg-card shadow-card">
      <div className="border-b px-5 py-2.5">
        <h2 id="shared-links-heading" className="text-sm font-medium">Shared links</h2>
      </div>
      {body}
    </section>
  );
}

function RevokeDialog({ share, onClose, onRevoked, onConflict }: {
  share: ShareSummary | null;
  onClose: () => void;
  onRevoked: (chatId: string) => void;
  onConflict: () => void;
}) {
  const [state, dispatch] = useReducer(submitTransition, idleSubmit);
  const [conflict, setConflict] = useState(false);
  const latest = useLatestRequest();
  const pending = state.status === "pending";
  function revoke() {
    if (!share || pending || conflict) return;
    dispatch({ type: "submit" });
    const done = () => {
      dispatch({ type: "succeed" });
      onRevoked(share.chatId);
    };
    void requestRevoke(share.chatId, share.revision, latest(), {
      onOk: done,
      // 404 means the chat is gone, and its link went with it, which is what Revoke asked for.
      onFailed: (failure) => {
        if (failure.kind === "http" && failure.status === 404) return done();
        if (failure.kind === "http" && failure.status === 412) {
          setConflict(true);
          dispatch({ type: "fail", error: SHARE_LINK_CHANGED });
          onConflict();
          return;
        }
        dispatch({ type: "fail", error: (failure.kind === "http" && failure.error) || "Could not stop sharing." });
      },
    });
  }
  function close() {
    if (pending) return;
    setConflict(false);
    dispatch({ type: "edit" });
    onClose();
  }
  return (
    <Dialog open={share !== null} onOpenChange={(open) => { if (!open) close(); }}>
      {share ? (
        <DialogContent showCloseButton={!pending} onEscapeKeyDown={(event) => { if (pending) event.preventDefault(); }} onInteractOutside={(event) => { if (pending) event.preventDefault(); }} className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="leading-snug break-words">Stop sharing {share.title}?</DialogTitle>
            <DialogDescription>The link stops working for everyone. Sharing again makes a new link.</DialogDescription>
          </DialogHeader>
          {state.status === "failed" ? <p role="alert" className="text-sm text-destructive">{state.error}</p> : null}
          <DialogFooter>
            <Button data-autofocus variant="ghost" onClick={close} disabled={pending} className="pointer-coarse:h-11">Cancel</Button>
            <Button variant="destructive" aria-disabled={pending || conflict || undefined} aria-busy={pending || undefined} onClick={revoke} className="pointer-coarse:h-11 aria-disabled:cursor-default aria-disabled:opacity-50">{pending ? "Stopping" : "Stop sharing"}</Button>
          </DialogFooter>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

export function SharedLinks() {
  const [list, load, reload, reset] = useLoaded<ShareList>({ status: "pending" });
  const [revoking, setRevoking] = useState<ShareSummary | null>(null);
  useEffect(() => load("/api/shares", {}, shareListSchema), [load]);
  const loaded = list.status === "done" || list.status === "revalidating" ? list.data.shares : [];
  const now = useNowUntil(loaded.map((share) => share.expiresAt));
  return (
    <>
      <SharedLinksView list={list} now={now} onRetry={() => load("/api/shares", {}, shareListSchema)} onRevoke={setRevoking} />
      <RevokeDialog
        share={revoking}
        onClose={() => setRevoking(null)}
        onConflict={() => reload("/api/shares", {}, shareListSchema)}
        onRevoked={(chatId) => {
          setRevoking(null);
          if (list.status === "done" || list.status === "revalidating") reset({ status: "done", data: withoutShare(list.data, chatId) });
        }}
      />
    </>
  );
}
