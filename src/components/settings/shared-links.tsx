"use client";

import { useEffect, useReducer, useState } from "react";
import Link from "next/link";
import { CheckIcon } from "@phosphor-icons/react";
import { SHARE_LINK_CHANGED, shareListSchema, type ShareList, type ShareSummary } from "@/lib/share/contract";
import { useLatestRequest, useLoaded, type Loaded } from "@/lib/request-json";
import { idleSubmit, submitTransition } from "@/lib/submit-state";
import { useCopy } from "@/components/chat/use-copy";
import { Alert } from "@/components/page/failure";
import { RowControls, RowShell, RowText } from "@/components/page/row";
import { Section } from "@/components/page/section";
import { Status } from "@/components/page/status";
import { useShown } from "@/components/use-shown";
import { Skeleton } from "@/components/ui/skeleton";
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
    <RowShell as="li" note data-share-row data-expired={expired || undefined}>
      <RowText
        title={<Status tone={expired ? "idle" : "working"} className="min-w-0 whitespace-normal text-foreground wrap-anywhere">{share.title}</Status>}
        note={<>{statusText(share, now)}{failed ? <Alert text="Could not copy the link" className="mt-0.5" /> : null}</>}
      />
      <RowControls className="flex-wrap gap-1">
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
        <Button variant="ghost" size="xs" onClick={() => onRevoke(share)} className={`${rowAction} text-destructive hover:text-destructive`}>Stop sharing</Button>
      </RowControls>
    </RowShell>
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
    body = <Alert text="Could not load shared links" onRetry={onRetry} className="mt-0" />;
  } else if (list.status === "done" || list.status === "revalidating") {
    body = list.data.shares.length === 0
      ? <p className="py-3 text-sm text-muted-foreground">No shared links</p>
      : <ul>{list.data.shares.map((share) => <LinkRow key={share.chatId} share={share} now={now} onRevoke={onRevoke} />)}</ul>;
  } else {
    body = (
      <div role="status" className="py-3">
        <Skeleton className="h-4 w-40" />
        <span className="sr-only">Loading shared links</span>
      </div>
    );
  }
  return (
    <Section id="shared-links" heading="Shared links" headingId="shared-links-heading">
      {body}
    </Section>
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
  // The content stays mounted while the dialog plays its exit: `open` alone drives the Dialog.
  const shown = useShown(share);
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
      {shown ? (
        <DialogContent variant="calm" onEscapeKeyDown={(event) => { if (pending) event.preventDefault(); }} onInteractOutside={(event) => { if (pending) event.preventDefault(); }}>
          <DialogHeader>
            <DialogTitle className="leading-snug break-words">Stop sharing {shown.title}?</DialogTitle>
            <DialogDescription>The link stops working for everyone. Sharing again makes a new link.</DialogDescription>
          </DialogHeader>
          {state.status === "failed" ? <Alert text={state.error} className="mt-0" /> : null}
          <DialogFooter>
            <Button data-autofocus onClick={close} disabled={pending} className="pointer-coarse:h-11">Cancel</Button>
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
