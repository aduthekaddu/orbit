import assert from "node:assert/strict";
import test from "node:test";
import { composerKeyAction } from "./composer-keys";

const key = (name: string, extra: { shiftKey?: boolean; isComposing?: boolean } = {}) => ({ key: name, shiftKey: false, isComposing: false, ...extra });
const streaming = { running: true, canStop: true };
const idle = { running: false, canStop: true };

test("Escape stops a running reply through the same stop as the Stop button", () => {
  assert.equal(composerKeyAction(key("Escape"), streaming), "stop");
});

test("Escape does nothing while a stop is already on its way", () => {
  assert.equal(composerKeyAction(key("Escape"), { running: true, canStop: false }), "hold");
});

test("Enter keeps the draft as typed while a reply is running", () => {
  assert.equal(composerKeyAction(key("Enter"), streaming), "hold");
  assert.equal(composerKeyAction(key("Enter", { shiftKey: true }), streaming), null);
});

test("keys keep their normal meaning when no reply is running or while an IME composes", () => {
  assert.equal(composerKeyAction(key("Escape"), idle), null);
  assert.equal(composerKeyAction(key("Enter"), idle), null);
  assert.equal(composerKeyAction(key("Enter", { isComposing: true }), streaming), null);
  assert.equal(composerKeyAction(key("Escape", { isComposing: true }), streaming), null);
  assert.equal(composerKeyAction(key("a"), streaming), null);
});
