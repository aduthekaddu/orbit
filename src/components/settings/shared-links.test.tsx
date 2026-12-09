import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ShareSummary } from "@/lib/share/contract";
import { SharedLinksView, withoutShare } from "./shared-links";

const now = Date.parse("2026-02-01T12:00:00.000Z");

function share(chatId: string, title: string, expiresAt: string | null): ShareSummary {
  return {
    chatId, title, url: `https://orbit.test/s/${chatId.padEnd(43, "A")}`,
    updatedAt: "2026-01-02T12:00:00.000Z", expiresAt, expiry: expiresAt === null ? "never" : "7d", revision: 1,
  };
}

const paint = (list: Parameters<typeof SharedLinksView>[0]["list"]) =>
  renderToStaticMarkup(<SharedLinksView list={list} now={now} onRetry={() => {}} onRevoke={() => {}} />);

test("each link shows its title, expiry, and update date, with Copy link, Open chat, and Stop sharing", () => {
  const markup = paint({ status: "done", data: { shares: [
    share("active", "Packing list", "2026-02-08T12:00:00.000Z"),
    share("expired", "Old plan", "2026-02-01T12:00:00.000Z"),
    share("forever", "Recipes", null),
  ] } });
  assert.match(markup, /<h2\b[^>]*>Shared links<\/h2>/);
  assert.match(markup, />Packing list</);
  assert.match(markup, />Expires Feb \d+, 2026 · Updated Jan \d+, 2026</);
  assert.match(markup, />Expired Feb 1, 2026 · Updated Jan \d+, 2026</, "a link expires at the instant the server stops serving it");
  assert.match(markup, />Never expires · Updated Jan \d+, 2026</);
  assert.equal(markup.match(/>Copy link</g)?.length, 2, "an expired link has nothing to copy");
  assert.equal(markup.match(/>Stop sharing</g)?.length, 3);
  assert.match(markup, /<a\b[^>]*href="\/c\/active"[^>]*>Open chat<\/a>/);
  assert.match(markup, /<a\b[^>]*href="\/c\/expired"[^>]*>Open chat to renew<\/a>/);
});

test("no links reads No shared links", () => {
  const markup = paint({ status: "done", data: { shares: [] } });
  assert.match(markup, />No shared links</);
  assert.doesNotMatch(markup, />Stop sharing</);
});

test("a failed load says so with Retry instead of reading as empty", () => {
  const markup = paint({ status: "failed", failure: { kind: "network" } });
  assert.match(markup, /role="alert"[^>]*>.*Could not load shared links</);
  assert.match(markup, />Retry</);
  assert.doesNotMatch(markup, /No shared links/);
});

test("a pending load shows a status, not an empty list", () => {
  const markup = paint({ status: "pending" });
  assert.match(markup, /role="status"/);
  assert.doesNotMatch(markup, /No shared links/);
});

test("a revoked link leaves the list and the others keep their order", () => {
  const list = { shares: [share("a", "A", null), share("b", "B", null), share("c", "C", null)] };
  assert.deepEqual(withoutShare(list, "b").shares.map(({ chatId }) => chatId), ["a", "c"]);
});
