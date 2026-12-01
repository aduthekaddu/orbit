import assert from "node:assert/strict";
import test from "node:test";
import { branchChanged, earlierStart, focusIndex, messageKey, openingStart, readMessageKey, WINDOW_MESSAGES, WINDOW_STEP } from "./message-window";

const roles = (turns: number) => Array.from({ length: turns * 2 }, (_, index) => (index % 2 === 0 ? "user" : "assistant"));

test("a short chat opens with every message", () => {
  assert.equal(openingStart(roles(3), -1), 0);
  assert.equal(openingStart(roles(WINDOW_MESSAGES / 2), -1), 0);
});

test("a long chat opens with its latest messages, from a prompt", () => {
  const list = roles(60);
  const start = openingStart(list, -1);
  assert.equal(start, list.length - WINDOW_MESSAGES);
  assert.equal(list[start], "user");
});

test("the window never starts on a reply, so its first turn is whole", () => {
  const list = ["user", "assistant", "user", "assistant", "assistant", "user", "assistant", ...roles(20)];
  for (let length = list.length - 30; length <= list.length; length += 1) {
    const slice = list.slice(0, length);
    const start = openingStart(slice, -1);
    assert.ok(start === 0 || slice[start] === "user", `start ${start} of ${length} is ${slice[start]}`);
  }
});

test("a chat opened on a search hit mounts from just before the hit", () => {
  const list = roles(60);
  const hit = 9;
  const start = openingStart(list, hit);
  assert.ok(start <= hit - 1 && start >= hit - 3, `start ${start}`);
  assert.equal(list[start], "user");
});

test("a hit inside the latest messages leaves the window as it is", () => {
  const list = roles(60);
  assert.equal(openingStart(list, list.length - 2), openingStart(list, -1));
});

test("scrolling up mounts one more step of messages and stops at the first message", () => {
  const list = roles(60);
  const first = openingStart(list, -1);
  const next = earlierStart(list, first);
  assert.equal(first - next, WINDOW_STEP);
  assert.equal(list[next], "user");
  assert.equal(earlierStart(list, 4), 0);
  assert.equal(earlierStart(list, 0), 0);
});

test("message ids come back as they went in, whatever characters they hold", () => {
  const messages = [
    { id: "two\nlines", role: "user" },
    { id: 'quote" and, comma', role: "assistant" },
    { id: "plain", role: "system" },
  ] as const;
  const { ids, roles } = readMessageKey(messageKey(messages));
  assert.deepEqual(ids, ["two\nlines", 'quote" and, comma', "plain"]);
  assert.deepEqual(roles, ["user", "assistant", "system"]);
  assert.deepEqual(readMessageKey(messageKey([])), { ids: [], roles: [] });
});

test("a chat opens on the earliest message it was asked to show", () => {
  const ids = ["a", "b", "c", "d"];
  assert.equal(focusIndex(ids, ["c", "b"]), 1);
  assert.equal(focusIndex(ids, [null, "d"]), 3);
  assert.equal(focusIndex(ids, ["missing", undefined, null]), -1);
  assert.equal(focusIndex(ids, []), -1);
});

test("a chat keeps its window as it grows at the end and as a reply takes its saved id, and resets on another branch", () => {
  assert.equal(branchChanged([], ["u1"]), false);
  assert.equal(branchChanged(["u1", "a1"], ["u1", "a1"]), false);
  assert.equal(branchChanged(["u1", "a1"], ["u1", "a1", "u2"]), false);
  assert.equal(branchChanged(["u1", "a1", "u2", "streamed"], ["u1", "a1", "u2", "saved"]), false);
  assert.equal(branchChanged(["u1", "a1"], ["u1b", "a1b"]), true);
  assert.equal(branchChanged(["u1", "a1b"], ["u1", "a1", "u2", "a2"]), true);
  assert.equal(branchChanged(["u1", "a1"], ["u1b", "a1b", "u2", "a2"]), true);
  assert.equal(branchChanged(["u1", "a1", "u2", "a2"], ["u1", "a1"]), true);
});
