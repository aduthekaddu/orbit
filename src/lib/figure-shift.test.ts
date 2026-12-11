import assert from "node:assert/strict";
import test from "node:test";
import { shiftProblems, type DrawnFacts, type SizeSample } from "../../.agents/skills/verify-orbit/figure-shift.mjs";

// The rule figures-stream holds a streamed figure to when its drawing replaces the frame: the top edge never moves,
// the height changes at most once, at the swap, and only by what the data decides (a bar chart's note, each extra line
// of a caption that wraps, the narrow Parts list). These samples are what the scenario reads in the page.
const facts = (over: Partial<DrawnFacts> = {}): DrawnFacts => ({ kind: "line", captionLines: 1, captionLineHeight: 16, noteHeight: 0, listHeight: 0, listMargin: 0, ...over });
const frame = (height: number, top = 200): SizeSample => ({ state: "frame", height, top });
const ready = (height: number, top = 200): SizeSample => ({ state: "ready", height, top });
const problems = (samples: SizeSample[], over: Partial<DrawnFacts> = {}) => {
  const found = shiftProblems({ samples, facts: facts(over) });
  return { top: found.top.length, once: found.once.length, amount: found.amount.length };
};

test("a drawing as tall as its frame, with its top where it was, passes", () => {
  assert.deepEqual(problems([frame(340), frame(340), ready(340)]), { top: 0, once: 0, amount: 0 });
});

test("a figure's top edge that moves is named", () => {
  assert.equal(problems([frame(340), ready(340, 212)]).top, 1);
  assert.equal(problems([frame(340, 200), frame(340, 190), ready(340, 190)]).top, 1);
});

test("a second change in height after the drawing replaced the frame is named", () => {
  assert.equal(problems([frame(340), ready(340), ready(364)]).once, 1);
  assert.equal(problems([frame(340), ready(356), ready(372)], { captionLines: 2 }).once, 1);
});

test("a frame that changes height while it streams is named", () => {
  assert.equal(problems([frame(320), frame(340), ready(340)]).once, 1);
});

test("a drawing taller than its frame, with nothing in the data to account for it, fails", () => {
  assert.equal(problems([frame(340), ready(348)]).amount, 1);
  assert.equal(problems([frame(340), ready(332)]).amount, 1);
});

test("each extra line of a wrapped caption may be added, and no more", () => {
  assert.deepEqual(problems([frame(340), ready(356)], { captionLines: 2 }), { top: 0, once: 0, amount: 0 });
  assert.deepEqual(problems([frame(340), ready(372)], { captionLines: 3 }), { top: 0, once: 0, amount: 0 });
  assert.equal(problems([frame(340), ready(372)], { captionLines: 2 }).amount, 1);
});

test("a bar chart may grow by its note, and a chart without one may not", () => {
  assert.deepEqual(problems([frame(302), ready(328)], { kind: "bar", noteHeight: 28 }), { top: 0, once: 0, amount: 0 });
  assert.deepEqual(problems([frame(302), ready(302)], { kind: "bar", noteHeight: 28 }), { top: 0, once: 0, amount: 0 });
  assert.equal(problems([frame(302), ready(340)], { kind: "bar", noteHeight: 28 }).amount, 1);
  assert.equal(problems([frame(302), ready(316)], { kind: "bar" }).amount, 1);
});

test("a listed Parts figure grows by its list and its margin, exactly", () => {
  const listed = { kind: "parts", listHeight: 280, listMargin: 10 } as const;
  assert.deepEqual(problems([frame(150), ready(440)], listed), { top: 0, once: 0, amount: 0 });
  assert.equal(problems([frame(150), ready(150)], listed).amount, 1);
  assert.equal(problems([frame(150), ready(480)], listed).amount, 1);
  assert.equal(problems([frame(150), ready(190)], { kind: "parts" }).amount, 1);
});

test("a figure with no frame or no drawing sampled is named", () => {
  assert.equal(problems([ready(340)]).once, 1);
  assert.equal(problems([frame(340)]).once, 1);
});

test("a diagram, a lesson, a comparison, a timeline or a plot may take its data's height at the swap, once, with its top where it was", () => {
  for (const kind of ["states", "flow", "steps", "sequence", "quiz", "cards", "compare", "timeline", "plot"] as const) {
    assert.deepEqual(problems([frame(214), frame(214), ready(486)], { kind }), { top: 0, once: 0, amount: 0 });
    assert.deepEqual(problems([frame(214), ready(150)], { kind }), { top: 0, once: 0, amount: 0 });
    assert.equal(problems([frame(214), ready(486, 230)], { kind }).top, 1);
    assert.equal(problems([frame(214), ready(486), ready(520)], { kind }).once, 1);
  }
});
