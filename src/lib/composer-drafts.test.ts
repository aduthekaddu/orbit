import assert from "node:assert/strict";
import test from "node:test";
import { MAX_DRAFT_AGE_MS, MAX_DRAFT_CHARS, MAX_DRAFTS, draftsToDrop, parseDraft } from "./composer-drafts";
import { LIMITS } from "./route-schema";

const now = Date.UTC(2026, 11, 2);
const stored = (text: string, updatedAt = now) => JSON.stringify({ text, updatedAt });

test("a stored draft reads back with its text and time", () => {
  assert.deepEqual(parseDraft(stored("Ask about the deploy", now - 1_000), now), { text: "Ask about the deploy", updatedAt: now - 1_000 });
});

test("a draft as long as the longest message Orbit sends is kept", () => {
  const text = "x".repeat(LIMITS.userMessageText);
  assert.equal(parseDraft(stored(text), now)?.text, text);
});

test("a missing, broken or wrongly shaped value reads as no draft", () => {
  const values = [null, "", "{oops", "null", "[]", "42", JSON.stringify({ text: 5, updatedAt: now }), JSON.stringify({ text: "hi" }), JSON.stringify({ text: "hi", updatedAt: "today" })];
  for (const raw of values) assert.equal(parseDraft(raw, now), null, String(raw));
});

test("an oversized value reads as no draft", () => {
  assert.equal(parseDraft(stored("x".repeat(MAX_DRAFT_CHARS + 1)), now), null);
});

test("blank text reads as no draft", () => {
  assert.equal(parseDraft(stored(""), now), null);
  assert.equal(parseDraft(stored("  \n\t "), now), null);
});

test("a draft older than the age limit reads as no draft", () => {
  assert.equal(parseDraft(stored("old", now - MAX_DRAFT_AGE_MS - 1), now), null);
  assert.equal(parseDraft(stored("just in time", now - MAX_DRAFT_AGE_MS), now)?.text, "just in time");
});

test("pruning drops broken, blank and expired drafts, then all but the newest up to the cap", () => {
  // Oldest first, so keeping by position instead of by time would keep the wrong ones.
  const fresh = Array.from({ length: MAX_DRAFTS + 2 }, (_, index) => ({ key: `fresh-${index}`, raw: stored(`draft ${index}`, now - index * 1_000) })).reverse();
  const dropped = draftsToDrop([
    ...fresh,
    { key: "broken", raw: "{oops" },
    { key: "blank", raw: stored(" ") },
    { key: "expired", raw: stored("old", now - MAX_DRAFT_AGE_MS - 1) },
  ], now);
  assert.deepEqual(new Set(dropped), new Set([`fresh-${MAX_DRAFTS}`, `fresh-${MAX_DRAFTS + 1}`, "broken", "blank", "expired"]));
});

test("pruning keeps every draft while fewer than the cap are stored", () => {
  assert.deepEqual(draftsToDrop([{ key: "a", raw: stored("one") }, { key: "b", raw: stored("two", now - 5_000) }], now), []);
});
