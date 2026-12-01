import assert from "node:assert/strict";
import test from "node:test";
import { earlierStart, openingStart, WINDOW_MESSAGES, WINDOW_STEP } from "./message-window";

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
