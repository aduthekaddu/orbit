import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatShare, SharePreview } from "@/lib/share/contract";
import { asksBeforeClose, linkStatus, publishAction, shareTransition, startShare, type ShareEvent, type ShareFlow } from "./share-flow";

const published = Date.UTC(2026, 0, 2, 3, 4, 5);
const day = 86_400_000;

function share(hash: string, overrides: Partial<ChatShare> = {}): ChatShare {
  return {
    chatId: "c1", title: "Packing list", url: "https://orbit.test/s/" + "B".repeat(42) + "A",
    updatedAt: new Date(published).toISOString(), expiresAt: new Date(published + 7 * day).toISOString(), expiry: "7d",
    snapshotHash: hash.repeat(64), ...overrides,
  };
}

function preview(hash: string): SharePreview {
  return {
    snapshot: { version: 1, title: "Packing list", messages: [], artifacts: [] },
    leftOut: { files: 0, reasoning: 0, toolDetails: 0 },
    previewHash: hash.repeat(64),
  };
}

const leaf = { kind: "saved", id: "leaf-1" } as const;
const run = (events: ShareEvent[], from: ShareFlow = startShare(leaf)) => events.reduce(shareTransition, from);
const loaded = (hash: string, link: ChatShare | null, leafId = "leaf-1"): ShareEvent[] => [
  { type: "link-loaded", share: link, revision: 1 },
  { type: "preview-loaded", leafId, preview: preview(hash) },
];

test("a new link starts at Never, an existing one keeps its expiry, and the two loads land in either order", () => {
  const fresh = run(loaded("a", null));
  assert.equal(fresh.expiry, "never");
  assert.equal(linkStatus(fresh, published), "none");
  assert.equal(publishAction("none"), "create");

  const previewFirst = run([{ type: "preview-loaded", leafId: "leaf-1", preview: preview("a") }, { type: "link-loaded", share: share("a"), revision: 1 }]);
  assert.deepEqual(previewFirst, run(loaded("a", share("a"))));
  assert.equal(previewFirst.expiry, "7d");
});

test("a link that shows an older copy reads outdated and offers Update, so Copy never passes for the preview", () => {
  const state = run(loaded("b", share("a")));
  assert.equal(linkStatus(state, published), "outdated");
  assert.equal(publishAction("outdated"), "update");
});

test("a link that shows the preview reads unsaved and offers Update only while the picked expiry differs", () => {
  const state = run(loaded("a", share("a")));
  assert.equal(linkStatus(state, published), "current");
  assert.equal(publishAction("current"), null);
  const chosen = shareTransition(state, { type: "choose-expiry", expiry: "30d" });
  assert.equal(linkStatus(chosen, published), "unsaved");
  assert.equal(publishAction("unsaved"), "update");
  assert.equal(chosen.candidate, state.candidate, "picking an expiry does not load the preview again");
  assert.equal(linkStatus(shareTransition(chosen, { type: "choose-expiry", expiry: "7d" }), published), "current", "picking the saved expiry again leaves nothing to save");
});

test("a picked expiry drops the last result line, so nothing says the link is updated while a change waits", () => {
  const sent = run([...loaded("a", share("a")), { type: "choose-expiry", expiry: "1d" }, { type: "publish" }]);
  const updated = shareTransition(sent, { type: "published", share: share("a", { expiry: "1d" }), revision: 2 });
  assert.equal(updated.notice?.kind, "published");
  assert.equal(shareTransition(updated, { type: "choose-expiry", expiry: "7d" }).notice, null);
});

test("a picked expiry reads unsaved on a live link without a preview, and outdated or expired links keep their status", () => {
  const waiting = run([{ type: "leaf", leaf: { kind: "running" } }, { type: "link-loaded", share: share("a"), revision: 1 }, { type: "choose-expiry", expiry: "1d" }]);
  assert.equal(linkStatus(waiting, published), "unsaved");
  assert.equal(shareTransition(waiting, { type: "publish" }), waiting, "Update link waits for a preview");
  const outdated = shareTransition(run(loaded("b", share("a"))), { type: "choose-expiry", expiry: "1d" });
  assert.equal(linkStatus(outdated, published), "outdated");
  const expired = shareTransition(run(loaded("a", share("a"))), { type: "choose-expiry", expiry: "1d" });
  assert.equal(linkStatus(expired, published + 7 * day), "expired");
  for (const state of [waiting, outdated, expired]) assert.equal(asksBeforeClose(state), true);
});

