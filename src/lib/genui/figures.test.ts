import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import type { z } from "zod";
import { FIGURES } from "./figures";
import { parseRenderSpec } from "./spec";

const read = (file: string) => JSON.parse(readFileSync(`scripts/qa/fixtures/figures/${file}`, "utf8"));
const line = read("01-line.json");
const bar = read("02-bar.json");
const parts = read("03-parts.json");
const states = read("04-states.json");
const flow = read("05-flow.json");
const steps = read("06-steps.json");
const sequence = read("11-sequence.json");
const quiz = read("07-quiz.json");
const cards = read("08-cards.json");
const compare = read("09-compare.json");
const timeline = read("10-timeline.json");
const plot = read("12-plot.json");

type Props = Record<string, unknown>;
/** A copy of a one-element fixture with its props changed. */
function edit(spec: { root: string; elements: Record<string, { props: Props }> }, change: (props: Props) => void) {
  const copy = structuredClone(spec);
  change(copy.elements[copy.root].props);
  return copy;
}

function refused(spec: unknown, message: string | RegExp, profile: "new" | "stored" = "new") {
  const result = parseRenderSpec(spec, profile);
  assert.equal(result.ok, false, `expected a refusal, got ok`);
  const error = result.ok ? "" : result.error;
  if (typeof message === "string") assert.ok(error.includes(message), `expected '${message}', got ${JSON.stringify(error)}`);
  else assert.match(error, message);
}

const fixtures = [
  ...readdirSync("scripts/qa/fixtures/figures").filter((file) => file.endsWith(".json") && file !== "14-invalid.json"),
  ...readdirSync("scripts/qa/fixtures/figures/stress").map((file) => `stress/${file}`),
];

for (const file of fixtures) {
  test(`${file} parses and is stamped with version 1`, () => {
    const spec = read(file);
    const result = parseRenderSpec(spec, "new");
    assert.equal(result.ok, true, result.ok ? "" : result.error);
    if (result.ok) assert.equal((result.spec.elements[result.spec.root].props as Props).v, 1);
  });
}

test("a version the model writes is overwritten with 1", () => {
  const result = parseRenderSpec(edit(line, (props) => { props.v = 7; }), "new");
  assert.equal(result.ok && (result.spec.elements.line.props as Props).v, 1);
});

test("a stored figure saved by a newer version is refused, not guessed", () => {
  refused(edit(line, (props) => { props.v = 2; }), "Saved by a newer version of Orbit.", "stored");
  refused(edit(bar, (props) => { props.v = 1.5; }), "Saved by a newer version of Orbit.", "stored");
  const stored = parseRenderSpec(edit(line, (props) => { props.v = 1; }), "stored");
  assert.equal(stored.ok, true);
  const unversioned = parseRenderSpec(line, "stored");
  assert.equal(unversioned.ok, true, "a figure without v reads as version 1");
});

test("the field order of each shape is the order the model reads", () => {
  const keys = (object: z.ZodObject) => Object.keys(object.shape);
  assert.equal(FIGURES.Chart.objects.length, 2, "expected a line shape and a bar shape for Chart");
  assert.equal(FIGURES.Parts.objects.length, 1, "expected one shape for Parts");
  const [lineShape, barShape] = FIGURES.Chart.objects;
  assert.deepEqual(keys(lineShape), ["kind", "title", "columns", "x", "y", "format", "scales", "caption", "rows"]);
  assert.deepEqual(keys(barShape), ["kind", "title", "columns", "x", "y", "format", "annotations", "caption", "rows"]);
  assert.deepEqual(keys(FIGURES.Parts.objects[0]), ["title", "format", "total", "groups", "items", "caption"]);
  assert.deepEqual(keys(FIGURES.StateMachine.objects[0]), ["title", "initial", "states", "transitions", "caption"]);
  assert.deepEqual(keys(FIGURES.Flow.objects[0]), ["title", "groups", "nodes", "edges", "path", "caption"]);
  assert.deepEqual(keys(FIGURES.Steps.objects[0]), ["title", "cells", "steps", "caption"]);
  assert.deepEqual(keys(FIGURES.Sequence.objects[0]), ["title", "actors", "intro", "messages", "caption"]);
  assert.deepEqual(keys(FIGURES.Quiz.objects[0]), ["title", "questions", "caption"]);
  assert.deepEqual(keys(FIGURES.Flashcards.objects[0]), ["title", "front", "back", "cards", "caption"]);
  assert.deepEqual(keys(FIGURES.Compare.objects[0]), ["title", "options", "criteria", "verdict", "caption"]);
  assert.deepEqual(keys(FIGURES.Timeline.objects[0]), ["title", "range", "kinds", "events", "caption"]);
  assert.deepEqual(keys(FIGURES.Plot.objects[0]), ["title", "x", "xTicks", "y", "functions", "params", "readout", "caption"]);
});

