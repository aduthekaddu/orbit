import { quoted } from "./quote";

// Plot expressions (docs/slices/25.md, "Plot expressions, stated exactly"): a small recursive-descent parser over a fixed
// token set builds a tree of five node kinds, and a bounded walk evaluates it. Nothing is ever run as code: names are
// looked up in fixed tables, never on an object, so `constructor` or `__proto__` is an unknown name like any other.

export const PLOT_FUNCTIONS = ["sin", "cos", "tan", "sqrt", "abs", "exp", "ln", "log"] as const;
export type PlotFunction = (typeof PLOT_FUNCTIONS)[number];

export type PlotNode =
  | { kind: "number"; value: number }
  | { kind: "var"; name: string }
  | { kind: "neg"; arg: PlotNode }
  | { kind: "bin"; op: "+" | "-" | "*" | "/" | "^"; left: PlotNode; right: PlotNode }
  | { kind: "call"; fn: PlotFunction; arg: PlotNode };

/** A parse: the tree, or the prototype's message and the character the reading stopped at, from 0. */
export type PlotParse = { ok: true; tree: PlotNode } | { ok: false; error: string; at: number };

/** How often a curve is sampled across its x range each time it draws, as the prototype draws it. */
export const PLOT_SAMPLES = 360;
export const MAX_EXPR_CHARS = 120;
const MAX_TOKENS = 120;
/** Every parenthesis, every unary minus and every `^` on the right counts one level. */
const MAX_DEPTH = 16;
const MAX_LITERAL_CHARS = 12;
const MAX_LITERAL = 1e6;
/** Operands in one chain of `^`: 2^2^2^2 is the longest. */
const MAX_POWER_CHAIN = 4;
/** A power whose exponent is larger than this, either side of 0, is not drawn. */
const MAX_EXPONENT = 64;

const FUNCTIONS: ReadonlyMap<string, (value: number) => number> = new Map<PlotFunction, (value: number) => number>([
  ["sin", Math.sin], ["cos", Math.cos], ["tan", Math.tan], ["sqrt", Math.sqrt], ["abs", Math.abs], ["exp", Math.exp], ["ln", Math.log], ["log", Math.log10],
]);
const CONSTANTS: ReadonlyMap<string, number> = new Map([["pi", Math.PI], ["e", Math.E]]);
/** Names a slider cannot take: x, the constants and the functions. */
export const RESERVED_NAMES: ReadonlySet<string> = new Set(["x", ...CONSTANTS.keys(), ...FUNCTIONS.keys()]);

type Token = { kind: "number" | "name" | "op"; text: string; at: number };

class ParseError {
  constructor(readonly message: string, readonly at: number) {}
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const said = quoted(source);
  let at = 0;
  while (at < source.length) {
    const char = source[at];
    if (char === " " || char === "\t") {
      at++;
      continue;
    }
    const number = /\d+\.?\d*|\.\d+/y;
    const name = /[A-Za-z_]+/y;
    number.lastIndex = at;
    name.lastIndex = at;
    const read = number.exec(source) ?? name.exec(source);
    if (read) {
      const text = read[0];
      if (/^[\d.]/.test(text)) {
        if (text.length > MAX_LITERAL_CHARS) throw new ParseError(`The number ${quoted(text)} in ${said} is longer than ${MAX_LITERAL_CHARS} characters.`, at);
        if (Number(text) > MAX_LITERAL) throw new ParseError(`The number ${quoted(text)} in ${said} is more than 1,000,000.`, at);
        tokens.push({ kind: "number", text, at });
      } else tokens.push({ kind: "name", text, at });
      at += text.length;
    } else if ("+-*/^()".includes(char)) {
      tokens.push({ kind: "op", text: char, at });
      at++;
    } else throw new ParseError(`The expression ${said} has a character it cannot read.`, at);
    if (tokens.length > MAX_TOKENS) throw new ParseError(`The expression ${said} has more than ${MAX_TOKENS} parts.`, tokens[MAX_TOKENS].at);
  }
  return tokens;
}

/** The operands in the chain of `^` a node starts on its right-hand side, through any minus. */
function operands(node: PlotNode): number {
  if (node.kind === "neg") return operands(node.arg);
  return node.kind === "bin" && node.op === "^" ? 1 + operands(node.right) : 1;
}

