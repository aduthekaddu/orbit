import assert from "node:assert/strict";
import { test } from "node:test";
import { evalPlot, parsePlotExpr, PLOT_SAMPLES, samplePlot, type PlotNode } from "./plot-expr";

function value(source: string, vars: Record<string, number> = {}, names: string[] = Object.keys(vars).filter((name) => name !== "x")) {
  const parsed = parsePlotExpr(source, names);
  assert.equal(parsed.ok, true, parsed.ok ? "" : `'${source}' did not parse: ${parsed.error}`);
  return parsed.ok ? evalPlot(parsed.tree, { x: 0, ...vars }) : Number.NaN;
}

const close = (actual: number, expected: number, what: string) => assert.ok(Math.abs(actual - expected) < 1e-9, `${what}: expected ${expected}, got ${actual}`);

test("sin(k*x) with k = 2 at x = pi/4 is 1", () => {
  close(value("sin(k*x)", { k: 2, x: Math.PI / 4 }), 1, "sin(k*x)");
});

test("precedence, a right-associative ^, and unary minus below ^", () => {
  close(value("1+2*3"), 7, "1+2*3");
  close(value("2*3^2"), 18, "2*3^2");
  close(value("2^3^2"), 512, "2^3^2 is 2^(3^2)");
  close(value("-x^2", { x: 3 }), -9, "-x^2 is -(x^2)");
  close(value("(1+2)*3"), 9, "(1+2)*3");
  close(value("8/4/2"), 1, "8/4/2 is (8/4)/2");
  close(value("2^-1"), 0.5, "2^-1");
  close(value("--x", { x: 4 }), 4, "--x");
  close(value(" 2 * ( x + 1 ) ", { x: 1 }), 4, "spaces are skipped");
  close(value(".5+1."), 1.5, "numbers written .5 and 1.");
});

test("the functions and the constants: log is base 10, ln is natural", () => {
  close(value("log(1000)"), 3, "log(1000)");
  close(value("ln(e)"), 1, "ln(e)");
  close(value("exp(0)+sqrt(16)+abs(-3)"), 8, "exp, sqrt and abs");
  close(value("cos(pi)"), -1, "cos(pi)");
  close(value("tan(pi/4)"), 1, "tan(pi/4)");
});

test("a declared parameter reads its value, and an undeclared name is refused with the prototype's message", () => {
  close(value("a*x+b", { a: 2, b: 1, x: 3 }), 7, "a*x+b");
  const foo = parsePlotExpr("foo(x)", []);
  assert.deepEqual(foo.ok ? null : foo.error, "'foo' in 'foo(x)' is not a known function or parameter.");
  const k = parsePlotExpr("sin(k*x)", []);
  assert.deepEqual(k.ok ? null : k.error, "'k' in 'sin(k*x)' is not a known function or parameter.");
});

/** The plan's hostile list: each fails as a parse error with a position, and none throws. */
const HOSTILE = [
  "constructor",
  "__proto__",
  "this",
  "Function",
  "process",
  "a.b",
  "a[0]",
  "`x`",
  `${"x+".repeat(60)}x`,
  `${"(".repeat(17)}x${")".repeat(17)}`,
  `${"-".repeat(17)}x`,
  "2^2^2^2^2",
];

test("every expression on the hostile list is refused with a position, and none throws", () => {
  assert.equal(HOSTILE[8].length, 121);
  for (const source of HOSTILE) {
    let parsed;
    assert.doesNotThrow(() => { parsed = parsePlotExpr(source, ["a"]); }, `'${source.slice(0, 30)}' threw`);
    const result = parsed as unknown as ReturnType<typeof parsePlotExpr>;
    assert.equal(result.ok, false, `'${source.slice(0, 30)}' was accepted`);
    if (result.ok) continue;
    assert.ok(result.error.length > 0, `'${source.slice(0, 30)}' gave no message`);
    assert.ok(Number.isInteger(result.at) && result.at >= 0 && result.at <= source.length, `'${source.slice(0, 30)}' gave no position: ${result.at}`);
  }
});