test("null for an optional field parses as left out", () => {
  const result = parseRenderSpec(edit(line, (props) => { props.title = null; props.caption = null; props.format = null; }), "new");
  assert.equal(result.ok, true, result.ok ? "" : result.error);
  assert.equal(parseRenderSpec(edit(parts, (props) => { props.total = null; props.groups = null; for (const item of props.items as Props[]) delete item.group; }), "new").ok, true);
});

test("a column given as a bare string, the prototype's other form, is refused", () => {
  refused(edit(line, (props) => { props.columns = ["Year", "10%", "7%", "4%"]; }), /columns/);
});

test("Chart line: each cross-field rule refuses with the prototype's message", () => {
  refused(edit(line, (props) => { props.x = "Year"; }), "x 'Year' is not a column; the columns are year, r10, r7, r4.");
  refused(edit(line, (props) => { props.y = ["r10", "rate"]; }), "y 'rate' is not a column; the columns are year, r10, r7, r4.");
  refused(edit(line, (props) => { (props.rows as unknown[][])[2] = [2, 12100]; }), "Row 3 has 2 cells; each row needs 4.");
  refused(edit(line, (props) => { (props.rows as unknown[][])[2][2] = "11,449"; }), "Row 3: 'r7' must be a number.");
  refused(edit(line, (props) => { (props.rows as unknown[][])[3][0] = 1; }), "Row 4: 'year' must be larger than in the row before.");
  refused(edit(line, (props) => { (props.rows as unknown[][])[0][3] = 0; }), "A log scale needs every value above 0.");
  // Above 0 but too small for a double to halve: the axis would have no positive end, and its tick loop would not end.
  refused(edit(line, (props) => { (props.rows as unknown[][])[0][3] = 5e-324; }), "A log scale needs every value from 1e-12 up.");
  refused(edit(line, (props) => { (props.rows as unknown[][])[0][3] = 1e-13; }), "A log scale needs every value from 1e-12 up.");
  refused(edit(line, (props) => { props.rows = [[0, 1, 2, 3]]; }), /rows/);
  refused(edit(line, (props) => { props.y = ["r10", "r10"]; }), /y/);
});

test("Chart bar: each cross-field rule refuses with the prototype's message", () => {
  refused(edit(bar, (props) => { props.y = ["sales", "quarter"]; }), "This bar chart draws one y column.");
  refused(edit(bar, (props) => { (props.rows as unknown[][])[1] = ["Q2", -5]; }), "Row 2: 'sales' must be a number of 0 or more.");
  refused(edit(bar, (props) => { (props.annotations as Props[])[1].x = "Q9"; }), "The note on 'Q9' points at no bar; the bars are Q1, Q2, Q3, Q4.");
  refused(edit(bar, (props) => { props.annotations = Array.from({ length: 5 }, () => ({ kind: "mean" })); }), /annotations/);
  refused(read("14-invalid.json"), "y 'revenue' is not a column; the columns are quarter, sales.");
});

test("Parts: each cross-field rule refuses with the prototype's message", () => {
  refused(edit(parts, (props) => { (props.items as Props[])[0].group = "saving"; }), "'Rent' points at 'saving', which is not a group. The groups are spent, saved.");
  refused(edit(parts, (props) => { (props.items as Props[])[0].value = 1400; }), "The parts add up to 3400, more than the total of 3200.");
  refused(edit(parts, (props) => { props.total = null; for (const item of props.items as Props[]) item.value = 0; }), /above 0/);
  refused(edit(parts, (props) => { props.items = [{ label: "Only", value: 1 }]; }), /items/);
  // A total that rounds to no cent has no shares to give; parts over a small total by half its size are over it.
  refused(edit(parts, (props) => { props.total = 0.004; props.items = [{ label: "A", value: 0.002 }, { label: "B", value: 0.002 }]; }), "The total must be at least 0.01.");
  refused(edit(parts, (props) => { props.total = 1; props.items = [{ label: "A", value: 0.75 }, { label: "B", value: 0.75 }]; }), "The parts add up to 1.5, more than the total of 1.");
});

