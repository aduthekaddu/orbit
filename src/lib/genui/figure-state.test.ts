import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parsePartialJson } from "ai";
import { MAX_SPEC_CHARS } from "./admission";
import { figureState, newFigureMemo, type FigurePart, type FigureState } from "./figure-state";
import { renderUiTool } from "./tool";

const fixture = JSON.parse(readFileSync("scripts/qa/fixtures/figures/01-line.json", "utf8"));
const line = JSON.stringify(fixture);
const at = (needle: string) => line.indexOf(needle) + needle.length;
const running = (argsText: string): FigurePart => ({ argsText, status: { type: "running" }, toolName: "render_ui" });

async function accepted(input: unknown) {
  return (renderUiTool.execute as (input: unknown, options: unknown) => Promise<unknown>)(input, { toolCallId: "t", messages: [], context: {} });
}

/**
 * The argsText a tool card is handed while a call's raw text streams: the AI SDK decodes each prefix, where the last of
 * two equal keys wins, and assistant-ui writes the value back as JSON without its closing quotes and brackets
 * (stripClosingDelimiters in @assistant-ui/ai-sdk's convertMessage).
 */
async function clientTexts(raw: string, step: number) {
  const texts: string[] = [];
  for (let end = step; end < raw.length + step; end += step) {
    const { value } = await parsePartialJson(raw.slice(0, Math.min(end, raw.length)));
    const text = JSON.stringify(value ?? {});
    let cut = text.length;
    while (cut > 0 && '}]"'.includes(text[cut - 1])) cut -= 1;
    texts.push(text.slice(0, cut));
  }
  return texts;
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

test("text the reader cannot read stops the read; the stream itself never refuses, the run's result decides", () => {
  assert.deepEqual(figureState(running('{"root":"a","root":"b"'), newFigureMemo()), { kind: "waiting" });
  assert.deepEqual(figureState(running('{"root":"a","elements":}'), newFigureMemo()), { kind: "waiting" });
});

test("arguments over 100,000 characters stop the read: the frame stays until the result says what the tool decided", () => {
  const memo = newFigureMemo();
  const long = `${line.slice(0, at('"kind":"line"'))},"title":"${"x".repeat(MAX_SPEC_CHARS)}`;
  assert.deepEqual(figureState(running(long), memo), { kind: "frame", type: "Chart", chart: "line", title: null });
  const refusal = { ok: false, error: "spec: more than 100,000 characters", raw: {} };
  const ended = figureState({ argsText: long, status: { type: "complete" }, result: refusal, toolName: "render_ui" }, memo);
  assert.deepEqual([ended.kind, ended.kind === "refused" && ended.error], ["refused", refusal.error]);
});

test("the stream never refuses a call the tool accepts: its text passes 100,000 characters and its spec does not", async () => {
  const columns = ["a", "b", "c", "d", "e", "f", "g", "h"];
  // Elements before root, so the head stays open while the whole table streams.
  const spec = { elements: { t: { type: "Table", props: { columns, rows: Array.from({ length: 3_000 }, () => columns) }, children: [] } }, root: "t" };
  const raw = JSON.stringify(spec);
  assert.ok(raw.length > MAX_SPEC_CHARS, `the text is ${raw.length} characters`);
  const result = await accepted(spec);
  assert.equal((result as { ok?: unknown }).ok, true, "the tool accepts the call");
  const memo = newFigureMemo();
  for (const argsText of await clientTexts(raw, 2_000)) {
    const state = figureState(running(argsText), memo);
    assert.notEqual(state.kind, "refused", `refused at ${argsText.length} characters, while the tool accepts the call`);
  }
  assert.equal(figureState({ argsText: raw, status: { type: "complete" }, result, toolName: "render_ui" }, memo).kind, "ready");
});

test("a later second root moves the frame to the figure the decoded call draws", async () => {
  const parts = JSON.parse(readFileSync("scripts/qa/fixtures/figures/03-parts.json", "utf8"));
  // The model streams root a (a line chart) and its element, then a second root naming the Parts figure.
  const raw = `{"root":"a","elements":{"a":${JSON.stringify(fixture.elements.line)},"b":${JSON.stringify(parts.elements[parts.root])}},"root":"b"}`;
  const memo = newFigureMemo();
  let last: FigureState = { kind: "waiting" };
  for (const argsText of await clientTexts(raw, 40)) last = figureState(running(argsText), memo);
  assert.equal(last.kind === "frame" ? last.type : last.kind, "Parts", `the frame shows ${JSON.stringify(last)}, not the figure the call draws`);
  const decoded = JSON.parse(raw);
  const result = await accepted(decoded);
  const ended = figureState({ argsText: JSON.stringify(decoded), status: { type: "complete" }, result, toolName: "render_ui" }, memo);
  assert.equal(ended.kind === "ready" ? ended.spec.root : ended.kind, "b");
});

test("a finished call whose result is not the tool's outcome is refused, and never drawn from its arguments", () => {
  // A table over the 100,000 characters a model may send: a stored reply may hold that much, a model's call may not.
  const args = { root: "t", elements: { t: { type: "Table", props: { columns: ["a"], rows: [["x".repeat(MAX_SPEC_CHARS + 500)]] }, children: [] } } };
  const state = figureState({ argsText: JSON.stringify(args), args, status: { type: "complete" }, result: { done: true }, toolName: "render_ui" }, newFigureMemo());
  assert.equal(state.kind, "refused", `a call with no outcome drew from its arguments: ${state.kind}`);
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

test("while the head is open, a chunk reads only what arrived since the last one: 60,000 characters in 600 chunks", () => {
  // Elements before root, so the head stays open until the very end; a read from the start each time is quadratic.
  const rows = Array.from({ length: 2_800 }, (_, i) => [i, 1000 + i, 2000 + i, 3000 + i]);
  const text = JSON.stringify({ elements: { line: { ...fixture.elements.line, props: { ...fixture.elements.line.props, rows } } }, root: "line" });
  assert.ok(text.length > 60_000 && text.length < 62_000, `${text.length} characters`);
  const memo = newFigureMemo();
  const step = Math.ceil(text.length / 600);
  const started = performance.now();
  for (let end = step; end < text.length + step; end += step) figureState(running(text.slice(0, Math.min(end, text.length))), memo);
  const took = performance.now() - started;
  assert.ok(took < 500, `reading ${text.length.toLocaleString("en-US")} characters in 600 chunks took ${Math.round(took)} ms`);
});

test("text with a bad escape or a raw control character in a string never throws out of the state function", () => {
  for (const text of ['{"root":"a\\x"}', '{"\\u12":1}', '{"root":"a\nb"}']) {
    const memo = newFigureMemo();
    assert.deepEqual(figureState(running(text), memo), { kind: "waiting" }, JSON.stringify(text));
    assert.equal(memo.stopped, true, "the read stops, and the tool's result decides");
  }
});

// The diagrams and the lesson stream like a chart: a frame from the head, nothing drawn from data until the whole call
// is in, and a figure the tool accepted draws.
for (const [file, type, title] of [
  ["04-states.json", "StateMachine", "Order states"], ["05-flow.json", "Flow", "Web app architecture"], ["06-steps.json", "Steps", "Binary search for 23"], ["11-sequence.json", "Sequence", "TCP three-way handshake"],
  ["07-quiz.json", "Quiz", "Causes of World War I"], ["08-cards.json", "Flashcards", "The 10 most common Spanish verbs"], ["09-compare.json", "Compare", "Three laptops for a student who codes"], ["10-timeline.json", "Timeline", "The Apollo program"], ["12-plot.json", "Plot", "y = sin(kx) against y = sin(x)"],
] as const) {
  test(`a streaming ${type} waits, shows its frame from the head, holds it, then draws what the tool accepted`, async () => {
    const spec = JSON.parse(readFileSync(`scripts/qa/fixtures/figures/${file}`, "utf8"));
    const text = JSON.stringify(spec);
    const memo = newFigureMemo();
    const typed = text.indexOf(`"type":"${type}"`) + `"type":"${type}"`.length;
    assert.deepEqual(figureState(running(text.slice(0, typed - 3)), memo), { kind: "waiting" });
    const framed = figureState(running(text.slice(0, typed)), memo);
    assert.deepEqual(framed, { kind: "frame", type, chart: null, title: null }, `expected frame, got ${framed.kind}`);
    const titled = text.indexOf(`"title":"${title}"`) + `"title":"${title}"`.length;
    const head = figureState(running(text.slice(0, titled + 1)), memo);
    assert.deepEqual(head, { kind: "frame", type, chart: null, title });
    for (let end = titled + 40; end < text.length; end += 40) assert.deepEqual(figureState(running(text.slice(0, end)), memo), head);
    const output = await accepted(spec);
    const done = figureState({ argsText: text, status: { type: "complete" }, result: output, toolName: "render_ui" }, memo);
    assert.equal(done.kind, "ready", `expected ready, got ${done.kind}${done.kind === "refused" ? `: ${done.error}` : ""}`);
  });
}

test("a diagram the tool refuses ends as the refused line under the frame's title", async () => {
  const spec = JSON.parse(readFileSync("scripts/qa/fixtures/figures/04-states.json", "utf8"));
  spec.elements.states.props.transitions[2].to = "shipd";
  const text = JSON.stringify(spec);
  const memo = newFigureMemo();
  figureState(running(text.slice(0, text.indexOf('"initial"'))), memo);
  const output = await accepted(spec);
  const done = figureState({ argsText: text, status: { type: "complete" }, result: output, toolName: "render_ui" }, memo);
  assert.equal(done.kind, "refused", `expected refused, got ${done.kind}`);
  if (done.kind === "refused") {
    assert.equal(done.title, "Order states");
    assert.match(done.error, /Transition 3 points at 'shipd'/);
  }
});
