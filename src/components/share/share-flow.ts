import type { ShareExpiry, SharePreview, ShareSummary } from "@/lib/share/contract";

/** The preview on screen and the expiry picked for it. A publish sends this preview's hash, so it never sends another's. */
type Reviewed = { preview: SharePreview; expiry: ShareExpiry };

export type ShareNotice =
  | { kind: "changed" }
  | { kind: "published"; created: boolean }
  | { kind: "revoked" }
  | { kind: "failed"; action: "publish" | "revoke"; error: string | null };

/**
 * One open Share dialog for one saved leaf. `loading`, `publishing`, and `revoking` each own one request, which the
 * dialog sends on entering the step. Only `review` can publish, and only from the preview it shows.
 * `expiry` stays null in `loading` and `unavailable` until the owner picks one. A loaded preview then fills in its share's
 * expiry, else Never, and a refresh after a 409 keeps the owner's pick.
 */
export type ShareFlow =
  | { step: "loading"; expiry: ShareExpiry | null; notice: { kind: "changed" } | null }
  | { step: "unavailable"; expiry: ShareExpiry | null }
  | ({ step: "review"; notice: ShareNotice | null } & Reviewed)
  | ({ step: "publishing" } & Reviewed)
  | ({ step: "confirming" } & Reviewed)
  | ({ step: "revoking" } & Reviewed);

export type ShareEvent =
  | { type: "loaded"; preview: SharePreview }
  | { type: "load-failed" }
  | { type: "retry" }
  | { type: "choose-expiry"; expiry: ShareExpiry }
  | { type: "publish" }
  | { type: "published"; share: ShareSummary }
  | { type: "changed" }
  | { type: "publish-failed"; error: string | null }
  | { type: "revoke" }
  | { type: "keep" }
  | { type: "confirm-revoke" }
  | { type: "revoked" }
  | { type: "revoke-failed"; error: string | null };

export const startShare: ShareFlow = { step: "loading", expiry: null, notice: null };

/** Every event a step does not expect returns the same state, so a step's request is never sent twice. */
export function shareTransition(state: ShareFlow, event: ShareEvent): ShareFlow {
  switch (state.step) {
    case "loading":
      if (event.type === "loaded") {
        return { step: "review", preview: event.preview, expiry: state.expiry ?? event.preview.share?.expiry ?? "never", notice: state.notice };
      }
      return event.type === "load-failed" ? { step: "unavailable", expiry: state.expiry } : state;
    case "unavailable":
      return event.type === "retry" ? { step: "loading", expiry: state.expiry, notice: null } : state;
    case "review": {
      const { preview, expiry } = state;
      if (event.type === "choose-expiry") return { ...state, expiry: event.expiry };
      if (event.type === "publish") return { step: "publishing", preview, expiry };
      if (event.type === "revoke" && preview.share) return { step: "confirming", preview, expiry };
      return state;
    }
    case "publishing": {
      const { preview, expiry } = state;
      switch (event.type) {
        case "published":
          return { step: "review", preview: { ...preview, share: event.share }, expiry: event.share.expiry, notice: { kind: "published", created: preview.share === null } };
        case "changed":
          return { step: "loading", expiry, notice: { kind: "changed" } };
        case "publish-failed":
          return { step: "review", preview, expiry, notice: { kind: "failed", action: "publish", error: event.error } };
        default:
          return state;
      }
    }
    case "confirming": {
      const { preview, expiry } = state;
      if (event.type === "keep") return { step: "review", preview, expiry, notice: null };
      return event.type === "confirm-revoke" ? { step: "revoking", preview, expiry } : state;
    }
    case "revoking": {
      const { preview, expiry } = state;
      if (event.type === "revoked") return { step: "review", preview: { ...preview, share: null }, expiry, notice: { kind: "revoked" } };
      if (event.type === "revoke-failed") return { step: "review", preview, expiry, notice: { kind: "failed", action: "revoke", error: event.error } };
      return state;
    }
  }
}
