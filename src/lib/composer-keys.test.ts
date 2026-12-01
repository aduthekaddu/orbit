import assert from "node:assert/strict";
import test from "node:test";
import { composerKeyAction } from "./composer-keys";

const key = (name: string, extra: { shiftKey?: boolean; isComposing?: boolean; keyCode?: number } = {}) => ({ key: name, shiftKey: false, isComposing: false, keyCode: 0, ...extra });
const streaming = { running: true, canStop: true, canCancel: true };
const idle = { running: false, canStop: true, canCancel: false };

test("Escape stops a running reply through the same stop as the Stop button", () => {
  assert.equal(composerKeyAction(key("Escape"), streaming), "stop");
});

test("Escape does nothing while a stop is already on its way", () => {
  assert.equal(composerKeyAction(key("Escape"), { running: true, canStop: false, canCancel: true }), "hold");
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

test("a key that ends an IME composition stays with the input method", () => {
  // Safari sends the Enter that commits a candidate after compositionend, with isComposing false and keyCode 229.
  assert.equal(composerKeyAction(key("Enter", { keyCode: 229 }), streaming), null);
  assert.equal(composerKeyAction(key("Escape", { keyCode: 229 }), streaming), null);
});

test("Escape takes back a send that is still preparing, before the reply runs", () => {
  assert.equal(composerKeyAction(key("Escape"), { running: false, canStop: true, canCancel: true }), "cancel");
  assert.equal(composerKeyAction(key("Enter"), { running: false, canStop: true, canCancel: true }), null);
});
