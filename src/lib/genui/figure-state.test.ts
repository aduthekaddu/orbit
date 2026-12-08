import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { figureState, newFigureMemo, type FigurePart } from "./figure-state";
import { renderUiTool } from "./tool";

const fixture = JSON.parse(readFileSync("scripts/qa/fixtures/figures/01-line.json", "utf8"));
const line = JSON.stringify(fixture);
const at = (needle: string) => line.indexOf(needle) + needle.length;
const running = (argsText: string): FigurePart => ({ argsText, status: { type: "running" }, toolName: "render_ui" });

async function accepted(input: unknown) {
  return (renderUiTool.execute as (input: unknown, options: unknown) => Promise<unknown>)(input, { toolCallId: "t", messages: [], context: {} });
}

test("a streaming line chart waits, then shows its frame once the head is known", () => {
  const memo = newFigureMemo();
  assert.deepEqual(figureState(running(line.slice(0, 20)), memo), { kind: "waiting" });
  const framed = figureState(running(line.slice(0, at('"kind":"line"'))), memo);
  assert.deepEqual(framed, { kind: "frame", type: "Chart", chart: "line", title: null }, `expected frame, got ${framed.kind}`);
  assert.deepEqual(figureState(running(line.slice(0, at('"columns":['))), memo), { kind: "frame", type: "Chart", chart: "line", title: "Balance over 30 years" });
});

test("after the head closes, more chunks read nothing and change nothing until the part completes", () => {
  const memo = newFigureMemo();
  const head = figureState(running(line.slice(0, at('"columns":['))), memo);
  const reads = memo.reads;
  for (let end = at('"columns":[') + 10; end < line.length; end += 10) {
    assert.deepEqual(figureState(running(line.slice(0, end)), memo), head);
  }
  assert.equal(memo.reads, reads, "the head was read again after it closed");
});

test("a chunk that cannot be read refuses the part: a duplicate key", () => {
  const state = figureState(running('{"root":"a","root":"b"'), newFigureMemo());
  assert.equal(state.kind, "refused");
  assert.match(state.kind === "refused" ? state.error : "", /duplicate key 'root'/);
});

test("arguments over 100,000 characters refuse the part at once", () => {
  const state = figureState(running(`${line.slice(0, at('"columns":['))}${"1,".repeat(50_001)}`), newFigureMemo());
  assert.equal(state.kind, "refused");
  assert.match(state.kind === "refused" ? state.error : "", /100,000 characters/);
});

test("a root that cannot name an element never shows a frame, and its refusal names a view", () => {
  const memo = newFigureMemo();
  const proto = '{"root":"constructor","elements":{"constructor":{"type":"Chart","props":{"kind":"bar","title":"Proto"},"children":[]}}}';
  for (let end = 10; end <= proto.length; end += 7) assert.deepEqual(figureState(running(proto.slice(0, end)), memo), { kind: "waiting" });
  const refusal = { ok: false, error: "elements.constructor: 'constructor' cannot name an element", raw: JSON.parse(proto) };
  const ended = figureState({ argsText: proto, status: { type: "complete" }, result: refusal, toolName: "render_ui" }, memo);
  assert.deepEqual(ended, { kind: "refused", error: refusal.error, raw: refusal.raw, type: null, title: null });
});

test("a Card root stays waiting until the spec completes", () => {
  const memo = newFigureMemo();
  const card = '{"root":"card","elements":{"card":{"type":"Card","props":{"title":"Report"},"children":["m"]},"m":{"type":"Metric"';
  assert.deepEqual(figureState(running(card), memo), { kind: "waiting" });
});

test("a complete, accepted spec is ready with the version stamped", async () => {
  const result = await accepted(fixture);
  const state = figureState({ argsText: line, status: { type: "complete" }, result, toolName: "render_ui" }, newFigureMemo());
  assert.equal(state.kind, "ready", `expected ready, got ${state.kind}`);
  if (state.kind === "ready") assert.equal((state.spec.elements.line.props as { v?: unknown }).v, 1);
});

test("each end of the run maps to one state", async () => {
  const head = line.slice(0, at('"columns":['));
  const refusedByTool = figureState({ argsText: line, status: { type: "complete" }, result: { ok: false, error: "y 'revenue' is not a column", raw: {} }, toolName: "render_ui" }, newFigureMemo());
  assert.deepEqual([refusedByTool.kind, refusedByTool.kind === "refused" && refusedByTool.error], ["refused", "y 'revenue' is not a column"]);
  const failed = figureState({ argsText: line, status: { type: "incomplete" }, result: { error: "Invalid input for tool render_ui" }, isError: true, toolName: "render_ui" }, newFigureMemo());
  assert.deepEqual([failed.kind, failed.kind === "refused" && failed.error], ["refused", "Invalid input for tool render_ui"]);
  const memo = newFigureMemo();
  figureState(running(head), memo);
  const stopped = figureState({ argsText: head, status: { type: "incomplete" }, toolName: "render_ui" }, memo);
  assert.deepEqual(stopped, { kind: "stopped", type: "Chart", title: "Balance over 30 years" });
  const settled = figureState({ argsText: head, status: { type: "incomplete" }, result: { error: "Stopped" }, isError: true, toolName: "render_ui" }, newFigureMemo());
  assert.equal(settled.kind, "stopped");
});

test("a stored result that the strict parse refuses shows refused, with the title it carries", () => {
  const raw = structuredClone(fixture);
  raw.elements.line.props.y = ["revenue"];
  const state = figureState({ argsText: "", status: { type: "complete" }, result: { ok: true, spec: raw }, toolName: "render_ui" }, newFigureMemo());
  assert.equal(state.kind, "refused");
  if (state.kind === "refused") {
    assert.match(state.error, /y 'revenue' is not a column/);
    assert.deepEqual([state.type, state.title], ["Chart", "Balance over 30 years"]);
  }
});
