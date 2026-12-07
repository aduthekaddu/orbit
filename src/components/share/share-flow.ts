import type { ChatShareState, PublishedShare, ShareExpiry, SharePreview } from "@/lib/share/contract";
import { isExpired } from "./share-summary";

/** The branch on screen. Only a saved leaf with no reply running can be previewed. */
export type ShareLeaf = { kind: "running" } | { kind: "unsaved" } | { kind: "saved"; id: string };

/** The chat's link, loaded on its own, so a preview that fails never hides Copy or Stop sharing. */
export type LinkState = { status: "loading" } | { status: "failed" } | ({ status: "ready" } & ChatShareState);

type CandidateState =
  | { status: "waiting"; reason: "running" | "unsaved" }
  | { status: "loading"; leafId: string }
  | { status: "failed"; leafId: string; tooLarge: boolean }
  | { status: "ready"; leafId: string; preview: SharePreview };

/** At most one write runs. A publish carries the leaf, hash, and expiry it was pressed for, so a later preview never changes what it sends. */
export type PendingWrite =
  | { kind: "publish"; input: { leafId: string; previewHash: string; expiry: ShareExpiry; revision: number }; created: boolean }
  | { kind: "confirm-stop"; revision: number }
  | { kind: "stop"; revision: number };

export type Pending = PendingWrite | { kind: "confirm-discard" };

export type ShareNotice =
  | { kind: "published"; created: boolean }
  | { kind: "stopped" }
  | { kind: "publish-changed" }
  | { kind: "link-changed" }
  | { kind: "failed"; action: "publish" | "stop"; error: string | null };

/** `expiry` is null until the link loads. It then holds the link's setting, else Never, and keeps the owner's pick after that. */
export type ShareFlow = {
  link: LinkState;
  candidate: CandidateState;
  expiry: ShareExpiry | null;
  pending: Pending | null;
  notice: ShareNotice | null;
};

export type ShareEvent =
  | { type: "leaf"; leaf: ShareLeaf }
  | ({ type: "link-loaded" } & ChatShareState)
  | { type: "link-failed" }
  | { type: "link-retry" }
  | { type: "preview-loaded"; leafId: string; preview: SharePreview }
  | { type: "preview-failed"; leafId: string; tooLarge: boolean }
  | { type: "preview-retry" }
  | { type: "choose-expiry"; expiry: ShareExpiry }
  | { type: "publish" }
  | ({ type: "published" } & PublishedShare)
  | { type: "publish-changed" }
  | { type: "link-changed" }
  | { type: "publish-failed"; error: string | null }
  | { type: "stop" }
  | { type: "keep" }
  | { type: "confirm-stop" }
  | { type: "stopped" }
  | { type: "stop-failed"; error: string | null }
  | { type: "close" };

export function startShare(leaf: ShareLeaf): ShareFlow {
  return { link: { status: "loading" }, candidate: candidateFor(leaf), expiry: null, pending: null, notice: null };
}

function candidateFor(leaf: ShareLeaf): CandidateState {
  return leaf.kind === "saved" ? { status: "loading", leafId: leaf.id } : { status: "waiting", reason: leaf.kind };
}

const candidateLeaf = (candidate: CandidateState) => (candidate.status === "waiting" ? null : candidate.leafId);

