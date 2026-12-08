import { z } from "zod";
import { amount, caption, cell, type FigureDef, format, id, label, listed, MIN_LOG, optional, pick, publicFormat, quoted } from "./common";

// Chart: a line chart (series over a rising x) or a bar chart (one series over categories). The shapes, limits and
// messages are the prototype's (proto/figures/shapes.md, js/line.js, js/bar.js), with the plan's corrections: columns
// are objects, x rises, at most 4 annotations, every number finite and bounded.

const columns = () => z.array(z.object({ key: id(), label: label() }), { error: "A chart needs 2 to 8 columns." }).min(2, { error: "A chart needs 2 to 8 columns." }).max(8, { error: "A chart needs 2 to 8 columns." });

const lineRows = <T extends z.ZodType>(item: T) => z.array(z.array(item).max(8)).min(2, { error: "A line chart needs 2 to 500 rows." }).max(500, { error: "A line chart needs 2 to 500 rows." });

/** A line chart as the model reads it: every cell is a number. */
export const lineProps = z.object({
  kind: z.literal("line"),
  title: optional(label()),
  columns: columns(),
  x: id(),
  y: z.array(id()).min(1, { error: "A line chart draws 1 to 4 y columns." }).max(4, { error: "A line chart draws 1 to 4 y columns." }),
  format: format(),
  scales: optional(z.array(z.enum(["linear", "log"])).min(1).max(2)),
  caption: caption(),
  rows: lineRows(amount()),
});

/** The strict parse takes any cell, so a cell that is not a number gets the prototype's message, naming its row and column. */
const lineCells = lineProps.extend({ rows: lineRows(cell()) });

const annotation = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("mean"), label: optional(label()) }),
  z.object({ kind: z.literal("point"), x: cell(), label: label() }),
  z.object({ kind: z.literal("y"), at: amount(), label: label() }),
]);

export const barProps = z.object({
  kind: z.literal("bar"),
  title: optional(label()),
  columns: columns(),
  x: id(),
  y: z.array(id()).min(1, { error: "This bar chart draws one y column." }).max(1, { error: "This bar chart draws one y column." }),
  format: format(),
  annotations: optional(z.array(annotation).max(4)),
  caption: caption(),
  rows: z.array(z.array(cell()).max(8)).min(1, { error: "A bar chart needs 1 to 24 rows." }).max(24, { error: "A bar chart needs 1 to 24 rows." }),
});

type LineProps = z.infer<typeof lineCells>;
type BarProps = z.infer<typeof barProps>;
export type ChartProps = LineProps | BarProps;

function check(props: ChartProps, ctx: z.RefinementCtx) {
  const fail = (message: string, path: (string | number)[]) => ctx.addIssue({ code: "custom", message, path });
  const keys = props.columns.map((column) => column.key);
  const seen = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) fail(`Two columns share the key ${quoted(key)}.`, ["columns"]);
    seen.add(key);
  }
  if (!keys.includes(props.x)) fail(`x ${quoted(props.x)} is not a column; the columns are ${listed(keys)}.`, ["x"]);
  for (const key of props.y) if (!keys.includes(key)) fail(`y ${quoted(key)} is not a column; the columns are ${listed(keys)}.`, ["y"]);
  if (new Set(props.y).size !== props.y.length) fail("Each y column is named once.", ["y"]);
  if (!keys.includes(props.x) || props.y.some((key) => !keys.includes(key))) return;
  const xi = keys.indexOf(props.x);
  const yi = props.y.map((key) => keys.indexOf(key));
  for (const [n, row] of props.rows.entries()) {
    if (row.length !== keys.length) {
      fail(`Row ${n + 1} has ${row.length} cells; each row needs ${keys.length}.`, ["rows", n]);
      return;
    }
  }
  if (props.kind === "line") {
    for (const [n, row] of props.rows.entries()) {
      for (const [i, value] of row.entries()) if (typeof value !== "number") return fail(`Row ${n + 1}: ${quoted(keys[i])} must be a number.`, ["rows", n, i]);
      if (n > 0 && (row[xi] as number) <= (props.rows[n - 1][xi] as number)) return fail(`Row ${n + 1}: ${quoted(props.x)} must be larger than in the row before.`, ["rows", n, xi]);
    }
    const scales = props.scales ?? ["linear"];
    if (new Set(scales).size !== scales.length) fail("Each scale is named once.", ["scales"]);
    if (scales.includes("log")) {
      const values = props.rows.flatMap((row) => yi.map((i) => row[i] as number));
      if (values.some((value) => value <= 0)) fail("A log scale needs every value above 0.", ["scales"]);
      else if (values.some((value) => value < MIN_LOG)) fail("A log scale needs every value from 1e-12 up.", ["scales"]);
    }
    return;
  }
  const yKey = props.y[0];
  const bars: string[] = [];
  for (const [n, row] of props.rows.entries()) {
    const name = String(row[xi]);
    if (name.length === 0 || name.length > 80) fail(`Row ${n + 1} needs a label in ${quoted(props.x)}.`, ["rows", n, xi]);
    const value = row[yi[0]];
    if (typeof value !== "number" || value < 0) fail(`Row ${n + 1}: ${quoted(yKey)} must be a number of 0 or more.`, ["rows", n, yi[0]]);
    bars.push(name);
  }
  for (const [n, note] of (props.annotations ?? []).entries()) {
    if (note.kind === "point" && !bars.includes(String(note.x))) fail(`The note on ${quoted(note.x)} points at no bar; the bars are ${listed(bars)}.`, ["annotations", n, "x"]);
  }
}