function parseTokens(tokens: Token[], source: string, names: ReadonlySet<string>): PlotNode {
  const said = quoted(source);
  let index = 0;
  const peek = () => tokens[index];
  const isOp = (text: string) => peek()?.kind === "op" && peek().text === text;
  const where = () => peek()?.at ?? source.length;
  const deeper = (depth: number) => {
    if (depth > MAX_DEPTH) throw new ParseError(`The expression ${said} is nested deeper than ${MAX_DEPTH} levels.`, where());
    return depth;
  };

  function expr(depth: number): PlotNode {
    let node = term(depth);
    while (isOp("+") || isOp("-")) {
      const op = tokens[index++].text as "+" | "-";
      node = { kind: "bin", op, left: node, right: term(depth) };
    }
    return node;
  }
  function term(depth: number): PlotNode {
    let node = unary(depth, 1);
    while (isOp("*") || isOp("/")) {
      const op = tokens[index++].text as "*" | "/";
      node = { kind: "bin", op, left: node, right: unary(depth, 1) };
    }
    return node;
  }
  function unary(depth: number, chain: number): PlotNode {
    if (isOp("-")) {
      index++;
      return { kind: "neg", arg: unary(deeper(depth + 1), chain) };
    }
    return power(depth, chain);
  }
  function power(depth: number, chain: number): PlotNode {
    const base = atom(depth);
    if (!isOp("^")) return base;
    if (chain >= MAX_POWER_CHAIN) throw new ParseError(`The expression ${said} raises a power to a power more than ${MAX_POWER_CHAIN - 1} times.`, where());
    const at = tokens[index++].at;
    const right = unary(deeper(depth + 1), chain + 1);
    // Parentheses start a new chain while parsing, so the chain is also counted on the tree: 1^(1^(1^(1^1))) is 1^1^1^1^1.
    if (1 + operands(right) > MAX_POWER_CHAIN) throw new ParseError(`The expression ${said} raises a power to a power more than ${MAX_POWER_CHAIN - 1} times.`, at);
    return { kind: "bin", op: "^", left: base, right };
  }
  function closing() {
    if (!isOp(")")) throw new ParseError(`The expression ${said} is missing a ')'.`, where());
    index++;
  }
  function atom(depth: number): PlotNode {
    const token = tokens[index++];
    if (!token) throw new ParseError(`The expression ${said} ends too early.`, source.length);
    if (token.kind === "number") return { kind: "number", value: Number(token.text) };
    if (token.kind === "op") {
      if (token.text !== "(") throw new ParseError(`The expression ${said} has ${quoted(token.text)} where a value belongs.`, token.at);
      const inner = expr(deeper(depth + 1));
      closing();
      return inner;
    }
    const constant = CONSTANTS.get(token.text);
    if (constant !== undefined) return { kind: "number", value: constant };
    if (token.text === "x" || names.has(token.text)) return { kind: "var", name: token.text };
    if (!FUNCTIONS.has(token.text)) throw new ParseError(`${quoted(token.text)} in ${said} is not a known function or parameter.`, token.at);
    if (!isOp("(")) throw new ParseError(`${quoted(token.text)} in ${said} needs '('.`, where());
    index++;
    const arg = expr(deeper(depth + 1));
    closing();
    return { kind: "call", fn: token.text as PlotFunction, arg };
  }

  const tree = expr(0);
  if (index < tokens.length) throw new ParseError(`The expression ${said} has something left over after ${quoted(tokens[index - 1]?.text ?? "")}.`, tokens[index].at);
  return tree;
}

/** Parses an expression over x and the given slider names. Never throws: a refusal carries the prototype's message. */
export function parsePlotExpr(source: string, names: readonly string[]): PlotParse {
  if (source.length > MAX_EXPR_CHARS) return { ok: false, error: `The expression ${quoted(source)} is longer than ${MAX_EXPR_CHARS} characters.`, at: MAX_EXPR_CHARS };
  try {
    const tokens = tokenize(source);
    if (tokens.length === 0) return { ok: false, error: "An expression cannot be empty.", at: 0 };
    return { ok: true, tree: parseTokens(tokens, source, new Set(names.filter((name) => !RESERVED_NAMES.has(name)))) };
  } catch (error) {
    if (error instanceof ParseError) return { ok: false, error: error.message, at: error.at };
    throw error;
  }
}

/** The value of a tree for x and the sliders. A name with no value, or a power past 64, is not a number. */
export function evalPlot(tree: PlotNode, vars: Readonly<Record<string, number>>): number {
  switch (tree.kind) {
    case "number":
      return tree.value;
    case "var":
      return Object.hasOwn(vars, tree.name) ? vars[tree.name] : Number.NaN;
    case "neg":
      return -evalPlot(tree.arg, vars);
    case "call":
      return (FUNCTIONS.get(tree.fn) as (value: number) => number)(evalPlot(tree.arg, vars));
    case "bin": {
      const left = evalPlot(tree.left, vars);
      const right = evalPlot(tree.right, vars);
      switch (tree.op) {
        case "+":
          return left + right;
        case "-":
          return left - right;
        case "*":
          return left * right;
        case "/":
          return left / right;
        case "^":
          return Math.abs(right) > MAX_EXPONENT ? Number.NaN : left ** right;
      }
    }
  }
}

