import assert from "node:assert/strict";
import test from "node:test";
import { inputAfter } from "./input-modality";

// What the last input was decides whether a highlighted row draws the keyboard's outline or the pointer's quiet fill.
// A target is anything with closest(), as an element is; `row` stands for an element inside an interactive list row.
const row = { closest: (selector: string) => (/menuitem|option|cmdk-item|data-chat-row/.test(selector) ? {} : null) };
const empty = { closest: () => null };

test("a key press is keyboard mode, whatever the target", () => {
  assert.equal(inputAfter("keydown", empty), "keyboard");
  assert.equal(inputAfter("keydown", row), "keyboard");
  assert.equal(inputAfter("keydown", null), "keyboard");
});

test("a pointer press is pointer mode, over a row or not", () => {
  assert.equal(inputAfter("pointerdown", empty), "pointer");
  assert.equal(inputAfter("pointerdown", row), "pointer");
  assert.equal(inputAfter("pointerdown", null), "pointer");
});

test("pointer movement is pointer mode only over an interactive list row", () => {
  assert.equal(inputAfter("pointermove", row), "pointer");
  assert.equal(inputAfter("pointermove", empty), null);
  assert.equal(inputAfter("pointermove", null), null);
  // The window and the document have no closest(); movement over them is bare movement.
  assert.equal(inputAfter("pointermove", {}), null);
});

test("an event that is not an input leaves the mode alone", () => {
  assert.equal(inputAfter("scroll", row), null);
});

test("a menu item, an option, a palette row and a sidebar row count as rows", () => {
  const seen: string[] = [];
  inputAfter("pointermove", { closest: (selector: string) => (seen.push(selector), null) });
  const selector = seen[0];
  for (const part of ['[role="menuitem"]', '[role="menuitemcheckbox"]', '[role="menuitemradio"]', '[role="option"]', "[cmdk-item]", "[data-chat-row]"]) {
    assert.ok(selector.includes(part), `the row selector lacks ${part}: ${selector}`);
  }
});
