import assert from "node:assert/strict";
import { test } from "node:test";
import type { SharePreview, ShareSummary } from "@/lib/share/contract";
import { shareTransition, startShare, type ShareEvent, type ShareFlow } from "./share-flow";

const summary: ShareSummary = {
  chatId: "c1", title: "Packing list", url: "https://orbit.test/s/" + "B".repeat(42) + "A",
  updatedAt: "2026-01-02T03:04:05.000Z", expiresAt: "2026-01-09T03:04:05.000Z", expiry: "7d",
};

function preview(hash: string, share: ShareSummary | null = null): SharePreview {
  return {
    snapshot: { version: 1, title: "Packing list", messages: [], artifacts: [] },
    leftOut: { files: 0, reasoning: 0, toolDetails: 0 },
    previewHash: hash.repeat(64),
    share,
  };
}

const run = (events: ShareEvent[], from: ShareFlow = startShare) => events.reduce(shareTransition, from);

test("a new link starts at Never and an existing one keeps its expiry", () => {
  assert.deepEqual(run([{ type: "loaded", preview: preview("a") }]), { step: "review", preview: preview("a"), expiry: "never", notice: null });
  const existing = run([{ type: "loaded", preview: preview("a", summary) }]);
  assert.equal(existing.step === "review" && existing.expiry, "7d");
});

test("changing the expiry keeps the reviewed preview without loading again", () => {
  const loaded = run([{ type: "loaded", preview: preview("a") }]);
  const chosen = shareTransition(loaded, { type: "choose-expiry", expiry: "30d" });
  assert.deepEqual(chosen, { step: "review", preview: preview("a"), expiry: "30d", notice: null });
});

test("publishing holds the reviewed preview and its expiry until the server answers", () => {
  const publishing = run([{ type: "loaded", preview: preview("a") }, { type: "choose-expiry", expiry: "1d" }, { type: "publish" }]);
  assert.deepEqual(publishing, { step: "publishing", preview: preview("a"), expiry: "1d" });
  assert.equal(shareTransition(publishing, { type: "choose-expiry", expiry: "30d" }), publishing, "the expiry cannot change mid-publish");
  assert.equal(shareTransition(publishing, { type: "publish" }), publishing, "a second press sends nothing");
});

test("a changed preview loads again, keeps the chosen expiry, and needs another press", () => {
  const changed = run([{ type: "loaded", preview: preview("a") }, { type: "choose-expiry", expiry: "7d" }, { type: "publish" }, { type: "changed" }]);
  assert.deepEqual(changed, { step: "loading", expiry: "7d", notice: { kind: "changed" } });
  const refreshed = shareTransition(changed, { type: "loaded", preview: preview("b") });
  assert.deepEqual(refreshed, { step: "review", preview: preview("b"), expiry: "7d", notice: { kind: "changed" } });
});

test("a failed refresh offers no preview to publish until a retry loads one", () => {
  const failed = run([{ type: "loaded", preview: preview("a") }, { type: "publish" }, { type: "changed" }, { type: "load-failed" }]);
  assert.equal(failed.step, "unavailable");
  assert.equal(shareTransition(failed, { type: "publish" }), failed);
  assert.deepEqual(shareTransition(failed, { type: "retry" }), { step: "loading", expiry: "never", notice: null });
});

test("a published link shows its summary and expiry", () => {
  const published = run([{ type: "loaded", preview: preview("a") }, { type: "publish" }, { type: "published", share: summary }]);
  assert.deepEqual(published, { step: "review", preview: preview("a", summary), expiry: "7d", notice: { kind: "published", created: true } });
  const updated = run([{ type: "publish" }, { type: "published", share: summary }], published);
  assert.equal(updated.step === "review" && updated.notice?.kind === "published" && updated.notice.created, false);
});

test("a failed publish keeps the preview so the owner can press again", () => {
  const failed = run([{ type: "loaded", preview: preview("a") }, { type: "publish" }, { type: "publish-failed", error: "Share snapshot is too large." }]);
  assert.deepEqual(failed, { step: "review", preview: preview("a"), expiry: "never", notice: { kind: "failed", action: "publish", error: "Share snapshot is too large." } });
});

test("revoking asks first, and only a confirmed revoke removes the link", () => {
  const loaded = run([{ type: "loaded", preview: preview("a", summary) }]);
  const confirming = shareTransition(loaded, { type: "revoke" });
  assert.equal(confirming.step, "confirming");
  assert.deepEqual(shareTransition(confirming, { type: "keep" }), loaded);
  const revoking = shareTransition(confirming, { type: "confirm-revoke" });
  assert.equal(revoking.step, "revoking");
  assert.deepEqual(shareTransition(revoking, { type: "revoked" }), { step: "review", preview: preview("a"), expiry: "7d", notice: { kind: "revoked" } });
  assert.deepEqual(shareTransition(revoking, { type: "revoke-failed", error: null }), { ...loaded, notice: { kind: "failed", action: "revoke", error: null } });
});

test("with no link there is nothing to revoke", () => {
  const loaded = run([{ type: "loaded", preview: preview("a") }]);
  assert.equal(shareTransition(loaded, { type: "revoke" }), loaded);
});

test("answers that arrive in the wrong step change nothing", () => {
  const loaded = run([{ type: "loaded", preview: preview("a") }]);
  for (const event of [{ type: "published", share: summary }, { type: "changed" }, { type: "revoked" }, { type: "loaded", preview: preview("b") }] satisfies ShareEvent[]) {
    assert.equal(shareTransition(loaded, event), loaded);
  }
});
