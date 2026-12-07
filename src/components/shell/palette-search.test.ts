import assert from "node:assert/strict";
import test from "node:test";
import { enterReady, paletteSearchNotice } from "./palette-search";

test("No results is only for an idle or finished search, never a pending, revalidating or failed one", () => {
  assert.equal(paletteSearchNotice("idle"), "empty");
  assert.equal(paletteSearchNotice("done"), "empty");
  assert.equal(paletteSearchNotice("pending"), "none");
  assert.equal(paletteSearchNotice("revalidating"), "none");
  assert.equal(paletteSearchNotice("failed"), "failed");
});

test("an Enter typed while the list loads replays only in an open palette, once the typed query has its results", () => {
  const base = { queued: true, open: true, query: "sqlite", search: "done" } as const;
  assert.equal(enterReady(base), true);
  assert.equal(enterReady({ ...base, queued: false }), false);
  assert.equal(enterReady({ ...base, open: false }), false, "a palette that closed picks nothing");
  assert.equal(enterReady({ ...base, search: "idle" }), false, "message search has not started");
  assert.equal(enterReady({ ...base, search: "pending" }), false);
  assert.equal(enterReady({ ...base, search: "revalidating" }), false);
  assert.equal(enterReady({ ...base, search: "failed" }), true, "a failed search leaves the commands to pick from");
  assert.equal(enterReady({ ...base, query: "  ", search: "idle" }), true, "no query, no search to wait for");
});