test("every number is finite and bounded, and the field is named", () => {
  // JSON.parse turns 1e999 into Infinity, so a decoded spec can hold one.
  refused(JSON.parse(JSON.stringify(line).replace("10000,10000,10000]", "1e999,10000,10000]")), /rows/);
  refused(JSON.parse(JSON.stringify(line).replace("10000,10000,10000]", "-1e999,10000,10000]")), /rows/);
  refused(edit(line, (props) => { (props.rows as number[][])[5][1] = 1e13; }), /rows/);
  refused(edit(parts, (props) => { props.total = 1e13; }), /total/);
  refused(edit(bar, (props) => { (props.annotations as Props[]).push({ kind: "y", at: 2e12, label: "Far" }); }), /at/);
});

test("the diagrams and the lesson take null for an optional field as left out", () => {
  const nulled = (spec: Parameters<typeof edit>[0], fields: string[]) => edit(spec, (props) => { for (const field of fields) props[field] = null; });
  for (const [name, spec] of [["StateMachine", nulled(states, ["title", "caption"])], ["Flow", nulled(flow, ["title", "groups", "path", "caption"])], ["Steps", nulled(steps, ["title", "caption"])], ["Sequence", nulled(sequence, ["title", "intro", "caption"])]] as const) {
    if (name === "Flow") for (const node of (spec.elements.flow.props.nodes as Props[])) delete node.group;
    const result = parseRenderSpec(spec, "new");
    assert.equal(result.ok, true, `${name}: ${result.ok ? "" : result.error}`);
  }
});

test("StateMachine: each cross-field rule refuses with the prototype's message", () => {
  refused(edit(states, (props) => { (props.transitions as Props[])[2].to = "shipd"; }), "Transition 3 points at 'shipd', which is not a state. The states are cart, awaiting, paid, fulfilling, shipped, delivered, completed, expired, cancelled, refunded, return.");
  refused(edit(states, (props) => { (props.transitions as Props[])[2].from = "cartt"; }), "Transition 3 points at 'cartt', which is not a state.");
  refused(edit(states, (props) => { (props.transitions as Props[])[2].to = "paid"; }), "Transition 3 goes from 'paid' to itself.");
  refused(edit(states, (props) => { props.initial = "basket"; }), "initial points at 'basket', which is not a state.");
  refused(edit(states, (props) => { (props.states as Props[])[1].id = "cart"; }), "Two states share the id 'cart'.");
  refused(edit(states, (props) => { props.states = (props.states as Props[]).slice(0, 1); }), "A state machine needs 2 to 30 states.");
  refused(edit(states, (props) => { props.states = Array.from({ length: 31 }, (_, i) => ({ id: `s${i}`, label: `State ${i}` })); props.initial = "s0"; props.transitions = [{ from: "s0", to: "s1", event: "go" }]; }), "A state machine needs 2 to 30 states.");
  refused(edit(states, (props) => { props.transitions = []; }), "A state machine needs 1 to 60 transitions.");
  refused(edit(states, (props) => { props.transitions = Array.from({ length: 61 }, () => ({ from: "cart", to: "awaiting", event: "check out" })); }), "A state machine needs 1 to 60 transitions.");
  refused(edit(states, (props) => { (props.states as Props[])[0].kind = "start"; }), /kind/);
  refused(edit(states, (props) => { (props.states as Props[])[0].label = "x".repeat(81); }), /label/);
  refused(edit(states, (props) => { (props.transitions as Props[])[0].event = ""; }), /event/);
});