test("the limits sit exactly at the plan's numbers: 120 characters, depth 16, 12-character literals at most 1e6", () => {
  assert.equal(parsePlotExpr(`${"x+".repeat(59)}12`, []).ok, true, "120 characters parse");
  assert.equal(parsePlotExpr(`${"(".repeat(16)}x${")".repeat(16)}`, []).ok, true, "16 parentheses parse");
  assert.equal(parsePlotExpr(`${"-".repeat(16)}x`, []).ok, true, "16 unary minuses parse");
  assert.equal(parsePlotExpr("2^2^2^2", []).ok, true, "a chain of four powers parses");
  assert.equal(parsePlotExpr("1234567.8901", []).ok, false, "a 12-character literal above 1e6 is refused");
  assert.equal(parsePlotExpr("12345.678901", []).ok, true, "a 12-character literal under 1e6 parses");
  assert.equal(parsePlotExpr("1234.5678901", []).ok, true);
  assert.equal(parsePlotExpr("1234.56789012", []).ok, false, "a 13-character literal is refused");
  assert.equal(parsePlotExpr("1000000", []).ok, true, "1e6 itself parses");
  assert.equal(parsePlotExpr("1000001", []).ok, false, "a literal over 1e6 is refused");
  assert.equal(parsePlotExpr("", []).ok, false, "an empty expression is refused");
  assert.equal(parsePlotExpr("sin x", []).ok, false, "a call needs its parentheses");
  assert.equal(parsePlotExpr("(x", []).ok, false, "a missing ')' is refused");
  assert.equal(parsePlotExpr("x)", []).ok, false, "something left over is refused");
});

test("the parser and the evaluator never run text as code", () => {
  const calls: string[] = [];
  const realEval = globalThis.eval;
  const realFunction = globalThis.Function;
  globalThis.eval = ((...args: unknown[]) => { calls.push(`eval ${String(args[0]).slice(0, 20)}`); return realEval(...(args as [string])); }) as typeof eval;
  globalThis.Function = new Proxy(realFunction, {
    construct(target, args) { calls.push("new Function"); return Reflect.construct(target, args); },
    apply(target, self, args) { calls.push("Function()"); return Reflect.apply(target, self, args); },
  });
  try {
    for (const source of [...HOSTILE, "sin(k*x)", "a*sin(b*x+c)+d", "tan(x)", "2^x/ln(x)"]) {
      const parsed = parsePlotExpr(source, ["a", "b", "c", "d", "k"]);
      if (parsed.ok) samplePlot(parsed.tree, { a: 1, b: 2, c: 0, d: 0, k: 2 }, [-6, 6], 8);
    }
  } finally {
    globalThis.eval = realEval;
    globalThis.Function = realFunction;
  }
  assert.deepEqual(calls, []);
});

test("a tree holds only the five node kinds", () => {
  const parsed = parsePlotExpr("-a*sin(b*x+pi)^2/ln(e+abs(x))-3", ["a", "b"]);
  assert.equal(parsed.ok, true);
  const kinds = new Set<string>();
  const walk = (node: PlotNode) => {
    kinds.add(node.kind);
    if (node.kind === "neg" || node.kind === "call") walk(node.arg);
    if (node.kind === "bin") {
      walk(node.left);
      walk(node.right);
    }
    assert.deepEqual(Object.keys(node).sort(), ({ number: ["kind", "value"], var: ["kind", "name"], neg: ["arg", "kind"], bin: ["kind", "left", "op", "right"], call: ["arg", "fn", "kind"] } as Record<string, string[]>)[node.kind], `a ${node.kind} node with other fields`);
  };
  if (parsed.ok) walk(parsed.tree);
  assert.deepEqual([...kinds].sort(), ["bin", "call", "neg", "number", "var"]);
});

test("tan(x) over its poles is drawn in pieces, never joined across a pole", () => {
  const parsed = parsePlotExpr("tan(x)", []);
  assert.ok(parsed.ok);
  const pieces = parsed.ok ? samplePlot(parsed.tree, {}, [-Math.PI, Math.PI], 8) : [];
  assert.ok(pieces.length >= 3, `expected tan over [-π, π] in at least 3 pieces, got ${pieces.length}`);
  for (const piece of pieces) {
    for (const point of piece) assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y), "a point that is not finite");
    const xs = piece.map((point) => point.x);
    const crosses = [-Math.PI / 2, Math.PI / 2].some((pole) => xs[0] < pole && xs.at(-1)! > pole);
    assert.equal(crosses, false, `a piece from ${xs[0]} to ${xs.at(-1)} runs across a pole`);
  }
  assert.equal(pieces.reduce((sum, piece) => sum + piece.length, 0) <= PLOT_SAMPLES + 1, true);
});

