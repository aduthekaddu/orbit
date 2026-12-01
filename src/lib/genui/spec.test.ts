import assert from "node:assert/strict";
import { test } from "node:test";
import { admissionIssue, assistantHasVisiblePart, calloutShowsNote, parseRenderSpec, settleInterruptedParts } from "./spec";

function table(columns: string[], rows: Array<Array<string | number>>) {
  return {
    root: "table",
    elements: {
      table: { type: "Table", props: { columns, rows }, children: [] },
    },
  };
}

const card = {
  root: "card",
  elements: {
    card: {
      type: "Card",
      props: { title: "Smoke", description: null },
      children: ["metric"],
    },
    metric: {
      type: "Metric",
      props: { label: "Checks", value: "1", hint: null },
      children: [],
    },
  },
};

test("a card and a metric pass", () => {
  const outcome = parseRenderSpec(card);
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.spec.root, "card");
});

test("a numeric metric value stays a number, so the widget can format it", () => {
  const spec = structuredClone(card);
  spec.elements.metric.props.value = 42000 as unknown as string;
  const outcome = parseRenderSpec(spec);
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.spec.elements.metric.props.value, 42000);
});

test("a stored metric with a text value and no change still parses", () => {
  const outcome = parseRenderSpec(structuredClone(card));
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.spec.elements.metric.props.value, card.elements.metric.props.value);
});

test("a bad prop fails and does not throw", () => {
  const bad = structuredClone(card);
  bad.elements.card.props.title = 1 as unknown as string;
  const outcome = parseRenderSpec(bad);
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.match(outcome.error, /title/);
  assert.equal(outcome.raw, bad);
});

test("an unknown component fails", () => {
  const outcome = parseRenderSpec({
    root: "a",
    elements: { a: { type: "Nope", props: {}, children: [] } },
  });
  assert.equal(outcome.ok, false);
});

test("a dangling child fails", () => {
  const outcome = parseRenderSpec({
    root: "card",
    elements: {
      card: {
        type: "Card",
        props: { title: "Smoke", description: null },
        children: ["missing"],
      },
    },
  });
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.match(outcome.error, /missing/);
});

function cards(children: Record<string, string[]>, root = Object.keys(children)[0]) {
  return {
    root,
    elements: Object.fromEntries(
      Object.entries(children).map(([key, kids]) => [key, { type: "Card", props: { title: key }, children: kids }]),
    ),
  };
}

test("children that loop back to an ancestor fail, so the view shows its fallback", () => {
  for (const loop of [
    cards({ card: ["card"] }),
    cards({ card: ["inner"], inner: ["card"] }),
    cards({ card: ["a"], a: ["b"], b: ["a"] }),
    cards({ card: ["leaf", "a"], leaf: [], a: ["b"], b: ["card"] }),
  ]) {
    const outcome = parseRenderSpec(loop);
    assert.equal(outcome.ok, false, JSON.stringify(loop.elements));
    if (outcome.ok) return;
    assert.match(outcome.error, /loop|ancestor/);
    assert.equal(outcome.raw, loop);
  }
});

test("a child that two parents share is not a loop", () => {
  const diamond = cards({ card: ["left", "right"], left: ["shared"], right: ["shared"], shared: [] });
  assert.equal(parseRenderSpec(diamond).ok, true);
  assert.equal(parseRenderSpec(cards({ card: ["a", "a"], a: [] })).ok, true);
});

test("editable text passes and keeps its format", () => {
  const outcome = parseRenderSpec({
    root: "text",
    elements: {
      text: {
        type: "Text",
        props: { label: "Snippet", content: "const value = 1;", format: "code" },
        children: [],
      },
    },
  });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.spec.elements.text.props.format, "code");
});

test("a text format outside plain and code fails", () => {
  const outcome = parseRenderSpec({
    root: "text",
    elements: {
      text: { type: "Text", props: { content: "x", format: "markdown" }, children: [] },
    },
  });
  assert.equal(outcome.ok, false);
});