test("closing with an unsaved expiry asks once, and a second close goes through", () => {
  const chosen = shareTransition(run(loaded("a", share("a"))), { type: "choose-expiry", expiry: "1d" });
  assert.equal(asksBeforeClose(chosen), true);
  const asked = shareTransition(chosen, { type: "close" });
  assert.deepEqual(asked.pending, { kind: "confirm-discard" });
  assert.equal(asksBeforeClose(asked), false, "a second close closes, so the question never traps the owner");
  assert.equal(shareTransition(asked, { type: "close" }), asked);
  assert.equal(shareTransition(asked, { type: "publish" }), asked, "Update link waits for an answer");
  assert.equal(shareTransition(asked, { type: "stop" }), asked);
  const kept = shareTransition(asked, { type: "keep" });
  assert.equal(kept.pending, null);
  assert.equal(kept.expiry, "1d", "Keep editing keeps the pick");
  assert.equal(shareTransition(kept, { type: "publish" }).pending?.kind, "publish");
  const repicked = shareTransition(asked, { type: "choose-expiry", expiry: "7d" });
  assert.equal(repicked.pending, null);
  assert.equal(asksBeforeClose(repicked), false);

  const stopping = shareTransition(chosen, { type: "stop" });
  assert.deepEqual(shareTransition(stopping, { type: "close" }).pending, { kind: "confirm-discard" }, "closing from Stop sharing still asks about the pick");
});

test("closing goes through when nothing is unsaved or a write is sending", () => {
  const current = run(loaded("a", share("a")));
  const unshared = shareTransition(run(loaded("a", null)), { type: "choose-expiry", expiry: "1d" });
  const publishing = shareTransition(shareTransition(current, { type: "choose-expiry", expiry: "1d" }), { type: "publish" });
  const stopping = shareTransition(shareTransition(shareTransition(current, { type: "choose-expiry", expiry: "1d" }), { type: "stop" }), { type: "confirm-stop" });
  for (const state of [current, unshared, publishing, stopping, startShare(leaf)]) {
    assert.equal(asksBeforeClose(state), false);
    assert.equal(shareTransition(state, { type: "close" }), state);
  }
});

test("a link reads expired from the instant the server stops serving it, and offers Renew", () => {
  const state = run(loaded("a", share("a")));
  const ends = published + 7 * day;
  assert.equal(linkStatus(state, ends - 1), "current");
  assert.equal(linkStatus(state, ends), "expired");
  assert.equal(publishAction("expired"), "renew");
});

test("a preview that fails or waits keeps the link's Stop sharing", () => {
  for (const events of [
    [{ type: "link-loaded", share: share("a"), revision: 1 }, { type: "preview-failed", leafId: "leaf-1", tooLarge: true }],
    [{ type: "leaf", leaf: { kind: "running" } }, { type: "link-loaded", share: share("a"), revision: 1 }],
  ] satisfies ShareEvent[][]) {
    const state = run(events);
    assert.equal(linkStatus(state, published), "live");
    assert.equal(publishAction("live"), null);
    assert.deepEqual(shareTransition(state, { type: "stop" }).pending, { kind: "confirm-stop", revision: 1 });
    assert.equal(shareTransition(state, { type: "publish" }), state, "nothing publishes without a preview");
  }
});

