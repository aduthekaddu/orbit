import assert from "node:assert/strict";
import { test } from "node:test";
import { nextShown } from "./use-shown";

test("a value that is set is shown", () => {
  assert.equal(nextShown(null, "file"), "file");
  assert.equal(nextShown("file", "other"), "other");
});

test("a value that clears leaves the last one shown, so the dialog's content stays for its exit", () => {
  assert.equal(nextShown("file", null), "file");
  assert.equal(nextShown(null, null), null);
});
