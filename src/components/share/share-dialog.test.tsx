import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatShare, SharePreview } from "@/lib/share/contract";
import { shareTransition, startShare, type ShareEvent, type ShareFlow } from "./share-flow";
import { ShareFlowView } from "./share-dialog";

const published = Date.UTC(2026, 0, 2, 3, 4, 5);
const day = 86_400_000;

function link(hash = "a", overrides: Partial<ChatShare> = {}): ChatShare {
  return {
    chatId: "c1", title: "Packing list", url: "https://orbit.test/s/" + "B".repeat(42) + "A",
    updatedAt: new Date(published).toISOString(), expiresAt: null, expiry: "never", snapshotHash: hash.repeat(64), ...overrides,
  };
}

function preview(hash = "a", leftOut = { files: 1, reasoning: 0, toolDetails: 2 }): SharePreview {
  return {
    snapshot: {
      version: 1,
      title: "Packing list",
      messages: [
        { id: "m0", role: "user", parts: [{ type: "text", text: "Check this list." }, { type: "file" }] },
        { id: "m1", role: "assistant", parts: [{ type: "text", text: "## Bring a coat.\n\n```js\nlet coat = true\n```" }] },
      ],
      artifacts: [],
    },
    leftOut,
    previewHash: hash.repeat(64),
  };
}

const leaf = { kind: "saved", id: "leaf-1" } as const;
const run = (events: ShareEvent[]) => events.reduce(shareTransition, startShare(leaf));
const ready = (share: ChatShare | null, candidate = preview(), more: ShareEvent[] = []) =>
  run([{ type: "link-loaded", share, revision: 1 }, { type: "preview-loaded", leafId: "leaf-1", preview: candidate }, ...more]);
const paint = (state: ShareFlow, now = published) => renderToStaticMarkup(<ShareFlowView state={state} dispatch={() => {}} now={now} onClose={() => {}} />);

type Painted = { name: string; ariaDisabled: boolean; disabled: boolean; primary: boolean };
/** Every button's accessible name: its aria-label, its label element, else its text. */
function buttons(markup: string): Painted[] {
  const labels = new Map([...markup.matchAll(/<label\b[^>]*for="([^"]*)"[^>]*>(.*?)<\/label>/g)].map(([, id, text]) => [id, text]));
  return [...markup.matchAll(/<button\b([^>]*)>(.*?)<\/button>/gs)].map(([, attributes, inner]) => ({
    name: /aria-label="([^"]*)"/.exec(attributes)?.[1] ?? labels.get(/\bid="([^"]*)"/.exec(attributes)?.[1] ?? "") ?? inner.replace(/<[^>]*>/g, "").trim(),
    ariaDisabled: /\baria-disabled="true"/.test(attributes),
    disabled: /\bdisabled=""/.test(attributes),
    // The one next step is the filled button; every other action is quiet, with no fill at rest.
    primary: (/\bclass="([^"]*)"/.exec(attributes)?.[1] ?? "").split(/\s+/).includes("bg-fill-hover"),
  }));
}
const named = (markup: string, name: string) => buttons(markup).filter((button) => button.name === name);
const status = (markup: string) => /data-link-status="([a-z]+)"/.exec(markup)?.[1];

test("a new link says what becomes public and how to undo it, with Create link as the one next step", () => {
  const markup = paint(ready(null));
  assert.equal(status(markup), "none");
  assert.match(markup, />Not shared</);
  assert.match(markup, /Anyone with the link can read it without signing in\./);
  assert.match(markup, /Left out<\/dt><dd[^>]*>1 file, 2 tool details</);
  assert.match(markup, /You can stop sharing at any time, here or in Settings\./);
  assert.match(markup, /<h3\b[^>]*>Packing list<\/h3>/);
  assert.match(markup, /File not shared/);
  assert.deepEqual(named(markup, "Create link"), [{ name: "Create link", ariaDisabled: false, disabled: false, primary: true }]);
  assert.equal(buttons(markup).filter(({ name }) => /copy|update|renew|stop/i.test(name)).length, 0, "no link exists to copy or stop");
  assert.ok(markup.indexOf("Create link") < markup.indexOf('aria-label="Preview"'), "the panel comes before the preview, so Tab reaches Create link first");
});

