process.env.TZ = "America/New_York";

import assert from "node:assert/strict";
import test from "node:test";
import { calendarDay, groupChatsByRecency, todayIn } from "./chat-groups";

const DAY_MS = 86_400_000;
const at = (iso: string) => ({ id: iso, updatedAt: iso });
const labels = (groups: ReturnType<typeof groupChatsByRecency<{ id: string; updatedAt: string }>>) =>
  groups.map((group) => [group.label, group.chats.map((chat) => chat.id)]);

test("a chat's day comes from the reader's zone, not the runtime's", () => {
  // 01:00Z on Nov 29 is 10:00 on Nov 29 in Tokyo and 20:00 on Nov 28 in New York.
  const now = Date.parse("2026-11-29T01:00:00.000Z");
  const chats = [at("2026-11-28T14:00:00.000Z")];
  assert.deepEqual(labels(groupChatsByRecency(chats, todayIn("Asia/Tokyo", now))), [["Yesterday", ["2026-11-28T14:00:00.000Z"]]]);
  assert.deepEqual(labels(groupChatsByRecency(chats, todayIn("America/New_York", now))), [["Today", ["2026-11-28T14:00:00.000Z"]]]);
});

test("each bucket ends on its last whole day", () => {
  const today = todayIn("UTC", Date.parse("2026-11-29T00:00:00.000Z"));
  const daysAgo = (days: number) => at(new Date(Date.parse("2026-11-29T23:59:59.999Z") - days * DAY_MS).toISOString());
  const chats = [0, 1, 2, 7, 8, 30, 31].map(daysAgo);
  assert.deepEqual(
    groupChatsByRecency(chats, today).map((group) => [group.label, group.chats.length]),
    [["Today", 1], ["Yesterday", 1], ["Previous 7 days", 2], ["Previous 30 days", 2], ["Older", 1]],
  );
});

test("a 23-hour day still counts as one day", () => {
  // New York springs forward on 2026-03-08. Midnight before it is 05:00Z, midnight after it is 04:00Z.
  const today = todayIn("America/New_York", Date.parse("2026-03-09T04:30:00.000Z"));
  assert.equal(today.day - calendarDay(Date.parse("2026-03-08T05:30:00.000Z"), "America/New_York"), 1);
  assert.equal(today.day - calendarDay(Date.parse("2026-03-08T04:30:00.000Z"), "America/New_York"), 2);
});

test("a chat dated after the reader's today counts as Today", () => {
  const today = todayIn("UTC", Date.parse("2026-11-29T12:00:00.000Z"));
  assert.deepEqual(labels(groupChatsByRecency([at("2026-11-30T01:00:00.000Z")], today)), [["Today", ["2026-11-30T01:00:00.000Z"]]]);
});
