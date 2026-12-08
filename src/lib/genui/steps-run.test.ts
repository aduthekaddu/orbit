import assert from "node:assert/strict";
import { test } from "node:test";
import type { FigureAnswer } from "./answer";
import { moveSteps, type StepsMove, type StepsRun } from "./steps-run";

// A Steps lesson raises one `steps` event each time it arrives at its last step, by Next, Autoplay, End or an arrow
// key (docs/slices/25.md, "Answer events"). Going back and arriving again raises it again. A fake handler counts them.
const TOTAL = 5;

function play(moves: StepsMove[], start: StepsRun = { at: 0, playing: false }) {
  const answers: FigureAnswer[] = [];
  const onAnswer = (answer: FigureAnswer) => answers.push(answer);
  let run = start;
  const trail: number[] = [];
  for (const move of moves) {
    const next = moveSteps(run, move, TOTAL);
    run = next.run;
    trail.push(run.at);
    if (next.answer) onAnswer(next.answer);
  }
  return { run, answers, trail };
}

const go = (to: number): StepsMove => ({ kind: "go", to });

test("Next to the last step raises one steps event with the step count", () => {
  const { answers, trail } = play([go(1), go(2), go(3), go(4)]);
  assert.deepEqual(trail, [1, 2, 3, 4]);
  assert.equal(answers.length, 1, `expected 1 event, got ${answers.length}`);
  assert.deepEqual(answers[0], { kind: "steps", completed: TOTAL, total: TOTAL });
});

test("End from the first step raises it once", () => {
  const { answers, run } = play([go(TOTAL - 1)]);
  assert.equal(run.at, TOTAL - 1);
  assert.equal(answers.length, 1, `expected 1 event, got ${answers.length}`);
});

test("going back and arriving again raises it again; staying at the last step raises nothing", () => {
  const { answers } = play([go(4), go(4), go(3), go(4), go(9)]);
  assert.equal(answers.length, 2, `expected 2 events, got ${answers.length}`);
});

test("a step past either end is held at the end, and Back from the first step stays put", () => {
  assert.deepEqual(play([go(-3)]).trail, [0]);
  assert.deepEqual(play([go(12)]).trail, [4]);
});

test("Autoplay steps on to the last step, raises the event once there, and stops", () => {
  const { run, answers, trail } = play([{ kind: "play" }, { kind: "tick" }, { kind: "tick" }, { kind: "tick" }, { kind: "tick" }, { kind: "tick" }]);
  assert.deepEqual(trail, [0, 1, 2, 3, 4, 4]);
  assert.equal(run.playing, false, "Autoplay stops at the last step");
  assert.equal(answers.length, 1, `expected 1 event, got ${answers.length}`);
});

test("Autoplay at the last step starts again from the first, and Autoplay again pauses it", () => {
  const started = play([{ kind: "play" }], { at: 4, playing: false });
  assert.deepEqual(started.run, { at: 0, playing: true });
  assert.equal(started.answers.length, 0);
  const paused = play([{ kind: "play" }, { kind: "tick" }, { kind: "play" }, { kind: "tick" }]);
  assert.deepEqual(paused.trail, [0, 1, 1, 1], "a tick after a pause moves nothing");
  assert.equal(paused.run.playing, false);
});

test("any step taken by hand stops Autoplay", () => {
  const { run } = play([go(1)], { at: 2, playing: true });
  assert.deepEqual(run, { at: 1, playing: false });
});
