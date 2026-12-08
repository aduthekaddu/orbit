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