test("1/x and a power past 64 split the curve or leave it out, never a line to infinity", () => {
  const over = parsePlotExpr("1/x", []);
  const pieces = over.ok ? samplePlot(over.tree, {}, [-1, 1], 4) : [];
  assert.equal(pieces.length, 2, `1/x over [-1, 1] in ${pieces.length} pieces`);
  const power = parsePlotExpr("2^100", []);
  assert.ok(power.ok);
  assert.equal(power.ok ? Number.isFinite(evalPlot(power.tree, { x: 0 })) : true, false, "2^100 is not finite");
  assert.deepEqual(power.ok ? samplePlot(power.tree, {}, [0, 1], 2) : [[]], []);
  const fine = parsePlotExpr("2^10", []);
  assert.equal(fine.ok ? evalPlot(fine.tree, { x: 0 }) : 0, 1024);
});

test("a curve is sampled 360 times across x, as the prototype draws it", () => {
  const parsed = parsePlotExpr("sin(x)", []);
  const pieces = parsed.ok ? samplePlot(parsed.tree, {}, [0, 2 * Math.PI], 2.4) : [];
  assert.equal(pieces.length, 1);
  assert.equal(pieces[0]?.length, PLOT_SAMPLES + 1);
  close(pieces[0][0].x, 0, "first x");
  close(pieces[0].at(-1)!.x, 2 * Math.PI, "last x");
});

test("the hostile list takes a fixed, small time", () => {
  const started = performance.now();
  for (let round = 0; round < 200; round++) for (const source of HOSTILE) parsePlotExpr(source, ["a"]);
  const each = (performance.now() - started) / (200 * HOSTILE.length);
  assert.ok(each < 0.5, `a hostile expression took ${each.toFixed(3)} ms to refuse`);
});

test("a pole between two samples splits the curve even when the samples on either side are close", () => {
  // 1/(x-0.5) on [0, 360] samples x = 0 and x = 1: -2 and 2, a jump far under the split threshold.
  const parsed = parsePlotExpr("1/(x-0.5)", []);
  assert.ok(parsed.ok);
  const pieces = parsed.ok ? samplePlot(parsed.tree, {}, [0, 360], 20) : [];
  for (const piece of pieces) {
    const xs = piece.map((point) => point.x);
    assert.equal(xs[0] < 0.5 && xs.at(-1)! > 0.5, false, `a piece from ${xs[0]} to ${xs.at(-1)} runs across the pole at 0.5`);
  }
  for (const [source, range, pole] of [["1/(x^2-0.25)", [0, 360], 0.5], ["tan(x/2)", [3, 363], Math.PI], ["x^-1", [-1.5, 358.5], 0]] as const) {
    const tree = parsePlotExpr(source, []);
    assert.ok(tree.ok, source);
    for (const piece of tree.ok ? samplePlot(tree.tree, {}, range, 20) : []) {
      const xs = piece.map((point) => point.x);
      assert.equal(xs[0] < pole && xs.at(-1)! > pole, false, `${source}: a piece from ${xs[0]} to ${xs.at(-1)} runs across the pole at ${pole}`);
    }
  }
  const smooth = parsePlotExpr("1/(x^2+1)", []);
  assert.equal(smooth.ok ? samplePlot(smooth.tree, {}, [-5, 5], 2).length : 0, 1, "a curve with no pole stays one piece");
});

test("parentheses do not lengthen a chain of powers past four operands", () => {
  for (const source of ["1^(1^(1^(1^1)))", "1^1^(1^(1^1))", "1^(-(1^(1^(1^1))))"]) {
    const parsed = parsePlotExpr(source, []);
    assert.equal(parsed.ok, false, `${source} parsed`);
    assert.match(parsed.ok ? "" : parsed.error, /raises a power to a power more than 3 times/);
  }
  assert.equal(parsePlotExpr("1^1^1^1^1", []).ok, false);
  assert.equal(parsePlotExpr("2^(2^(2^2))", []).ok, true, "four operands grouped parse");
  assert.equal(parsePlotExpr("(2^2)^(2^2)", []).ok, true, "two chains of two parse");
});