test("Flow: each cross-field rule refuses with the prototype's message", () => {
  refused(edit(flow, (props) => { props.edges = [...(props.edges as Props[]).filter((edge) => !(edge.from === "app" && edge.to === "db"))]; }), "The path goes from 'app' to 'db', but no edge joins them.");
  refused(edit(flow, (props) => { (props.path as Props).nodes = ["browser", "db"]; }), "The path goes from 'browser' to 'db', but no edge joins them.");
  refused(edit(flow, (props) => { (props.edges as Props[])[2].to = "lb"; }), "Edge 3 goes from 'lb' to itself.");
  refused(edit(flow, (props) => { (props.edges as Props[])[2].to = "apps"; }), "Edge 3 points at 'apps', which is not a node. The nodes are browser, cdn, lb, app, workers, cache, db, queue.");
  refused(edit(flow, (props) => { (props.nodes as Props[])[1].group = "edges"; }), "Node 'cdn' points at 'edges', which is not a lane. The lanes are edge, app, data.");
  refused(edit(flow, (props) => { (props.nodes as Props[])[1].id = "browser"; }), "Two nodes share the id 'browser'.");
  refused(edit(flow, (props) => { (props.groups as Props[])[1].id = "edge"; }), "Two lanes share the id 'edge'.");
  refused(edit(flow, (props) => { props.groups = [...(props.groups as Props[]), { id: "x", label: "X" }, { id: "y", label: "Y" }]; }), "A flow takes at most 4 lanes.");
  refused(edit(flow, (props) => { props.nodes = (props.nodes as Props[]).slice(0, 1); props.edges = []; props.path = null; }), "A flow needs 2 to 24 nodes.");
  refused(edit(flow, (props) => { props.edges = Array.from({ length: 61 }, () => ({ from: "browser", to: "cdn" })); }), "A flow takes at most 60 edges.");
  refused(edit(flow, (props) => { (props.path as Props).nodes = ["browser"]; }), "A path needs 2 or more nodes.");
  refused(edit(flow, (props) => { (props.path as Props).nodes = ["browser", "cdnn"]; }), "Path stop 2 points at 'cdnn', which is not a node.");
  refused(edit(flow, (props) => { (props.nodes as Props[])[3].count = 10; }), "Node 'app': count is 1 to 9.");
  refused(edit(flow, (props) => { (props.nodes as Props[])[3].count = 1.5; }), "Node 'app': count is 1 to 9.");
  refused(edit(flow, (props) => { (props.nodes as Props[])[0].label = "x".repeat(41); }), /label/);
  refused(edit(flow, (props) => { (props.nodes as Props[])[0].detail = "x".repeat(201); }), /detail/);
  refused(edit(flow, (props) => { (props.nodes as Props[])[0].kind = "router"; }), /kind/);
});

test("Steps: each cross-field rule refuses with the prototype's message", () => {
  refused(edit(steps, (props) => { props.cells = Array.from({ length: 17 }, (_, i) => i); }), "A lesson array has 2 to 16 cells.");
  refused(edit(steps, (props) => { props.cells = [1]; }), "A lesson array has 2 to 16 cells.");
  refused(edit(steps, (props) => { (props.cells as unknown[])[0] = "seventy"; }), "Each cell is a number or up to 6 characters.");
  refused(edit(steps, (props) => { (props.cells as unknown[])[0] = ""; }), "Each cell is a number or up to 6 characters.");
  // A number must fit its cell too: its text is at most 6 characters.
  refused(edit(steps, (props) => { (props.cells as unknown[])[0] = 1234567; }), "Each cell is a number or up to 6 characters.");
  refused(edit(steps, (props) => { ((props.steps as Props[])[1].pointers as Props[])[1].at = 10; }), "Step 2: pointer 'mid' must point at a cell from 0 to 9.");
  refused(edit(steps, (props) => { ((props.steps as Props[])[1].pointers as Props[])[1].at = 2.5; }), "Step 2: pointer 'mid' must point at a cell from 0 to 9.");
  refused(edit(steps, (props) => { ((props.steps as Props[])[1].pointers as Props[])[2].name = "mid"; }), "Step 2: two pointers are named 'mid'.");
  refused(edit(steps, (props) => { (props.steps as Props[])[1].window = [6, 2]; }), "Step 2: the window must be two cell indexes, low first.");
  refused(edit(steps, (props) => { (props.steps as Props[])[1].window = [0, 10]; }), "Step 2: the window must be two cell indexes, low first.");
  refused(edit(steps, (props) => { (props.steps as Props[])[4].found = 12; }), "Step 5: found must be a cell index.");
  refused(edit(steps, (props) => { props.steps = (props.steps as Props[]).slice(0, 1); }), "A lesson has 2 to 12 steps.");
  refused(edit(steps, (props) => { props.steps = Array.from({ length: 13 }, () => (props.steps as Props[])[0]); }), "A lesson has 2 to 12 steps.");
  refused(edit(steps, (props) => { (props.steps as Props[])[0].text = "x".repeat(241); }), /text/);
  refused(edit(steps, (props) => { (props.steps as Props[])[1].pointers = Array.from({ length: 5 }, (_, i) => ({ name: `p${i}`, at: i })); }), /pointers/);
  refused(edit(steps, (props) => { ((props.steps as Props[])[1].pointers as Props[])[0].name = "lowpointer"; }), /name/);
});

test("Steps: the prototype's pointers object is refused with a message that names the list form", () => {
  refused(edit(steps, (props) => { (props.steps as Props[])[0].pointers = { low: 0, high: 9 }; }), /pointers is a list/);
});

