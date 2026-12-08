// Plot expressions (docs/slices/25.md, "Plot expressions, stated exactly"): parsed into a tree of five node kinds and
// evaluated by a bounded walk. Scaffold for slice 25c: it parses nothing yet.

export const PLOT_FUNCTIONS = ["sin", "cos", "tan", "sqrt", "abs", "exp", "ln", "log"] as const;
export type PlotFunction = (typeof PLOT_FUNCTIONS)[number];

export type PlotNode =
  | { kind: "num"; value: number }
  | { kind: "var"; name: string }
  | { kind: "neg"; arg: PlotNode }
  | { kind: "bin"; op: "+" | "-" | "*" | "/" | "^"; left: PlotNode; right: PlotNode }
  | { kind: "call"; fn: PlotFunction; arg: PlotNode };

/** A parse: the tree, or the prototype's message and the character the reading stopped at, from 0. */
export type PlotParse = { ok: true; tree: PlotNode } | { ok: false; error: string; at: number };

/** How often a curve is sampled across its x range each time it draws, as the prototype draws it. */
export const PLOT_SAMPLES = 360;

export function parsePlotExpr(_source: string, _names: readonly string[]): PlotParse {
  return { ok: false, error: "", at: 0 };
}

export function evalPlot(_tree: PlotNode, _vars: Readonly<Record<string, number>>): number {
  return Number.NaN;
}

/** The curve's points across [x0, x1], in pieces: a sample that is not finite, or a jump over twice `span`, ends one. */
export function samplePlot(_tree: PlotNode, _vars: Readonly<Record<string, number>>, _x: readonly [number, number], _span: number, _samples = PLOT_SAMPLES): { x: number; y: number }[][] {
  return [];
}
