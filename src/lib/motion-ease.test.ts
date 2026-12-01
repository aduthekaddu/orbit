import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import test from "node:test";

// tw-animate-css runs animate-in and animate-out with `var(--tw-ease, ease)`, so an element animates on the
// Orbit curve only when its own classes set ease-orbit with no variant: `data-[state=open]:ease-orbit` leaves the
// exit on `ease`. Transitions take ease-orbit from --default-transition-timing-function in globals.css, which
// the motion browse scenario checks.

const SCANNED = ["src/**/*.tsx", "src/**/*.ts"];
const STRING = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
const FIX = "add ease-orbit to the same class string, per docs/design.md (Rules, Motion)";

export type OffCurve = { line: number; classes: string };

export function findOffCurveAnimations(source: string): OffCurve[] {
  const found: OffCurve[] = [];
  for (const match of source.matchAll(STRING)) {
    const classes = match[0].slice(1, -1);
    const tokens = classes.split(/\s+/).map((token) => token.replace(/^!|!$/g, ""));
    const animates = tokens.some((token) => /(^|:)animate-(in|out)$/.test(token));
    if (animates && !tokens.includes("ease-orbit")) found.push({ line: source.slice(0, match.index).split("\n").length, classes });
  }
  return found;
}

test("the scan reports an enter or exit animation with no ease-orbit", () => {
  const source = [
    "<DialogPrimitive.Overlay",
    '  className="fixed inset-0 data-[state=closed]:animate-out data-[state=open]:animate-in data-[state=open]:fade-in-0"',
    "/>",
    'const tip = cn("animate-in fade-in-0 zoom-in-95", className);',
    'const menu = "data-[state=open]:ease-orbit data-[state=closed]:animate-out";',
    'const toast = "animate-in! fade-in-0";',
  ].join("\n");
  assert.deepEqual(
    findOffCurveAnimations(source).map((hit) => hit.line),
    [2, 4, 5, 6],
  );
});

test("the scan accepts ease-orbit beside the animation and ignores other motion classes", () => {
  const source = [
    'className="duration-200 ease-orbit data-[state=closed]:animate-out data-[state=open]:animate-in"',
    'const row = "transition-colors hover:bg-accent";',
    'const reply = "animate-rise";',
  ].join("\n");
  assert.deepEqual(findOffCurveAnimations(source), []);
});

test("every animate-in and animate-out in src runs on ease-orbit", () => {
  const files = [...new Set(SCANNED.flatMap((pattern) => globSync(pattern)))].filter((file) => !/\.test\.tsx?$/.test(file)).sort();
  assert.ok(files.length > 100, `the scan found only ${files.length} files; check SCANNED`);
  const problems = files.flatMap((file) =>
    findOffCurveAnimations(readFileSync(file, "utf8")).map((hit) => `${file}:${hit.line} animates without ease-orbit; ${FIX}.`),
  );
  assert.deepEqual(problems, []);
});
