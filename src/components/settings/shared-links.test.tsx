import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ShareSummary } from "@/lib/share/contract";
import { SharedLinksView, withoutShare } from "./shared-links";

const now = Date.parse("2026-02-01T12:00:00.000Z");

function share(chatId: string, title: string, expiresAt: string | null): ShareSummary {
  return {
    chatId, title, url: `https://orbit.test/s/${chatId.padEnd(43, "A")}`,
    updatedAt: "2026-01-02T12:00:00.000Z", expiresAt, expiry: expiresAt === null ? "never" : "7d",
  };
}

const paint = (list: Parameters<typeof SharedLinksView>[0]["list"]) =>
  renderToStaticMarkup(<SharedLinksView list={list} now={now} onRetry={() => {}} onRevoke={() => {}} />);

test("each link shows its title, update date, expiry, and Copy, Open chat, and Revoke", () => {
  const markup = paint({ status: "done", data: { shares: [
    share("active", "Packing list", "2026-02-08T12:00:00.000Z"),
    share("expired", "Old plan", "2026-02-01T12:00:00.000Z"),
    share("forever", "Recipes", null),
  ] } });
  assert.match(markup, /<h2\b[^>]*>Shared links<\/h2>/);
  assert.match(markup, />Packing list</);
  assert.match(markup, /Updated Jan \d+, 2026 · Expires Feb \d+, 2026/);
  assert.match(markup, /Updated Jan \d+, 2026 · Expired</, "a link expires at the instant the server stops serving it");
  assert.match(markup, /Updated Jan \d+, 2026 · Never expires/);
  assert.equal(markup.match(/>Copy</g)?.length, 3);
  assert.equal(markup.match(/>Revoke</g)?.length, 3);
  assert.match(markup, /<a\b[^>]*href="\/c\/active"[^>]*>Open chat<\/a>/);
});

test("no links reads No shared links", () => {
  const markup = paint({ status: "done", data: { shares: [] } });
  assert.match(markup, />No shared links</);
  assert.doesNotMatch(markup, />Revoke</);
});

test("a failed load says so with Retry instead of reading as empty", () => {
  const markup = paint({ status: "failed", failure: { kind: "network" } });
  assert.match(markup, /role="alert"[^>]*>Could not load shared links</);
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