test("nothing left out means no Left out row", () => {
  assert.doesNotMatch(paint(ready(null, preview("a", { files: 0, reasoning: 0, toolDetails: 0 }))), /Left out/);
});

test("a link that shows the preview makes Copy link the next step and offers Stop sharing", () => {
  const markup = paint(ready(link("a")));
  assert.equal(status(markup), "current");
  assert.match(markup, new RegExp(`>${link().url.replace(/[./]/g, "\\$&")}<`));
  assert.deepEqual(named(markup, "Copy link").map(({ primary }) => primary), [true]);
  assert.equal(named(markup, "Stop sharing").length, 1);
  assert.equal(buttons(markup).filter(({ name }) => /create|update|renew/i.test(name)).length, 0, "nothing new to publish");
});

test("a link that shows another branch says so, and Update link takes over from Copy", () => {
  const markup = paint(ready(link("a"), preview("b")));
  assert.equal(status(markup), "outdated");
  assert.match(markup, />Shared, older version</);
  assert.match(markup, /The link still shows the version from Jan 2, 2026\. Update it to publish the preview\./);
  assert.deepEqual(named(markup, "Update link").map(({ primary }) => primary), [true]);
  assert.deepEqual(named(markup, "Copy link").map(({ primary }) => primary), [false]);
});

test("a picked expiry says it is not saved and when the link still ends, and drops the Link updated line", () => {
  const oneDay = link("a", { expiry: "1d", expiresAt: new Date(published + day).toISOString() });
  const updated = ready(link("a"), preview(), [{ type: "choose-expiry", expiry: "1d" }, { type: "publish" }, { type: "published", share: oneDay, revision: 1 }]);
  assert.match(paint(updated), /Link updated\. It now shows the preview\./);
  const markup = paint(shareTransition(updated, { type: "choose-expiry", expiry: "7d" }));
  assert.equal(status(markup), "unsaved");
  assert.match(markup, />Shared, expiry not saved</);
  assert.match(markup, /The link still ends on Jan 3, 2026\. Update it to save the new expiry\./);
  assert.doesNotMatch(markup, /Link updated/);
  assert.doesNotMatch(markup, />Ends /, "the end date belongs to the saved expiry, not the pick");
  assert.deepEqual(named(markup, "Update link").map(({ primary }) => primary), [true]);
  assert.deepEqual(named(markup, "Copy link").map(({ primary }) => primary), [false]);

  assert.match(paint(ready(link("a"), preview(), [{ type: "choose-expiry", expiry: "1d" }])), /The link still never expires\. Update it to save the new expiry\./);
  assert.match(paint(ready(link("a"), preview("b"), [{ type: "choose-expiry", expiry: "1d" }])),
    /The link still shows the version from Jan 2, 2026 and never expires\. Update it to publish the preview and the new expiry\./);
  assert.match(paint(ready(oneDay, preview("b"), [{ type: "choose-expiry", expiry: "never" }])),
    /The link still shows the version from Jan 2, 2026 and ends on Jan 3, 2026\. Update it to publish the preview and the new expiry\./);
});

test("closing with an unsaved expiry asks inside the panel, and Update link waits for the answer", () => {
  const markup = paint(ready(link("a"), preview(), [{ type: "choose-expiry", expiry: "1d" }, { type: "close" }]));
  assert.match(markup, /role="group" aria-label="Unsaved expiry"/);
  assert.match(markup, /The new expiry is not saved\./);
  assert.deepEqual(buttons(markup).filter(({ name }) => name === "Keep editing" || name === "Discard").map(({ name }) => name), ["Keep editing", "Discard"]);
  assert.equal(named(markup, "Update link")[0]?.ariaDisabled, true);
  assert.equal(named(markup, "Stop sharing").length, 0);
});

test("an expired link offers Renew link and gives the day it stopped", () => {
  const share = link("a", { expiry: "1d", expiresAt: new Date(published + day).toISOString() });
  const live = paint(ready(share), published + day - 1);
  assert.equal(status(live), "current");
  assert.match(live, />Ends Jan 3, 2026</);
  const markup = paint(ready(share), published + day);
  assert.equal(status(markup), "expired");
  assert.match(markup, /The link stopped working on Jan 3, 2026\./);
  assert.equal(named(markup, "Renew link").length, 1);
  assert.equal(named(markup, "Stop sharing").length, 1);
});

