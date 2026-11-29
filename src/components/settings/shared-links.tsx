"use client";

import { useEffect, useReducer, useState } from "react";
import Link from "next/link";
import { CheckIcon } from "@phosphor-icons/react";
import { shareListSchema, type ShareSummary } from "@/lib/share/contract";
import { useLatestRequest, useLoaded, type Loaded } from "@/lib/request-json";
import { idleSubmit, submitTransition } from "@/lib/submit-state";
import { useCopy } from "@/components/chat/use-copy";
import { OrbitMark } from "@/components/orbit-mark";
import { requestRevoke } from "@/components/share/share-requests";
import { isExpired, shareDate } from "@/components/share/share-summary";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

type ShareList = { shares: ShareSummary[] };

export function withoutShare(list: ShareList, chatId: string): ShareList {
  return { shares: list.shares.filter((share) => share.chatId !== chatId) };
}

function expiryText(share: ShareSummary, now: number) {
  if (isExpired(share, now)) return "Expired";
  return share.expiresAt === null ? "Never expires" : `Expires ${shareDate(share.expiresAt)}`;
}

function LinkRow({ share, now, onRevoke }: { share: ShareSummary; now: number; onRevoke: (share: ShareSummary) => void }) {
  const { copied, failed, copy } = useCopy();
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3">
      <div className="min-w-0 flex-1 basis-48">
        <p className="truncate text-sm">{share.title}</p>
        <p className="text-meta text-muted-foreground">Updated {shareDate(share.updatedAt)} · {expiryText(share, now)}</p>
      </div>
      <div className="-mr-2 flex shrink-0 items-center gap-0.5">
        <span aria-live="polite" className="sr-only">{copied ? "Copied" : failed ? "Copy failed" : ""}</span>
        <Button variant="ghost" size="xs" onClick={() => copy(share.url)} className="pointer-coarse:h-11">
          {copied ? <CheckIcon weight="regular" /> : null}
          Copy
        </Button>
        <Button asChild variant="ghost" size="xs" className="pointer-coarse:h-11">
          <Link href={`/c/${encodeURIComponent(share.chatId)}`}>Open chat</Link>
        </Button>
        <Button variant="ghost" size="xs" onClick={() => onRevoke(share)} className="text-destructive hover:text-destructive pointer-coarse:h-11">Revoke</Button>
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

function RevokeDialog({ share, onClose, onRevoked }: { share: ShareSummary | null; onClose: () => void; onRevoked: (chatId: string) => void }) {
  const [state, dispatch] = useReducer(submitTransition, idleSubmit);
  const latest = useLatestRequest();
  const pending = state.status === "pending";
  function revoke() {
    if (!share || pending) return;
    dispatch({ type: "submit" });
    const done = () => {
      dispatch({ type: "succeed" });
      onRevoked(share.chatId);
    };
    void requestRevoke(share.chatId, latest(), {
      onOk: done,
      // 404 means the chat is gone, and its link went with it, which is what Revoke asked for.
      onFailed: (failure) => {
        if (failure.kind === "http" && failure.status === 404) return done();
        dispatch({ type: "fail", error: (failure.kind === "http" && failure.error) || "Could not revoke." });
      },
    });
  }
  function close() {
    if (pending) return;
    dispatch({ type: "edit" });
    onClose();
  }
  return (
    <Dialog open={share !== null} onOpenChange={(open) => { if (!open) close(); }}>
      {share ? (
        <DialogContent showCloseButton={!pending} onEscapeKeyDown={(event) => { if (pending) event.preventDefault(); }} onInteractOutside={(event) => { if (pending) event.preventDefault(); }} className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="leading-snug break-words">Revoke the link to {share.title}?</DialogTitle>
            <DialogDescription>The link stops working for everyone.</DialogDescription>
          </DialogHeader>
          {state.status === "failed" ? <p role="alert" className="text-sm text-destructive">{state.error}</p> : null}
          <DialogFooter>
            <Button variant="ghost" onClick={close} disabled={pending} className="pointer-coarse:h-11">Cancel</Button>
            <Button variant="destructive" disabled={pending} onClick={revoke} className="pointer-coarse:h-11">Revoke</Button>
          </DialogFooter>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

export function SharedLinks() {
  const [list, load, , reset] = useLoaded<ShareList>({ status: "pending" });
  const [revoking, setRevoking] = useState<ShareSummary | null>(null);
  useEffect(() => load("/api/shares", {}, shareListSchema), [load]);
  return (
    <>
      <SharedLinksView list={list} now={Date.now()} onRetry={() => load("/api/shares", {}, shareListSchema)} onRevoke={setRevoking} />
      <RevokeDialog
        share={revoking}
        onClose={() => setRevoking(null)}
        onRevoked={(chatId) => {
          setRevoking(null);
          if (list.status === "done" || list.status === "revalidating") reset({ status: "done", data: withoutShare(list.data, chatId) });
        }}
      />
    </>
  );
}