/** Every event a state does not expect returns that same state, so no request is sent twice. */
export function shareTransition(state: ShareFlow, event: ShareEvent): ShareFlow {
  const { link, candidate, pending } = state;
  switch (event.type) {
    case "leaf": {
      const next = candidateFor(event.leaf);
      const same = next.status === "waiting"
        ? candidate.status === "waiting" && candidate.reason === next.reason
        : candidateLeaf(candidate) === next.leafId;
      return same ? state : { ...state, candidate: next };
    }
    case "link-loaded":
      if (link.status !== "loading") return state;
      return { ...state, link: { status: "ready", share: event.share, revision: event.revision }, expiry: state.expiry ?? event.share?.expiry ?? "never" };
    case "link-failed":
      return link.status === "loading" ? { ...state, link: { status: "failed" } } : state;
    case "link-retry":
      return link.status === "failed" ? { ...state, link: { status: "loading" } } : state;
    case "preview-loaded":
      if (candidate.status !== "loading" || candidate.leafId !== event.leafId) return state;
      return { ...state, candidate: { status: "ready", leafId: event.leafId, preview: event.preview } };
    case "preview-failed":
      if (candidate.status !== "loading" || candidate.leafId !== event.leafId) return state;
      return { ...state, candidate: { status: "failed", leafId: event.leafId, tooLarge: event.tooLarge } };
    case "preview-retry":
      return candidate.status === "failed" ? { ...state, candidate: { status: "loading", leafId: candidate.leafId } } : state;
    case "choose-expiry":
      if (pending?.kind === "publish" || link.status !== "ready") return state;
      return { ...state, expiry: event.expiry, notice: null, pending: pending?.kind === "confirm-discard" ? null : pending };
    case "publish": {
      if (pending || link.status !== "ready" || candidate.status !== "ready" || state.expiry === null) return state;
      const input = { leafId: candidate.leafId, previewHash: candidate.preview.previewHash, expiry: state.expiry, revision: link.revision };
      return { ...state, pending: { kind: "publish", input, created: link.share === null }, notice: null };
    }
    case "published":
      if (pending?.kind !== "publish") return state;
      return {
        ...state,
        link: { status: "ready", share: event.share, revision: event.revision },
        expiry: event.share.expiry,
        pending: null,
        notice: { kind: "published", created: pending.created },
      };
    case "publish-changed": {
      if (pending?.kind !== "publish") return state;
      const reload = candidate.status === "ready" && candidate.preview.previewHash === pending.input.previewHash;
      return {
        ...state,
        pending: null,
        candidate: reload ? { status: "loading", leafId: candidate.leafId } : candidate,
        notice: { kind: "publish-changed" },
      };
    }
    case "link-changed":
      if (pending?.kind !== "publish" && pending?.kind !== "stop") return state;
      return { ...state, link: { status: "loading" }, expiry: null, pending: null, notice: { kind: "link-changed" } };
    case "publish-failed":
      return pending?.kind === "publish" ? { ...state, pending: null, notice: { kind: "failed", action: "publish", error: event.error } } : state;
    case "stop":
      if (pending || link.status !== "ready" || !link.share) return state;
      return {
        ...state,
        pending: { kind: "confirm-stop", revision: link.revision },
        notice: state.notice?.kind === "publish-changed" ? state.notice : null,
      };
    case "keep":
      return pending?.kind === "confirm-stop" || pending?.kind === "confirm-discard" ? { ...state, pending: null } : state;
    case "confirm-stop":
      return pending?.kind === "confirm-stop" ? { ...state, pending: { kind: "stop", revision: pending.revision } } : state;
    case "stopped":
      return pending?.kind === "stop" ? { ...state, link: { status: "loading" }, pending: null, notice: { kind: "stopped" } } : state;
    case "stop-failed":
      return pending?.kind === "stop" ? { ...state, pending: null, notice: { kind: "failed", action: "stop", error: event.error } } : state;
    case "close":
      return asksBeforeClose(state) ? { ...state, pending: { kind: "confirm-discard" } } : state;
  }
}

export function hasUnsavedExpiry(state: ShareFlow): boolean {
  return state.link.status === "ready" && state.link.share !== null && state.expiry !== null && state.expiry !== state.link.share.expiry;
}

export function asksBeforeClose(state: ShareFlow): boolean {
  return hasUnsavedExpiry(state) && (state.pending === null || state.pending.kind === "confirm-stop");
}

/**
 * What the link shows next to the preview on screen. `live` means the link works but no preview is loaded to compare with.
 * A link that shows an older copy reads `outdated`, so Copy never passes for a copy of the preview.
 */
export type LinkStatus = "checking" | "unknown" | "none" | "current" | "unsaved" | "outdated" | "expired" | "live";

export function linkStatus(state: ShareFlow, now: number): LinkStatus {
  const { link, candidate } = state;
  if (link.status === "loading") return "checking";
  if (link.status === "failed") return "unknown";
  if (!link.share) return "none";
  if (isExpired(link.share, now)) return "expired";
  if (candidate.status === "ready" && link.share.snapshotHash !== candidate.preview.previewHash) return "outdated";
  if (hasUnsavedExpiry(state)) return "unsaved";
  return candidate.status === "ready" ? "current" : "live";
}

/** The one write the panel offers. */
export type PublishAction = "create" | "update" | "renew" | null;

export function publishAction(status: LinkStatus): PublishAction {
  switch (status) {
    case "none":
      return "create";
    case "expired":
      return "renew";
    case "outdated":
    case "unsaved":
      return "update";
    default:
      return null;
  }
}

/** The notice on screen. A publish refused because the chat changed waits for the new preview, so the two show together. */
export function visibleNotice({ notice, candidate }: ShareFlow): ShareNotice | null {
  return notice?.kind === "publish-changed" && candidate.status !== "ready" ? null : notice;
}
