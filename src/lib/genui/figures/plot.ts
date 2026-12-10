import { z } from "zod";
import { FORBIDDEN_KEYS } from "../admission";
import { parsePlotExpr, RESERVED_NAMES } from "../plot-expr";
import { caption, type FigureDef, label, optional, pick, quoted } from "./common";

// Plot: functions of x with sliders for their parameters (proto/figures/shapes.md 12, js/plot.js), with the plan's
// corrections: a slider's name is checked, an expression is a bounded tree (plot-expr.ts), and every bound is finite and
// at most 1e6 either side.

/** Plot bounds, slider ends and values: at most 1e6 either side, so a slider's arithmetic stays exact. */
export const PLOT_BOUND = 1e6;
/** The most stops a slider has: its step is at least a ten-thousandth of its range. */
const MAX_STOPS = 10_000;
const bound = () => z.number().min(-PLOT_BOUND).max(PLOT_BOUND);
const pair = () => z.array(bound()).length(2);
const expr = () => z.string().min(1).max(120);

export const plotProps = z.object({
  title: optional(label()),
  x: pair(),
  xTicks: optional(z.enum(["pi"])),
  y: optional(pair()),
  functions: z.array(z.object({ expr: expr(), label: optional(label()) })).min(1, { error: "A plot draws 1 to 3 functions." }).max(3, { error: "A plot draws 1 to 3 functions." }),
  params: optional(z.array(z.object({
    name: z.string().min(1).max(12).regex(/^[A-Za-z_]+$/),
    label: optional(label()),
    min: bound(),
    max: bound(),
    step: optional(z.number().gt(0).max(PLOT_BOUND)),
    value: bound(),
  })).max(4, { error: "A plot takes at most 4 sliders." })),
  readout: optional(z.object({ label: label(), expr: expr() })),
  caption: caption(),
});

type PlotProps = z.infer<typeof plotProps>;

/** A number as a message prints it: up to six significant digits, with no trailing zeros. */
const short = (value: number) => String(Number(value.toPrecision(6)));

function check(props: PlotProps, ctx: z.RefinementCtx) {
  const fail = (message: string, path: (string | number)[]) => ctx.addIssue({ code: "custom", message, path });
  if (props.x.length === 2 && !(props.x[0] < props.x[1])) fail("x is a range of two numbers, low first.", ["x"]);
  if (props.y && props.y.length === 2 && !(props.y[0] < props.y[1])) fail("y is a range of two numbers, low first.", ["y"]);
  const names: string[] = [];
  for (const [n, param] of (props.params ?? []).entries()) {
    const where = `Slider ${quoted(param.name)}`;
    if (RESERVED_NAMES.has(param.name) || FORBIDDEN_KEYS.has(param.name)) fail(`A slider cannot be named ${quoted(param.name)}: x, e, pi and the function names are taken.`, ["params", n, "name"]);
    else if (names.includes(param.name)) fail(`Two sliders are named ${quoted(param.name)}.`, ["params", n, "name"]);
    else names.push(param.name);
    if (!(param.min < param.max && param.value >= param.min && param.value <= param.max)) fail(`${where} needs min below max, and value between them.`, ["params", n]);
    else if (param.max - param.min > PLOT_BOUND) fail(`${where} spans more than 1,000,000.`, ["params", n]);
    else if (param.step != null && param.step < (param.max - param.min) / MAX_STOPS) fail(`${where} needs a step of at least ${short((param.max - param.min) / MAX_STOPS)}, so it has at most 10,000 stops.`, ["params", n, "step"]);
  }
  for (const [n, fn] of props.functions.entries()) {
    const parsed = parsePlotExpr(fn.expr, names);
    if (!parsed.ok) fail(parsed.error, ["functions", n, "expr"]);
  }
  if (props.readout) {
    const parsed = parsePlotExpr(props.readout.expr, names);
    if (!parsed.ok) fail(parsed.error, ["readout", "expr"]);
  }
}

function publicProps(props: Record<string, unknown>) {
  const out = pick(props, ["title", "xTicks", "caption", "v"]);
  for (const key of ["x", "y"] as const) {
    if (Array.isArray(props[key])) out[key] = (props[key] as unknown[]).map(Number);
    else if (props[key] === null) out[key] = null;
  }
  if (Array.isArray(props.functions)) out.functions = props.functions.map((fn: Record<string, unknown>) => pick(fn, ["expr", "label"]));
  if (Array.isArray(props.params)) out.params = props.params.map((param: Record<string, unknown>) => pick(param, ["name", "label", "min", "max", "step", "value"]));
  else if (props.params === null) out.params = null;
  if (props.readout && typeof props.readout === "object") out.readout = pick(props.readout as Record<string, unknown>, ["label", "expr"]);
  else if (props.readout === null) out.readout = null;
  return out;
}

export const plot: FigureDef = {
  objects: [plotProps],
  schema: plotProps.superRefine(check) as z.ZodType<Record<string, unknown>>,
  noun: "plot",
  artifactNouns: ["function plot"],
  decision: "Use Plot for up to 3 functions of x and 4 sliders, using numbers, x, slider names, + - * / ^ (write 2*x, not 2x), sin cos tan sqrt abs exp ln log, pi and e.",
  examples: [
    { root: "p", elements: { p: { type: "Plot", props: { x: [0, 6.28], xTicks: "pi", functions: [{ expr: "sin(k*x)" }], params: [{ name: "k", min: 1, max: 4, value: 2 }] }, children: [] } } },
  ],
  actions: () => ["data", "copy-image"],
  PUBLIC_FIELDS: ["title", "x", "xTicks", "y", "functions", "params", "readout", "caption"],
  publicProps,
};