test("a preview that fails keeps Copy link and Stop sharing for the live link", () => {
  const state = run([{ type: "link-loaded", share: link("a"), revision: 1 }, { type: "preview-failed", leafId: "leaf-1", tooLarge: true }]);
  const markup = paint(state);
  assert.equal(status(markup), "live");
  assert.match(markup, /role="alert"[^>]*>This branch is too large to share\. The limit is 5 MB\.</);
  for (const name of ["Copy link", "Stop sharing", "Retry"]) assert.equal(named(markup, name).length, 1, name);
});

test("a publish in flight stays focusable, reads busy, and sends once", () => {
  const markup = paint(ready(null, preview(), [{ type: "publish" }]));
  assert.deepEqual(named(markup, "Creating link"), [{ name: "Creating link", ariaDisabled: true, disabled: false, primary: true }]);
  assert.match(markup, /aria-busy="true"/);
});

test("a link that cannot be checked says so and offers nothing to publish", () => {
  const markup = paint(run([{ type: "link-failed" }, { type: "preview-loaded", leafId: "leaf-1", preview: preview() }]));
  assert.match(markup, />Could not check the link</);
  assert.equal(named(markup, "Retry").length, 1);
  assert.equal(buttons(markup).filter(({ name }) => /create|update|renew|stop/i.test(name)).length, 0);
});

test("a changed chat says so once the new preview loads", () => {
  const changed = ready(null, preview(), [{ type: "publish" }, { type: "publish-changed" }]);
  assert.match(paint(changed), /Loading preview/);
  const refreshed = shareTransition(changed, { type: "preview-loaded", leafId: "leaf-1", preview: preview("c") });
  const markup = paint(refreshed);
  assert.match(markup, />The chat changed\. Check the new preview, then try again\.</);
  assert.equal(named(markup, "Create link")[0]?.ariaDisabled, false);
});

test("stopping after a rejected update confirms that sharing stopped", () => {
  const markup = paint(ready(link("a"), preview("b"), [
    { type: "publish" },
    { type: "publish-changed" },
    { type: "preview-loaded", leafId: "leaf-1", preview: preview("c") },
    { type: "stop" },
    { type: "confirm-stop" },
    { type: "stopped" },
    { type: "link-loaded", share: null, revision: 2 },
  ]));
  assert.deepEqual(markup.match(/(?:Sharing stopped|The chat changed)\.[^<]*/g), ["Sharing stopped. The old link no longer works."]);
});

test("an update refused after switching branches reports the refusal on the new preview", () => {
  const markup = paint(ready(link("a"), preview("b"), [
    { type: "publish" },
    { type: "leaf", leaf: { kind: "saved", id: "leaf-2" } },
    { type: "publish-changed" },
    { type: "preview-loaded", leafId: "leaf-2", preview: preview("c") },
  ]));
  assert.deepEqual(markup.match(/The chat changed\.[^<]*/g), ["The chat changed. Check the new preview, then try again."]);
  assert.equal(named(markup, "Update link")[0]?.ariaDisabled, false);
});

test("the refused update remains visible after retrying a failed preview refresh", () => {
  const failed = ready(link("a"), preview("b"), [
    { type: "publish" },
    { type: "publish-changed" },
    { type: "preview-failed", leafId: "leaf-1", tooLarge: false },
  ]);
  assert.equal(named(paint(failed), "Update link").length, 0);
  const refreshed = [
    { type: "preview-retry" },
    { type: "preview-loaded", leafId: "leaf-1", preview: preview("c") },
  ] satisfies ShareEvent[];
  const markup = paint(refreshed.reduce(shareTransition, failed));
  assert.deepEqual(markup.match(/The chat changed\.[^<]*/g), ["The chat changed. Check the new preview, then try again."]);
  assert.equal(named(markup, "Update link")[0]?.ariaDisabled, false);
});

test("a stale Renew never says an expired link shows the new preview, even when the stored copy matches it", () => {
  const share = link("a", { expiry: "1d", expiresAt: new Date(published - day).toISOString() });
  const changed = ready(share, preview("b"), [{ type: "publish" }, { type: "publish-changed" }]);
  const markup = paint(shareTransition(changed, { type: "preview-loaded", leafId: "leaf-1", preview: preview("a") }));
  assert.equal(status(markup), "expired");
  assert.match(markup, />The chat changed\. Check the new preview, then try again\.</);
  assert.doesNotMatch(markup, /already shows the new preview/);
  assert.equal(named(markup, "Renew link")[0]?.ariaDisabled, false);
});

