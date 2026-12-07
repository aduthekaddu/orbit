"use client";

import { useEffect, useLayoutEffect, useReducer, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useAuiState } from "@assistant-ui/react";
import { useLatestRequest } from "@/lib/request-json";
import { FeatureBoundary, FeatureLoading } from "@/components/lazy-feature";
import { shareView } from "./share-frame";
import { asksBeforeClose, shareTransition, startShare, visibleNotice, type ShareLeaf } from "./share-flow";
import { requestLink, requestPreview, requestPublish, requestRevoke } from "./share-requests";
import { useNowUntil } from "./use-now-until";

function leafOf(kind: ShareLeaf["kind"], id: string | null): ShareLeaf {
  return kind === "saved" && id !== null ? { kind, id } : { kind: kind === "saved" ? "unsaved" : kind };
}

/**
 * One share session. The dialog or sheet is the page's own code, which keeps it on screen while this code downloads, so
 * the session draws its view into the frame's `slot`: the view takes its state in the same render as the reducer that
 * holds it, and a focus that moves when an answer arrives lands on the control that answer shows. The session outlives
 * a close, so closing never cancels a write and a resize between dialog and sheet keeps its state. The link loads once,
 * the preview follows the branch on screen while open, and each request runs on entering its state.
 */
export function ShareSession({ chatId, savedIds, open, onOpenChange, onReopen, slot, requestOpenChange }: {
  chatId: string;
  savedIds: ReadonlySet<string>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onReopen: (reopen: boolean) => void;
  slot: HTMLElement | null;
  /** The frame asks the session before it closes: a pending expiry asks inside the panel first. */
  requestOpenChange: RefObject<((open: boolean) => void) | null>;
}) {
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

  const changeOpen = (next: boolean) => {
    if (!next && asksBeforeClose(state)) dispatch({ type: "close" });
    else onOpenChange(next);
  };
  useLayoutEffect(() => {
    requestOpenChange.current = changeOpen;
    return () => {
      requestOpenChange.current = null;
    };
  });
  if (!slot) return null;
  return createPortal(
    <FeatureBoundary loading={<FeatureLoading className="min-h-0 flex-1 px-4 sm:px-6" />}>
      <shareView.Feature state={state} dispatch={dispatch} now={now} onClose={() => onOpenChange(false)} />
    </FeatureBoundary>,
    slot,
  );
}