test("Sequence: each cross-field rule refuses with the prototype's message", () => {
  refused(edit(sequence, (props) => { props.actors = [...(props.actors as Props[]), { id: "c", label: "C" }, { id: "d", label: "D" }]; }), "This sequence draws 2 or 3 actors.");
  refused(edit(sequence, (props) => { props.actors = (props.actors as Props[]).slice(0, 1); }), "This sequence draws 2 or 3 actors.");
  refused(edit(sequence, (props) => { (props.messages as Props[])[1].to = "server"; }), "Message 2 goes from 'server' to itself.");
  refused(edit(sequence, (props) => { (props.messages as Props[])[1].from = "clients"; }), "Message 2 points at 'clients', which is not an actor. The actors are client, server.");
  refused(edit(sequence, (props) => { ((props.messages as Props[])[0].states as Props[])[0].actor = "proxy"; }), "Message 1 states points at 'proxy', which is not an actor. The actors are client, server.");
  refused(edit(sequence, (props) => { ((props.messages as Props[])[0].states as Props[])[1].actor = "client"; }), "Message 1 gives 'client' two states.");
  refused(edit(sequence, (props) => { (props.actors as Props[])[1].id = "client"; }), "Two actors share the id 'client'.");
  refused(edit(sequence, (props) => { props.messages = []; }), "A sequence has 1 to 12 messages.");
  refused(edit(sequence, (props) => { props.messages = Array.from({ length: 13 }, () => (props.messages as Props[])[0]); }), "A sequence has 1 to 12 messages.");
  refused(edit(sequence, (props) => { (props.messages as Props[])[0].label = "x".repeat(25); }), /label/);
  refused(edit(sequence, (props) => { (props.messages as Props[])[0].values = "x".repeat(61); }), /values/);
  refused(edit(sequence, (props) => { (props.messages as Props[])[0].say = "x".repeat(241); }), /say/);
  refused(edit(sequence, (props) => { props.intro = "x".repeat(241); }), /intro/);
  refused(edit(sequence, (props) => { (props.actors as Props[])[0].state = "x".repeat(25); }), /state/);
});

test("Sequence: the prototype's states object is refused with a message that names the list form", () => {
  refused(edit(sequence, (props) => { (props.messages as Props[])[0].states = { client: "SYN-SENT", server: "SYN-RCVD" }; }), /states is a list/);
});

test("every number in the diagrams and the lesson is finite and bounded, and the field is named", () => {
  refused(JSON.parse(JSON.stringify(steps).replace("[2,5,8,", "[1e999,5,8,")), /cells/);
  refused(edit(steps, (props) => { ((props.steps as Props[])[0].pointers as Props[])[0].at = Number.NaN; }), /pointer|at/);
  refused(edit(steps, (props) => { (props.steps as Props[])[4].found = Number.POSITIVE_INFINITY; }), /found/);
  refused(edit(flow, (props) => { (props.nodes as Props[])[3].count = Number.POSITIVE_INFINITY; }), /count/);
});

test("a refusal repeats at most 40 characters of a name the model wrote", () => {
  const long = "n".repeat(90_000);
  const cut = `'${"n".repeat(40)}…'`;
  const cases: [string, unknown][] = [
    ["a pointer's name", edit(steps, (props) => { (props.steps as Props[])[0].pointers = [{ name: long, at: 99 }]; })],
    ["an edge's end", edit(flow, (props) => { (props.edges as Props[])[0].from = long; })],
    ["a transition's end", edit(states, (props) => { (props.transitions as Props[])[0].to = long; })],
    ["a message's actor", edit(sequence, (props) => { (props.messages as Props[])[0].from = long; })],
    ["a chart's x", edit(line, (props) => { props.x = long; })],
    ["an item's group", edit(parts, (props) => { (props.items as Props[])[0].group = long; })],
    ["the root", { root: long, elements: {} }],
  ];
  for (const [what, spec] of cases) {
    const result = parseRenderSpec(spec, "new");
    const error = result.ok ? "" : result.error;
    assert.ok(!result.ok && error.length < 600 && error.includes(cut), `${what}: a refusal of ${error.length} characters${error.includes(cut) ? "" : " that does not quote the name's first 40 characters"}: ${error.slice(0, 120)}`);
  }
});

test("the lessons, the comparison, the timeline and the plot take null for an optional field as left out", () => {
  const nulled = (spec: Parameters<typeof edit>[0], fields: string[]) => edit(spec, (props) => { for (const field of fields) props[field] = null; });
  for (const [name, spec] of [
    ["Quiz", nulled(quiz, ["title", "caption"])],
    ["Flashcards", nulled(cards, ["title", "front", "back", "caption"])],
    ["Compare", nulled(compare, ["title", "verdict", "caption"])],
    ["Timeline", nulled(timeline, ["title", "caption"])],
    ["Plot", nulled(plot, ["title", "xTicks", "y", "params", "readout", "caption"])],
  ] as const) {
    if (name === "Timeline") for (const event of spec.elements.timeline.props.events as Props[]) delete event.kind;
    if (name === "Timeline") spec.elements.timeline.props.kinds = null;
    if (name === "Plot") (spec.elements.plot.props.functions as Props[])[1].expr = "sin(2*x)";
    const result = parseRenderSpec(spec, "new");
    assert.equal(result.ok, true, `${name}: ${result.ok ? "" : result.error}`);
  }
});

