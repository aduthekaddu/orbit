import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import test from "node:test";

// tw-animate-css runs animate-in and animate-out with `var(--tw-ease, ease)`, so an element animates on an Orbit curve
// only when its own classes set one of the curve tokens with no variant: `data-[state=open]:ease-out-strong` leaves the
// exit on `ease`. Transitions take ease-out from --default-transition-timing-function in globals.css, which the motion
// browse scenario checks. The curves are the prototype's (proto/core/tokens.css).

const SCANNED = ["src/**/*.tsx", "src/**/*.ts"];
const STRING = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
export const CURVES = ["ease-out", "ease-out-strong", "ease-move", "ease-standard", "ease-pop"];
const FIX = `add one of ${CURVES.join(", ")} to the same class string, per docs/design.md (Rules, Motion)`;

export type OffCurve = { line: number; classes: string };

export function findOffCurveAnimations(source: string): OffCurve[] {
  const found: OffCurve[] = [];
  for (const match of source.matchAll(STRING)) {
    const classes = match[0].slice(1, -1);
    const tokens = classes.split(/\s+/).map((token) => token.replace(/^!|!$/g, ""));
    const animates = tokens.some((token) => /(^|:)animate-(in|out)$/.test(token));
    if (animates && !tokens.some((token) => CURVES.includes(token))) found.push({ line: source.slice(0, match.index).split("\n").length, classes });
  }
  return found;
}

test("the scan reports an enter or exit animation with no curve token", () => {
  const source = [
    "<DialogPrimitive.Overlay",
    '  className="fixed inset-0 data-[state=closed]:animate-out data-[state=open]:animate-in data-[state=open]:fade-in-0"',
    "/>",
    'const tip = cn("animate-in fade-in-0 zoom-in-95", className);',
    'const menu = "data-[state=open]:ease-out-strong data-[state=closed]:animate-out";',
    'const toast = "animate-in! fade-in-0";',
    'const old = "animate-in fade-in-0 ease-orbit";',
  ].join("\n");
  assert.deepEqual(
    findOffCurveAnimations(source).map((hit) => hit.line),
    [2, 4, 5, 6, 7],
  );
});

test("the scan accepts each curve token beside the animation and ignores other motion classes", () => {
  const source = [
    ...CURVES.map((curve) => `className="duration-(--dur-3) ${curve} data-[state=closed]:animate-out data-[state=open]:animate-in"`),
    'const row = "transition-colors hover:bg-fill-hover";',
    'const loader = "animate-pulse-ring";',
  ].join("\n");
  assert.deepEqual(findOffCurveAnimations(source), []);
});

test("every animate-in and animate-out in src runs on a curve token, and nothing names ease-orbit", () => {
  const files = [...new Set(SCANNED.flatMap((pattern) => globSync(pattern)))].filter((file) => !/\.test\.tsx?$/.test(file)).sort();
  assert.ok(files.length > 100, `the scan found only ${files.length} files; check SCANNED`);
  const problems = files.flatMap((file) => {
    const source = readFileSync(file, "utf8");
    return [
      ...findOffCurveAnimations(source).map((hit) => `${file}:${hit.line} animates without a curve token; ${FIX}.`),
      ...[...source.matchAll(/ease-orbit/g)].map((match) => `${file}:${source.slice(0, match.index).split("\n").length} names ease-orbit, which is gone; use ease-out.`),
    ];
  });
  assert.deepEqual(problems, []);
});

// The primitives time every enter and exit with the prototype's durations (proto/core/tokens.css), so a part never
// falls back to tw-animate-css's 150ms or keeps a number of its own.
test("every animate-in and animate-out in src/components/ui runs for a motion token, and no primitive names a duration in ms", () => {
  const files = [...globSync("src/components/ui/*.tsx"), ...globSync("src/components/ui/*.ts")].filter((file) => !/\.test\.tsx?$/.test(file)).sort();
  assert.ok(files.length >= 10, `the scan found only ${files.length} primitives`);
  const problems = files.flatMap((file) => {
    const source = readFileSync(file, "utf8");
    return [...source.matchAll(STRING)].flatMap((match) => {
      const tokens = match[0].slice(1, -1).split(/\s+/);
      const line = source.slice(0, match.index).split("\n").length;
      const animates = tokens.some((token) => /(^|:)animate-(in|out)!?$/.test(token));
      return [
        ...(animates && !tokens.some((token) => /(^|:)duration-\(--dur-[\w-]+\)$/.test(token)) ? [`${file}:${line} animates with no duration-(--dur-N)`] : []),
        ...tokens.filter((token) => /(^|:)duration-\d+$/.test(token)).map((token) => `${file}:${line} ${token} found; use duration-(--dur-N)`),
      ];
    });
  });
  assert.deepEqual(problems, []);
});