test("a table row with more cells than columns fails", () => {
  const outcome = parseRenderSpec(table(["A", "B"], [["1", "2", "3"]]));
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.match(outcome.error, /elements\.table\.props\.rows\.0/);
  assert.match(outcome.error, /row 0 has width 3, expected width 2/);
});

test("a table row with fewer cells than columns fails", () => {
  const outcome = parseRenderSpec(table(["A", "B"], [["1"]]));
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.match(outcome.error, /elements\.table\.props\.rows\.0/);
  assert.match(outcome.error, /row 0 has width 1, expected width 2/);
});

test("a tool-only assistant part is worth saving", () => {
  assert.equal(assistantHasVisiblePart([]), false);
  assert.equal(
    assistantHasVisiblePart([{ type: "tool-render_ui", state: "output-available", output: { ok: true } }]),
    true,
  );
  assert.equal(assistantHasVisiblePart([{ type: "tool-render_ui", state: "input-streaming" }]), true);
  assert.equal(assistantHasVisiblePart([{ type: "text", text: "  " }]), false);
  assert.equal(assistantHasVisiblePart([{ type: "text", text: "pong" }]), true);
});

test("an interrupted reply settles streaming tool parts to a stopped error", () => {
  const streaming = {
    type: "tool-render_ui",
    toolCallId: "call_1",
    state: "input-streaming",
    input: { root: "card" },
  };
  const finished = { type: "tool-render_ui", toolCallId: "call_2", state: "output-available", output: { ok: true } };
  assert.deepEqual(settleInterruptedParts([streaming, finished], true), [
    { ...streaming, state: "output-error", errorText: "Stopped" },
    finished,
  ]);
  assert.deepEqual(settleInterruptedParts([streaming], false), [streaming]);
  assert.deepEqual(settleInterruptedParts(undefined, true), undefined);
});

test("reasoning counts as a visible reply when it has content", () => {
  assert.equal(assistantHasVisiblePart([{ type: "reasoning", text: "Working on it" }]), true);
  assert.equal(assistantHasVisiblePart([{ type: "reasoning", text: "  " }]), false);
  assert.equal(assistantHasVisiblePart([{ type: "data-reply-end", data: { reason: "stopped" } }]), false);
});

function noteView(callout: Record<string, unknown> | null) {
  const outcome = parseRenderSpec({
    root: "card",
    elements: {
      card: { type: "Card", props: { title: "Notes" }, children: callout ? ["callout", "button"] : ["button"] },
      ...(callout ? { callout: { type: "Callout", props: { tone: "info", text: "Saved", ...callout }, children: [] } } : {}),
      button: { type: "Button", props: { label: "Save note", action: "note", note: "Saved." }, children: [] },
    },
  });
  assert.ok(outcome.ok, outcome.ok ? "" : outcome.error);
  return outcome.spec;
}

test("a callout that reads /note shows the button's note, so the button does not repeat it", () => {
  assert.equal(calloutShowsNote(noteView({ statePath: "/note" })), true);
});

test("the button shows its own note when no callout reads /note", () => {
  assert.equal(calloutShowsNote(noteView(null)), false);
  assert.equal(calloutShowsNote(noteView({})), false);
  assert.equal(calloutShowsNote(noteView({ statePath: null })), false);
  assert.equal(calloutShowsNote(noteView({ statePath: "/other" })), false);
});

function layeredRepeats(layers: number) {
  const elements: Record<string, unknown> = { root: { type: "Card", props: { title: "Root" }, children: ["a0", "b0"] }, leaf: { type: "Text", props: { content: "x" }, children: [] } };
  for (let layer = 0; layer < layers; layer++) {
    const children = layer + 1 < layers ? [`a${layer + 1}`, `b${layer + 1}`] : ["leaf"];
    elements[`a${layer}`] = { type: "Card", props: { title: `A${layer}` }, children, repeat: { statePath: layer === 0 ? "/items" : { $item: "a" } } };
    elements[`b${layer}`] = { type: "Card", props: { title: `B${layer}` }, children, repeat: { statePath: layer === 0 ? "/other" : { $item: "b" } } };
  }
  return { root: "root", elements };
}

