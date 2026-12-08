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