type Interval = readonly [number, number];
const UNBOUNDED: Interval = [-Infinity, Infinity];
const hull = (values: number[]): Interval => (values.some(Number.isNaN) ? UNBOUNDED : [Math.min(...values), Math.max(...values)]);
const bounded = ([lo, hi]: Interval) => Number.isFinite(lo) && Number.isFinite(hi);

function powerRange(base: Interval, exponent: Interval): Interval {
  const [lo, hi] = base;
  const spansZero = lo <= 0 && hi >= 0;
  if (exponent[0] !== exponent[1]) return spansZero ? UNBOUNDED : hull([lo ** exponent[0], lo ** exponent[1], hi ** exponent[0], hi ** exponent[1]]);
  const p = exponent[0];
  if (Math.abs(p) > MAX_EXPONENT) return UNBOUNDED;
  if (p < 0 && spansZero) return UNBOUNDED;
  const ends = hull([lo ** p, hi ** p].map((value) => (Number.isNaN(value) ? 0 : value)));
  return spansZero && p > 0 ? [Math.min(0, ends[0]), Math.max(0, ends[1])] : ends;
}

function callRange(fn: PlotFunction, arg: Interval): Interval {
  if (fn === "sin" || fn === "cos") return [-1, 1];
  if (!bounded(arg)) return UNBOUNDED;
  const [lo, hi] = arg;
  switch (fn) {
    case "tan": {
      const pole = (Math.ceil(lo / Math.PI - 0.5) + 0.5) * Math.PI;
      return hi - lo >= Math.PI || pole <= hi ? UNBOUNDED : [Math.tan(lo), Math.tan(hi)];
    }
    case "sqrt":
      return [Math.sqrt(Math.max(0, lo)), Math.sqrt(Math.max(0, hi))];
    case "abs":
      return lo <= 0 && hi >= 0 ? [0, Math.max(-lo, hi)] : hull([Math.abs(lo), Math.abs(hi)]);
    case "exp":
      return [Math.exp(lo), Math.exp(hi)];
    case "ln":
    case "log":
      return lo <= 0 ? UNBOUNDED : [Math.log(lo), Math.log(hi)];
  }
}

/**
 * Bounds of a tree for every x in [x0, x1]. Unbounded means a pole may lie inside: a divisor or a power base that can
 * be 0, tan across one of its poles, or ln and log reaching 0. Other functions only need to be finite here.
 */
function rangePlot(tree: PlotNode, vars: Readonly<Record<string, number>>, x: Interval): Interval {
  switch (tree.kind) {
    case "number":
      return [tree.value, tree.value];
    case "var":
      return tree.name === "x" ? x : Object.hasOwn(vars, tree.name) ? [vars[tree.name], vars[tree.name]] : UNBOUNDED;
    case "neg": {
      const [lo, hi] = rangePlot(tree.arg, vars, x);
      return [-hi, -lo];
    }
    case "call":
      return callRange(tree.fn, rangePlot(tree.arg, vars, x));
    case "bin": {
      const left = rangePlot(tree.left, vars, x);
      const right = rangePlot(tree.right, vars, x);
      if (!bounded(left) || !bounded(right)) return UNBOUNDED;
      const [a, b] = left;
      const [c, d] = right;
      switch (tree.op) {
        case "+":
          return [a + c, b + d];
        case "-":
          return [a - d, b - c];
        case "*":
          return hull([a * c, a * d, b * c, b * d]);
        case "/":
          return c <= 0 && d >= 0 ? UNBOUNDED : hull([a / c, a / d, b / c, b / d]);
        case "^":
          return powerRange(left, right);
      }
    }
  }
}

/**
 * The curve's points across [x0, x1], in pieces: a sample that is not finite, one that jumps more than twice `span`
 * from the one before (tan near its poles), or a step whose bounds say a pole may lie between the two samples ends a
 * piece. A piece of one point draws nothing and is left out.
 */
export function samplePlot(tree: PlotNode, vars: Readonly<Record<string, number>>, [x0, x1]: readonly [number, number], span: number, samples = PLOT_SAMPLES): { x: number; y: number }[][] {
  const pieces: { x: number; y: number }[][] = [];
  let piece: { x: number; y: number }[] = [];
  const end = () => {
    if (piece.length > 1) pieces.push(piece);
    piece = [];
  };
  const at = Object.fromEntries([...Object.entries(vars), ["x", 0]]) as Record<string, number>;
  for (let i = 0; i <= samples; i++) {
    const x = x0 + (i / samples) * (x1 - x0);
    at.x = x;
    const y = evalPlot(tree, at);
    if (!Number.isFinite(y)) {
      end();
      continue;
    }
    const before = piece.at(-1);
    if (before && (Math.abs(y - before.y) > 2 * span || !bounded(rangePlot(tree, at, [before.x, x])))) end();
    piece.push({ x, y });
  }
  end();
  return pieces;
}
