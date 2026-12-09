import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ActivityLabel, splitCount } from "./activity-line";

test("a summary with a count splits into its label and its count", () => {
  assert.deepEqual(splitCount("Searched the web, 3 sources"), { label: "Searched the web", count: "3 sources" });
  assert.deepEqual(splitCount("List issues on GitHub, 1 result"), { label: "List issues on GitHub", count: "1 result" });
});

test("a summary with no count stays whole, commas and all", () => {
  assert.deepEqual(splitCount("Searched the web"), { label: "Searched the web", count: null });
  assert.deepEqual(splitCount("Saved, then 3 more words"), { label: "Saved, then 3 more words", count: null });
});

test("the label's copy carries the label's own text, so a new summary shows no stale band", () => {
  for (const text of ["Searching the web", "Thinking 12s"]) {
    const html = renderToStaticMarkup(<ActivityLabel text={text} running />);
    assert.match(html, new RegExp(`data-text="${text}"[^>]*>${text}</span>`));
  }
});

test("only a running label's copy shimmers", () => {
  assert.match(renderToStaticMarkup(<ActivityLabel text="Searching" running />), /tool-label-running/);
  assert.doesNotMatch(renderToStaticMarkup(<ActivityLabel text="Searched" running={false} />), /tool-label-running/);
});