const schema = z.discriminatedUnion("kind", [lineCells, barProps]).superRefine(check);

/** The public copy: each listed field, each nested item rebuilt from its own fields. */
function publicProps(props: Record<string, unknown>) {
  const out = pick(props, ["kind", "title", "x", "caption", "v"]);
  if (Array.isArray(props.columns)) out.columns = props.columns.map((column: { key: string; label: string }) => ({ key: column.key, label: column.label }));
  if (Array.isArray(props.y)) out.y = props.y.map(String);
  if (props.format !== undefined) out.format = publicFormat(props.format);
  if (Array.isArray(props.scales)) out.scales = props.scales.map(String);
  else if (props.scales === null) out.scales = null;
  if (Array.isArray(props.annotations)) {
    out.annotations = props.annotations.map((note: Record<string, unknown>) => pick(note, note.kind === "mean" ? ["kind", "label"] : note.kind === "point" ? ["kind", "x", "label"] : ["kind", "at", "label"]));
  } else if (props.annotations === null) out.annotations = null;
  if (Array.isArray(props.rows)) out.rows = props.rows.map((row: unknown[]) => row.map((value) => (typeof value === "number" || typeof value === "string" ? value : null)));
  return out;
}

export const chart: FigureDef = {
  objects: [lineProps, barProps],
  schema: schema as z.ZodType<Record<string, unknown>>,
  noun: "chart",
  artifactNouns: ["chart"],
  decision: "Use Chart kind line for up to four series of numbers along an x that is a number and rises from row to row, such as a year; every cell of a line chart is a number. Use kind bar for a few categories side by side, with one series.",
  examples: [
    { root: "growth", elements: { growth: { type: "Chart", props: {
      kind: "line", title: "Savings at 5%", columns: [{ key: "year", label: "Year" }, { key: "balance", label: "Balance" }], x: "year", y: ["balance"],
      format: { kind: "currency", currency: "USD" }, rows: [[0, 1000], [1, 1050], [2, 1102.5]],
    }, children: [] } } },
    { root: "sales", elements: { sales: { type: "Chart", props: {
      kind: "bar", title: "Sales by quarter", columns: [{ key: "quarter", label: "Quarter" }, { key: "sales", label: "Sales" }], x: "quarter", y: ["sales"],
      format: { kind: "currency", currency: "USD", compact: true }, annotations: [{ kind: "mean" }], rows: [["Q1", 120000], ["Q2", 98000]],
    }, children: [] } } },
  ],
  actions: (props) => (props.kind === "line" ? ["expand", "data", "copy-image"] : ["data", "copy-image"]),
  PUBLIC_FIELDS: ["kind", "title", "columns", "x", "y", "format", "scales", "annotations", "caption", "rows"],
  publicProps,
};
