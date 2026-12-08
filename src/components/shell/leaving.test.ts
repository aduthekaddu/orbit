import assert from "node:assert/strict";
import test from "node:test";
import { createLeaving } from "./leaving";

test("a write wakes the control that stops and the one that starts, and nobody else", () => {
  const leaving = createLeaving();
  const woken: string[] = [];
  leaving.subscribe("/a", () => woken.push("/a"));
  leaving.subscribe("/b", () => woken.push("/b"));
  leaving.subscribe("/c", () => woken.push("/c"));
  leaving.write("/a");
  assert.deepEqual(woken, ["/a"]);
  woken.length = 0;
  leaving.write("/b");
  assert.deepEqual(woken, ["/a", "/b"]);
  assert.equal(leaving.read(), "/b");
});

test("a listener for any page hears every change, and a write of the same href is silent", () => {
  const leaving = createLeaving();
  let heard = 0;
  leaving.subscribe(null, () => heard++);
  leaving.write("/a");
  leaving.write("/a");
  leaving.write(null);
  assert.equal(heard, 2);
});

test("an unsubscribed listener hears nothing", () => {
  const leaving = createLeaving();
  let heard = 0;
  const stop = leaving.subscribe("/a", () => heard++);
  stop();
  leaving.write("/a");
  assert.equal(heard, 0);
});