test("layers of repeats that share children are checked in time that grows with their size (#300)", () => {
  const started = performance.now();
  const outcome = parseRenderSpec(layeredRepeats(20));
  assert.ok(performance.now() - started < 2000, `took ${Math.round(performance.now() - started)} ms`);
  assert.equal(outcome.ok, true);
});

test("a repeat over the note passes, since the view holds no list to repeat over", () => {
  const outcome = parseRenderSpec({
    root: "card",
    elements: {
      card: { type: "Card", props: { title: "Notes" }, children: ["item"], repeat: { statePath: "/note" } },
      item: { type: "Text", props: { content: "x" }, children: [] },
    },
  });
  assert.equal(outcome.ok, true);
});

test("a repeat with no child still fails the check", () => {
  const outcome = parseRenderSpec({ root: "card", elements: { card: { type: "Card", props: { title: "Notes" }, children: [], repeat: { statePath: "/items" } } } });
  assert.equal(outcome.ok, false);
  if (!outcome.ok) assert.match(outcome.error, /repeat/);
});

function siblingMetrics(count: number) {
  const metrics = Object.fromEntries(Array.from({ length: count }, (_, index) => [`m${index}`, { type: "Metric", props: { label: `Metric ${index}`, value: index }, children: [] }]));
  return { root: "card", elements: { card: { type: "Card", props: { title: "Inventory" }, children: Object.keys(metrics) }, ...metrics } };
}

test("a stored view of 2,001 elements still passes", () => {
  assert.equal(parseRenderSpec(siblingMetrics(2000)).ok, true);
});

test("a view a model sends is admitted with at most 2,000 elements and no repeat", () => {
  assert.equal(admissionIssue(siblingMetrics(1999)), null);
  assert.match(admissionIssue(siblingMetrics(2000)) ?? "", /2001 elements.*2000/);
  const repeating = { root: "card", elements: { card: { type: "Card", props: { title: "T" }, children: ["item"], repeat: { statePath: "/items" } }, item: { type: "Text", props: { content: "x" }, children: [] } } };
  assert.match(admissionIssue(repeating) ?? "", /elements\.card\.repeat/);
  assert.equal(admissionIssue({ ...repeating, elements: { ...repeating.elements, card: { ...repeating.elements.card, repeat: undefined } } }), null);
});

test("admission reads only the shape of a view, so a malformed one is left to the full check", () => {
  for (const input of [null, "text", 3, [], {}, { elements: [] }]) {
    assert.equal(admissionIssue(input), null, JSON.stringify(input));
  }
});

test("admission refuses an element that is not an object, used or not", () => {
  const card = { type: "Card", props: { title: "T" }, children: [] };
  for (const stray of [null, "text", 3, []]) {
    assert.match(admissionIssue({ root: "card", elements: { card, stray } }) ?? "", /elements\.stray/, JSON.stringify(stray));
  }
});

test("a repeat's children are not in the drawn view, since the view holds no rows to repeat them over", () => {
  const outcome = parseRenderSpec({
    root: "card",
    elements: {
      card: { type: "Card", props: { title: "Summary" }, children: ["rows"] },
      rows: { type: "Card", props: { title: "Rows" }, children: ["day", "card"], repeat: { statePath: "/items" } },
      day: { type: "Text", props: { content: "Row text" }, children: [] },
    },
  });
  assert.equal(outcome.ok, true);
  if (outcome.ok) assert.deepEqual(outcome.spec.elements.rows.children, []);
});

function cardChain(length: number) {
  return {
    root: "c0",
    elements: Object.fromEntries(Array.from({ length }, (_, index) => [`c${index}`, { type: "Card", props: { title: `Step ${index}` }, children: index + 1 < length ? [`c${index + 1}`] : [] }])),
  };
}

test("a long chain of cards is checked without stalling", () => {
  const started = performance.now();
  assert.equal(parseRenderSpec(cardChain(2000)).ok, true);
  assert.ok(performance.now() - started < 2000, `took ${Math.round(performance.now() - started)} ms`);
});