test("a publish sends the preview it was pressed for, even when the branch changes before the answer", () => {
  const ready = shareTransition(run(loaded("a", null)), { type: "choose-expiry", expiry: "1d" });
  const publishing = shareTransition(ready, { type: "publish" });
  assert.deepEqual(publishing.pending, { kind: "publish", input: { leafId: "leaf-1", previewHash: "a".repeat(64), expiry: "1d", revision: 1 }, created: true });
  assert.equal(shareTransition(publishing, { type: "publish" }), publishing, "a second press sends nothing");
  assert.equal(shareTransition(publishing, { type: "choose-expiry", expiry: "30d" }), publishing);

  const moved = shareTransition(publishing, { type: "leaf", leaf: { kind: "saved", id: "leaf-2" } });
  assert.deepEqual(moved.pending, publishing.pending);
  const done = shareTransition(moved, { type: "published", share: share("a", { expiry: "1d" }), revision: 2 });
  assert.deepEqual(done.notice, { kind: "published", created: true });
  assert.equal(linkStatus(shareTransition(done, { type: "preview-loaded", leafId: "leaf-2", preview: preview("b") }), published), "outdated");
});

test("a changed chat reloads the preview and waits for another press", () => {
  const publishing = shareTransition(run(loaded("a", share("a"))), { type: "choose-expiry", expiry: "never" });
  const sent = shareTransition(publishing, { type: "publish" });
  const changed = shareTransition(sent, { type: "publish-changed" });
  assert.deepEqual(changed.candidate, { status: "loading", leafId: "leaf-1" });
  assert.equal(changed.pending, null);
  assert.equal(shareTransition(changed, { type: "publish" }), changed, "the new preview must load first");
  const fresh = shareTransition(changed, { type: "preview-loaded", leafId: "leaf-1", preview: preview("c") });
  assert.deepEqual(shareTransition(fresh, { type: "publish" }).pending, {
    kind: "publish", input: { leafId: "leaf-1", previewHash: "c".repeat(64), expiry: "never", revision: 1 }, created: false,
  });
});

test("stopping asks once, removes the link, and a failure keeps it", () => {
  const live = run(loaded("a", share("a")));
  const asked = shareTransition(live, { type: "stop" });
  assert.equal(shareTransition(asked, { type: "keep" }).pending, null);
  const stopping = shareTransition(asked, { type: "confirm-stop" });
  const failed = shareTransition(stopping, { type: "stop-failed", error: null });
  assert.deepEqual(failed.link, live.link);
  assert.deepEqual(failed.notice, { kind: "failed", action: "stop", error: null });
  const stopped = run([{ type: "stopped" }, { type: "link-loaded", share: null, revision: 2 }], stopping);
  assert.deepEqual(stopped.link, { status: "ready", share: null, revision: 2 });
  assert.equal(linkStatus(stopped, published), "none");
  assert.equal(stopped.expiry, "7d", "a new link starts from the last expiry the owner saw");
});

test("a stale write reloads the link and requires a new confirmation with the latest revision", () => {
  const ready = run(loaded("b", share("a")));
  for (const sent of [
    run([{ type: "publish" }], ready),
    run([{ type: "stop" }, { type: "confirm-stop" }], ready),
  ]) {
    const changed = shareTransition(sent, { type: "link-changed" });
    assert.equal(changed.pending, null);
    assert.equal(linkStatus(changed, published), "checking");
    assert.equal(shareTransition(changed, { type: "publish" }), changed);
    assert.equal(shareTransition(changed, { type: "stop" }), changed);

    const refreshed = shareTransition(changed, { type: "link-loaded", share: share("a", { expiry: "30d" }), revision: 2 });
    assert.equal(refreshed.pending, null);
    assert.equal(refreshed.expiry, "30d");
    const publish = shareTransition(refreshed, { type: "publish" }).pending;
    assert.equal(publish?.kind === "publish" && publish.input.revision, 2);
    const stop = run([{ type: "stop" }, { type: "confirm-stop" }], refreshed).pending;
    assert.deepEqual(stop, { kind: "stop", revision: 2 });
  }
});

test("events a state does not expect change nothing", () => {
  const state = run(loaded("a", share("a")));
  for (const event of [
    { type: "link-loaded", share: null, revision: 2 },
    { type: "preview-loaded", leafId: "leaf-1", preview: preview("z") },
    { type: "preview-loaded", leafId: "other", preview: preview("z") },
    { type: "published", share: share("z"), revision: 2 },
    { type: "stopped" },
    { type: "keep" },
    { type: "leaf", leaf },
  ] satisfies ShareEvent[]) assert.equal(shareTransition(state, event), state, event.type);
});