test("a stale Update whose reload matches the live link says the link already shows it", () => {
  const changed = ready(link("a"), preview("b"), [{ type: "publish" }, { type: "publish-changed" }]);
  const markup = paint(shareTransition(changed, { type: "preview-loaded", leafId: "leaf-1", preview: preview("a") }));
  assert.equal(status(markup), "current");
  assert.match(markup, />The chat changed\. The link already shows the new preview\.</);
});

test("a success line stops describing the link once the link expires", () => {
  const share = link("a", { expiry: "1d", expiresAt: new Date(published + day).toISOString() });
  const updated = shareTransition(ready(link("b"), preview("a"), [{ type: "publish" }]), { type: "published", share, revision: 1 });
  assert.match(paint(updated, published), /role="status"[^>]*>Link updated\. It now shows the preview\.</);
  const created = shareTransition(ready(null, preview("a"), [{ type: "publish" }]), { type: "published", share, revision: 1 });
  assert.match(paint(created, published), /role="status"[^>]*>Link created\. Copy it to share\.</);
  for (const [name, state] of [["updated", updated], ["created", created]] as const) {
    const markup = paint(state, published + day);
    assert.equal(status(markup), "expired", name);
    assert.match(markup, /The link stopped working on Jan 3, 2026\./, name);
    assert.doesNotMatch(markup, /Link updated|Link created|now shows the preview|Copy it to share/, name);
  }
});

test("publishing reports the result, and a failure keeps the press available", () => {
  const created = shareTransition(ready(null, preview(), [{ type: "publish" }]), { type: "published", share: link("a"), revision: 2 });
  assert.match(paint(created), /role="status"[^>]*>Link created\. Copy it to share\.</);
  const failed = shareTransition(ready(null, preview(), [{ type: "publish" }]), { type: "publish-failed", error: "Share snapshot is too large." });
  const markup = paint(failed);
  assert.match(markup, /role="alert"[^>]*>Share snapshot is too large\.</);
  assert.equal(named(markup, "Create link")[0]?.ariaDisabled, false);
});

test("an update that lands after the branch changed does not claim the link shows the new preview", () => {
  const sent = ready(link("z"), preview("a"), [{ type: "publish" }]);
  const moved = [
    { type: "leaf", leaf: { kind: "saved", id: "leaf-2" } },
    { type: "preview-loaded", leafId: "leaf-2", preview: preview("b") },
    { type: "published", share: link("a"), revision: 2 },
  ].reduce<ShareFlow>((state, event) => shareTransition(state, event as ShareEvent), sent);
  const markup = paint(moved);
  assert.equal(status(markup), "outdated");
  assert.match(markup, /role="status"[^>]*>Link updated\.</);
  assert.doesNotMatch(markup, /It now shows the preview/);
  const stayed = shareTransition(sent, { type: "published", share: link("a"), revision: 2 });
  assert.match(paint(stayed), /role="status"[^>]*>Link updated\. It now shows the preview\.</);
});

test("Stop sharing asks before it removes the link, then says the old link is dead", () => {
  const asked = ready(link("a"), preview(), [{ type: "stop" }]);
  const markup = paint(asked);
  assert.match(markup, /The link stops working for everyone\. Sharing again makes a new link\./);
  assert.deepEqual(buttons(markup).filter(({ name }) => name === "Cancel" || name === "Stop sharing").map(({ name }) => name), ["Cancel", "Stop sharing"]);
  const events: ShareEvent[] = [{ type: "confirm-stop" }, { type: "stopped" }, { type: "link-loaded", share: null, revision: 2 }];
  const stopped = events.reduce(shareTransition, asked);
  const after = paint(stopped);
  assert.equal(status(after), "none");
  assert.match(after, /role="status"[^>]*>Sharing stopped\. The old link no longer works\.</);
});

test("a reply in progress keeps the link manageable while the preview waits", () => {
  const markup = paint(run([{ type: "leaf", leaf: { kind: "running" } }, { type: "link-loaded", share: link("a"), revision: 1 }]));
  assert.match(markup, /Reply in progress/);
  assert.equal(named(markup, "Stop sharing").length, 1);
});