test("Quiz: a caption parses, and each rule refuses with the prototype's message", () => {
  assert.equal(parseRenderSpec(edit(quiz, (props) => { props.caption = "Five questions on 1914"; }), "new").ok, true, "a quiz with a caption parses");
  refused(edit(quiz, (props) => { (props.questions as Props[])[1].choices = ["A", "B", "C", "D"]; (props.questions as Props[])[1].answer = 4; }), "Question 2: answer must be the index of a choice, 0 to 3.");
  refused(edit(quiz, (props) => { (props.questions as Props[])[1].answer = 1.5; }), "Question 2: answer must be the index of a choice, 0 to 3.");
  refused(edit(quiz, (props) => { (props.questions as Props[])[0].answer = -1; }), "Question 1: answer must be the index of a choice, 0 to 3.");
  refused(edit(quiz, (props) => { props.questions = []; }), "A quiz has 1 to 10 questions.");
  refused(edit(quiz, (props) => { props.questions = Array.from({ length: 11 }, () => (props.questions as Props[])[0]); }), "A quiz has 1 to 10 questions.");
  refused(edit(quiz, (props) => { (props.questions as Props[])[2].choices = ["Only"]; }), "A question has 2 to 6 choices.");
  refused(edit(quiz, (props) => { (props.questions as Props[])[2].choices = Array.from({ length: 7 }, (_, i) => `Choice ${i}`); }), "A question has 2 to 6 choices.");
  refused(edit(quiz, (props) => { (props.questions as Props[])[0].prompt = "x".repeat(301); }), /prompt/);
  refused(edit(quiz, (props) => { ((props.questions as Props[])[0].choices as string[])[0] = "x".repeat(161); }), /choices/);
  refused(edit(quiz, (props) => { ((props.questions as Props[])[0].choices as string[])[0] = ""; }), /choices/);
  refused(edit(quiz, (props) => { (props.questions as Props[])[0].explain = "x".repeat(301); }), /explain/);
  refused(edit(quiz, (props) => { delete (props.questions as Props[])[0].explain; }), /explain/);
});

test("Flashcards: a card's note is dropped, and each rule refuses with the prototype's message", () => {
  const noted = parseRenderSpec(edit(cards, (props) => { (props.cards as Props[])[0].note = "An old field the prototype dropped."; }), "new");
  assert.equal(noted.ok, true, noted.ok ? "" : noted.error);
  if (noted.ok) assert.equal("note" in ((noted.spec.elements.cards.props as Props).cards as Props[])[0], false, "the note is kept");
  refused(edit(cards, (props) => { props.cards = []; }), "A deck has 1 to 40 cards.");
  refused(edit(cards, (props) => { props.cards = Array.from({ length: 41 }, () => (props.cards as Props[])[0]); }), "A deck has 1 to 40 cards.");
  refused(edit(cards, (props) => { (props.cards as Props[])[0].front = "x".repeat(61); }), /front/);
  refused(edit(cards, (props) => { (props.cards as Props[])[0].back = "x".repeat(81); }), /back/);
  refused(edit(cards, (props) => { (props.cards as Props[])[0].example = "x".repeat(141); }), /example/);
  refused(edit(cards, (props) => { props.front = "x".repeat(81); }), /front/);
});

