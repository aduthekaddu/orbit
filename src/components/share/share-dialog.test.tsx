import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { SharePreview, ShareSummary } from "@/lib/share/contract";
import type { ShareFlow } from "./share-flow";
import { ShareFlowView } from "./share-dialog";

const summary: ShareSummary = {
  chatId: "c1", title: "Packing list", url: "https://orbit.test/s/" + "B".repeat(42) + "A",
  updatedAt: "2026-01-02T03:04:05.000Z", expiresAt: null, expiry: "never",
};

function preview(share: ShareSummary | null = null, leftOut = { files: 1, reasoning: 0, toolDetails: 2 }): SharePreview {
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
    previewHash: "a".repeat(64),
    share,
  };
}

const paint = (state: ShareFlow) => renderToStaticMarkup(<ShareFlowView state={state} dispatch={() => {}} />);

/** Every button's accessible name: its aria-label, its label element, else its text. */
function buttons(markup: string) {
  const labels = new Map([...markup.matchAll(/<label\b[^>]*for="([^"]*)"[^>]*>(.*?)<\/label>/g)].map(([, id, text]) => [id, text]));
  return [...markup.matchAll(/<button\b([^>]*)>(.*?)<\/button>/gs)].map(([, attributes, inner]) => ({
    name: /aria-label="([^"]*)"/.exec(attributes)?.[1] ?? labels.get(/\bid="([^"]*)"/.exec(attributes)?.[1] ?? "") ?? inner.replace(/<[^>]*>/g, "").trim(),
    disabled: /\bdisabled=""/.test(attributes),
  }));
}

const named = (markup: string, name: string) => buttons(markup).filter((button) => button.name === name);

test("loading shows a status and offers nothing to publish", () => {
  const markup = paint({ step: "loading", expiry: null, notice: null });
  assert.match(markup, /role="status"[^>]*>.*Loading preview/s);
  assert.deepEqual(buttons(markup), []);
});

test("a new link previews the thread, says who can see it, and counts only what is left out", () => {
  const markup = paint({ step: "review", preview: preview(), expiry: "never", notice: null });
  assert.match(markup, /Anyone with the link can see exactly this thread\./);
  assert.match(markup, />Not shared: 1 file, 2 tool details</);
  assert.doesNotMatch(markup, /reasoning/);
  assert.match(markup, /<h2\b[^>]*>Bring a coat\.<\/h2>/);
  assert.match(markup, /File not shared/);
  assert.deepEqual(named(markup, "Create link"), [{ name: "Create link", disabled: false }]);
  assert.deepEqual(named(markup, "Expires").length, 1);
  assert.equal(buttons(markup).filter(({ name }) => /copy|publish|revoke|update/i.test(name)).length, 0, "no link exists to copy or revoke");
  assert.equal(buttons(markup).filter(({ name }) => /create/i.test(name)).length, 1);
});

test("nothing left out means no omission line", () => {
  const markup = paint({ step: "review", preview: preview(null, { files: 0, reasoning: 0, toolDetails: 0 }), expiry: "never", notice: null });
  assert.doesNotMatch(markup, /Not shared:/);
});

test("an existing link shows its URL with Copy link, Update link, and Revoke link", () => {
  const markup = paint({ step: "review", preview: preview(summary), expiry: "never", notice: null });
  assert.match(markup, new RegExp(`>${summary.url.replace(/[./]/g, "\\$&")}<`));
  for (const name of ["Copy link", "Update link", "Revoke link"]) assert.equal(named(markup, name).length, 1, name);
  assert.equal(named(markup, "Create link").length, 0);
  assert.equal(buttons(markup).filter(({ name }) => /copy/i.test(name)).length, 1, "a code block in the preview offers no second copy button");
});

test("an expired link says so beside its URL", () => {
  const markup = paint({ step: "review", preview: preview({ ...summary, expiresAt: "2026-01-03T03:04:05.000Z", expiry: "1d" }), expiry: "1d", notice: null });
  assert.match(markup, />Expired</);
});

test("publishing disables the press so the preview is sent once", () => {
  const markup = paint({ step: "publishing", preview: preview(), expiry: "never" });
  assert.deepEqual(named(markup, "Create link"), [{ name: "Create link", disabled: true }]);
});

test("a stale preview says Preview changed while it loads and after the new one shows", () => {
  assert.match(paint({ step: "loading", expiry: "never", notice: { kind: "changed" } }), />Preview changed</);
  const refreshed = paint({ step: "review", preview: preview(), expiry: "never", notice: { kind: "changed" } });
  assert.equal(refreshed.match(/Preview changed/g)?.length, 1);
  assert.deepEqual(named(refreshed, "Create link"), [{ name: "Create link", disabled: false }]);
});

test("a failed refresh shows one unavailable line, Retry, and no way to publish", () => {
  const markup = paint({ step: "unavailable", expiry: "never" });
  assert.equal(markup.match(/unavailable/gi)?.length, 1);
  assert.deepEqual(buttons(markup), [{ name: "Retry", disabled: false }]);
});

test("a successful publish says the link was created and offers to copy it", () => {
  const markup = paint({ step: "review", preview: preview(summary), expiry: "never", notice: { kind: "published", created: true } });
  assert.match(markup, /role="status"[^>]*>Link created</);
  assert.equal(named(markup, "Copy link").length, 1);
});

test("a failed publish shows the server's reason and keeps the press available", () => {
  const markup = paint({ step: "review", preview: preview(), expiry: "never", notice: { kind: "failed", action: "publish", error: "Share snapshot is too large." } });
  assert.match(markup, /role="alert"[^>]*>Share snapshot is too large\.</);
  assert.deepEqual(named(markup, "Create link"), [{ name: "Create link", disabled: false }]);
});

test("revoking asks before it removes the link", () => {
  const markup = paint({ step: "confirming", preview: preview(summary), expiry: "never" });
  assert.match(markup, /The link stops working for everyone\./);
  assert.deepEqual(named(markup, "Revoke"), [{ name: "Revoke", disabled: false }]);
  assert.equal(named(markup, "Cancel").length, 1);
  assert.equal(named(markup, "Update link").length + named(markup, "Revoke link").length, 0);
  assert.deepEqual(named(paint({ step: "revoking", preview: preview(summary), expiry: "never" }), "Revoke"), [{ name: "Revoke", disabled: true }]);
});

test("a revoked link reads Link revoked and offers Create link again", () => {
  const markup = paint({ step: "review", preview: preview(), expiry: "never", notice: { kind: "revoked" } });
  assert.match(markup, />Link revoked</);
  assert.equal(named(markup, "Create link").length, 1);
  assert.equal(named(markup, "Copy link").length, 0);
});