test("Compare: each rule refuses with the prototype's message", () => {
  refused(edit(compare, (props) => { (props.criteria as Props[])[0].values = ["$999", "$1,149"]; }), "'Price' has 2 values; it needs one per option (3).");
  refused(edit(compare, (props) => { (props.verdict as Props).option = "mac"; }), "The verdict points at 'mac', which is not an option. The options are air, xps, fw.");
  refused(edit(compare, (props) => { (props.criteria as Props[])[1].best = "framework"; }), "'RAM upgrade' points at 'framework', which is not an option. The options are air, xps, fw.");
  refused(edit(compare, (props) => { (props.options as Props[])[1].id = "air"; }), "Two options share the id 'air'.");
  refused(edit(compare, (props) => { props.options = (props.options as Props[]).slice(0, 1); }), "Compare takes 2 to 5 options.");
  refused(edit(compare, (props) => { props.options = Array.from({ length: 6 }, (_, i) => ({ id: `o${i}`, name: `Option ${i}` })); }), "Compare takes 2 to 5 options.");
  refused(edit(compare, (props) => { props.criteria = []; }), "Compare takes 1 to 12 criteria.");
  refused(edit(compare, (props) => { props.criteria = Array.from({ length: 13 }, () => (props.criteria as Props[])[0]); }), "Compare takes 1 to 12 criteria.");
  refused(edit(compare, (props) => { ((props.criteria as Props[])[0].values as unknown[])[0] = "x".repeat(81); }), /values/);
  refused(edit(compare, (props) => { ((props.criteria as Props[])[0].values as unknown[])[0] = ""; }), /values/);
  refused(edit(compare, (props) => { (props.options as Props[])[0].name = "x".repeat(41); }), /name/);
  refused(edit(compare, (props) => { (props.criteria as Props[])[0].label = "x".repeat(41); }), /label/);
  refused(edit(compare, (props) => { (props.verdict as Props).reason = "x".repeat(201); }), /reason/);
  // A list as long as an option row is charged before its entries are read, so a long one fails on its length.
  refused(edit(compare, (props) => { (props.criteria as Props[])[0].values = Array.from({ length: 9 }, () => "x"); }), /values/);
});

test("Timeline: each rule refuses with the prototype's message, and a date is a real day", () => {
  refused(edit(timeline, (props) => { (props.events as Props[])[7].date = "1973-01-05"; }), "Event 8 (1973-01-05) falls outside the range 1961 to 1972.");
  refused(edit(timeline, (props) => { (props.events as Props[])[3].date = "1969-7-20"; }), "Event 4 has a date '1969-7-20' that is not YYYY, YYYY-MM or YYYY-MM-DD.");
  refused(edit(timeline, (props) => { (props.events as Props[])[3].date = "2025-13-01"; }), "Event 4 has a date '2025-13-01' that is not a real date.");
  refused(edit(timeline, (props) => { (props.events as Props[])[3].date = "1969-02-29"; }), "Event 4 has a date '1969-02-29' that is not a real date.");
  refused(edit(timeline, (props) => { (props.events as Props[])[1].kind = "setbck"; }), "Event 2 has kind 'setbck'; the kinds are landing, setback.");
  refused(edit(timeline, (props) => { props.range = ["1972", "1961"]; }), "The range runs from its first date to its second, so the first comes first.");
  refused(edit(timeline, (props) => { props.range = ["1961", "19720"]; }), 'A timeline needs a range of two dates, such as ["1961", "1973"].');
  refused(edit(timeline, (props) => { props.range = ["1961"]; }), /range/);
  refused(edit(timeline, (props) => { (props.kinds as Props[])[1].id = "landing"; }), "Two kinds share the id 'landing'.");
  refused(edit(timeline, (props) => { props.kinds = [...(props.kinds as Props[]), { id: "a", label: "A" }, { id: "b", label: "B" }]; }), "A timeline takes at most 3 kinds.");
  refused(edit(timeline, (props) => { props.events = []; }), "A timeline needs 1 to 40 events.");
  refused(edit(timeline, (props) => { props.events = Array.from({ length: 41 }, () => (props.events as Props[])[0]); }), "A timeline needs 1 to 40 events.");
  refused(edit(timeline, (props) => { (props.events as Props[])[0].title = "x".repeat(61); }), /title/);
  refused(edit(timeline, (props) => { (props.events as Props[])[0].detail = "x".repeat(201); }), /detail/);
  // A whole year holds its last day, and events need not come in order.
  const lastDay = parseRenderSpec(edit(timeline, (props) => { (props.events as Props[])[0].date = "1972-12-31"; }), "new");
  assert.equal(lastDay.ok, true, lastDay.ok ? "" : lastDay.error);
});

test("Plot: each rule refuses with its field named, and an expression is refused with the prototype's message", () => {
  const param = (change: Props) => edit(plot, (props) => { Object.assign((props.params as Props[])[0], change); });
  refused(param({ name: "e" }), "A slider cannot be named 'e': x, e, pi and the function names are taken.");
  refused(param({ name: "x" }), "A slider cannot be named 'x': x, e, pi and the function names are taken.");
  refused(param({ name: "pi" }), "A slider cannot be named 'pi'");
  refused(param({ name: "sin" }), "A slider cannot be named 'sin'");
  refused(param({ name: "k2" }), /name/);
  refused(edit(plot, (props) => { props.params = [...(props.params as Props[]), { name: "k", min: 0, max: 1, value: 0.5 }]; }), "Two sliders are named 'k'.");
  refused(param({ min: 4, max: 0.5 }), "Slider 'k' needs min below max, and value between them.");
  refused(param({ value: 5 }), "Slider 'k' needs min below max, and value between them.");
  refused(param({ step: 0.0001 }), "Slider 'k' needs a step of at least 0.00035, so it has at most 10,000 stops.");
  refused(param({ step: 0 }), /step/);
  refused(edit(plot, (props) => { props.x = [6.283185307, 0]; }), "x is a range of two numbers, low first.");
  refused(edit(plot, (props) => { props.y = [1.2, -1.2]; }), "y is a range of two numbers, low first.");
  refused(edit(plot, (props) => { props.x = [0, 1e7]; }), /x/);
  refused(param({ max: 2e6 }), /max/);
  refused(edit(plot, (props) => { props.params = [{ name: "k", min: -900000, max: 900000, value: 0 }]; }), "Slider 'k' spans more than 1,000,000.");
  refused(edit(plot, (props) => { (props.functions as Props[])[1].expr = "foo(x)"; }), "'foo' in 'foo(x)' is not a known function or parameter.");
  refused(edit(plot, (props) => { (props.functions as Props[])[1].expr = "sin(k*x"; }), "The expression 'sin(k*x' is missing a ')'.");
  refused(edit(plot, (props) => { (props.functions as Props[])[1].expr = "x".repeat(121); }), /expr/);
  refused(edit(plot, (props) => { (props.functions as Props[])[1].expr = "1234567890123*x"; }), "The number '1234567890123' in '1234567890123*x' is longer than 12 characters.");
  refused(edit(plot, (props) => { (props.readout as Props).expr = "2*pi/q"; }), "'q' in '2*pi/q' is not a known function or parameter.");
  refused(edit(plot, (props) => { props.functions = []; }), "A plot draws 1 to 3 functions.");
  refused(edit(plot, (props) => { props.functions = Array.from({ length: 4 }, () => ({ expr: "x" })); }), "A plot draws 1 to 3 functions.");
  refused(edit(plot, (props) => { props.params = Array.from({ length: 5 }, (_, i) => ({ name: `p${"abcde"[i]}`, min: 0, max: 1, value: 0 })); }), "A plot takes at most 4 sliders.");
  refused(edit(plot, (props) => { props.xTicks = "degrees"; }), /xTicks/);
});

test("every number in the lessons, the comparison, the timeline and the plot is finite and bounded, and the field is named", () => {
  refused(JSON.parse(JSON.stringify(edit(compare, (props) => { ((props.criteria as Props[])[0].values as unknown[])[0] = 999; })).replace(":[999,", ":[1e999,")), /values/);
  refused(edit(compare, (props) => { ((props.criteria as Props[])[0].values as unknown[])[0] = 1e13; }), /values/);
  refused(edit(quiz, (props) => { (props.questions as Props[])[0].answer = Number.NaN; }), /answer/);
  refused(edit(plot, (props) => { (props.params as Props[])[0].value = Number.POSITIVE_INFINITY; }), /value/);
  refused(edit(plot, (props) => { props.y = [-1e7, 1]; }), /y/);
});

test("a refusal in the new figures repeats at most 40 characters of a name the model wrote", () => {
  const long = "n".repeat(90_000);
  const cut = `'${"n".repeat(40)}…'`;
  const cases: [string, unknown][] = [
    ["a verdict's option", edit(compare, (props) => { (props.verdict as Props).option = long; })],
    ["a criterion's best", edit(compare, (props) => { (props.criteria as Props[])[0].best = long; })],
    ["an event's kind", edit(timeline, (props) => { (props.events as Props[])[0].kind = long; })],
    ["an event's date", edit(timeline, (props) => { (props.events as Props[])[0].date = long; })],
    ["a function", edit(plot, (props) => { (props.functions as Props[])[0].expr = long; })],
  ];
  for (const [what, spec] of cases) {
    const result = parseRenderSpec(spec, "new");
    const error = result.ok ? "" : result.error;
    assert.ok(!result.ok && error.length < 600, `${what}: a refusal of ${error.length} characters: ${error.slice(0, 120)}`);
    assert.ok(!error.includes("n".repeat(41)), `${what}: the refusal repeats more than 40 characters of the name`);
    if (what !== "an event's date" && what !== "a function") assert.ok(error.includes(cut), `${what}: the refusal does not quote the name's first 40 characters: ${error.slice(0, 120)}`);
  }
});
