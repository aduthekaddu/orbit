import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { findBlock, Tokens, type Rgba, type Theme } from "./css-tokens";

// The prototype's numbers, extracted by scripts/parity/extract-prototype.mjs into the verify-orbit fixture, against the
// tokens src/app/globals.css declares. Colors within 1/255 a channel and 0.005 alpha; times, curves and lengths exact.
// A length in the app is rem at a 16px root (the text size setting scales the root), so it is compared times 16.

type Easing = { kind: string; points: number[] };
type Fixture = { source: { files: { path: string; sha256: string }[] }; tokens: Record<Theme, Record<string, Record<string, Rgba | number | Easing | unknown[]>>> };

const fixture: Fixture = JSON.parse(fs.readFileSync(path.join(process.cwd(), ".agents/skills/verify-orbit/data/prototype-core.json"), "utf8"));
const tokens = new Tokens();
const THEMES: Theme[] = ["dark", "dim", "light"];
const RENAMED: Record<string, string> = { "--spring-snap": "--ease-snap" };
// Prototype tokens production does not port: spacing equals Tailwind's scale, --hit is below the 44px touch rule, the
// type scale is checked as utilities by built-css.test.ts and the design-tokens scenario, and the selected segment's chip
// (--seg-thumb, --seg-thumb-shadow) is an ink line by the operator's decision of 2026-12-08.
const NOT_PORTED = /^--(?:(?:s-\d+|hit|t-|lh-|w-|track-)|(?:seg-thumb|seg-thumb-edge|seg-thumb-shadow)$)/;

function themeValue(name: string): string | undefined {
  const blocks = tokens.root.children.filter((node) => node.prelude.startsWith("@theme"));
  for (const block of blocks) if (block.declarations.has(name)) return block.declarations.get(name);
  return undefined;
}

function lengthPx(text: string): number {
  const rem = /^(-?[\d.]+)rem$/.exec(text);
  if (rem) return Number(rem[1]) * 16;
  const px = /^(-?[\d.]+)px$/.exec(text);
  if (px) return Number(px[1]);
  throw new Error(`not a length: ${text}`);
}

const timeMs = (text: string) => (text.endsWith("ms") ? parseFloat(text) : parseFloat(text) * 1000);

// A value that is not a number never matches the prototype's number.
export function numberProblem(name: string, raw: string, actual: number, expected: number): string | null {
  return Math.abs(actual - expected) <= 0.001 ? null : `${name}: app ${raw} (${actual}) against prototype ${expected}`;
}

function easingOf(text: string): Easing {
  const match = /^(cubic-bezier|linear)\((.*)\)$/.exec(text.trim());
  if (!match) throw new Error(`not an easing: ${text}`);
  return { kind: match[1], points: match[2].split(",").map((part) => parseFloat(part.trim())) };
}

for (const theme of THEMES) {
  for (const accent of Object.keys(fixture.tokens[theme])) {
    test(`${theme}/${accent}: every prototype token has its value in globals.css`, () => {
      const problems: string[] = [];
      for (const [name, expected] of Object.entries(fixture.tokens[theme][accent])) {
        if (NOT_PORTED.test(name)) continue;
        const app = RENAMED[name] ?? name;
        try {
          if (Array.isArray(expected) && typeof expected[0] === "number") {
            const actual = tokens.color(`var(${app})`, theme, accent);
            const off = actual.slice(0, 3).some((channel, i) => Math.abs(channel - (expected[i] as number)) > 1) || Math.abs(actual[3] - (expected[3] as number)) > 0.005;
            if (off) problems.push(`${app}: app ${actual.map((v) => Math.round(v * 1000) / 1000).join(",")} against prototype ${expected.join(",")}`);
          } else if (Array.isArray(expected)) {
            continue; // shadows: compared in the browser by the design-tokens scenario
          } else if (typeof expected === "object" && expected !== null && "kind" in expected) {
            const raw = themeValue(app) ?? tokens.raw(app, theme, accent);
            if (raw === undefined) throw new Error(`no ${app} in globals.css`);
            const actual = easingOf(raw);
            const prototype = expected as Easing;
            const same = actual.kind === prototype.kind && actual.points.length === prototype.points.length && actual.points.every((point, i) => Math.abs(point - prototype.points[i]) < 0.001);
            if (!same) problems.push(`${app}: app ${raw} against prototype ${prototype.kind}(${prototype.points.join(", ")})`);
          } else if (typeof expected === "number") {
            const raw = tokens.raw(app, theme, accent);
            if (raw === undefined) throw new Error(`no ${app} in globals.css`);
            const actual = /^--(dur-|delay-|warm-|hold-|stagger)/.test(app) ? timeMs(raw) : app === "--press-scale" ? Number(raw) : lengthPx(raw);
            const problem = numberProblem(app, raw, actual, expected);
            if (problem) problems.push(problem);
          }
        } catch (error) {
          problems.push(`${app}: ${(error as Error).message}`);
        }
      }
      assert.deepEqual(problems, []);
    });
  }
}

test("the touch rule makes a sidebar row 40px, as the prototype does on touch", () => {
  const touch = tokens.root.children.find((node) => node.prelude.startsWith("@media") && node.prelude.includes("pointer: coarse") && findBlock(node, ":root")?.declarations.has("--row-h"));
  assert.ok(touch, "no touch media rule sets --row-h");
  assert.equal(lengthPx(findBlock(touch, ":root")!.declarations.get("--row-h")!), 40);
});

test("a duration that is not a number is a mismatch", () => {
  assert.equal(numberProblem("--dur-4", "320ms", timeMs("320ms"), 320), null);
  assert.match(numberProblem("--dur-4", "bogus", timeMs("bogus"), 320) ?? "", /--dur-4/);
  assert.match(numberProblem("--r-8", "bogusrem", Number.NaN, 8) ?? "", /--r-8/);
});

// A path and its digest are separate fields. A map from "tokens.css" to a 64-digit hex string reads as an API key to
// the secret scanner, because the key holds the word "token" beside a high-entropy value. Every extractor's fixture
// in the verify-orbit data folder is held to it, so a new one cannot bring the false positive back.
const DATA_DIR = path.join(process.cwd(), ".agents/skills/verify-orbit/data");
for (const name of fs.readdirSync(DATA_DIR).filter((file) => file.endsWith(".json")).sort()) {
  test(`${name}: the prototype files are a list of path and sha256 objects sorted by path`, () => {
    const data: { source?: { files?: unknown } } = JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), "utf8"));
    const files = data.source?.files;
    assert.ok(Array.isArray(files), "source.files is not a list");
    assert.ok(files.length > 0, "source.files is empty");
    for (const file of files) {
      assert.deepEqual(Object.keys(file).sort(), ["path", "sha256"]);
      assert.match(file.sha256, /^[0-9a-f]{64}$/);
    }
    const paths = files.map((file: { path: string }) => file.path);
    assert.deepEqual(paths, [...paths].sort((a, b) => a.localeCompare(b)));
    assert.equal(new Set(paths).size, paths.length);
  });
}

test("the core fixture lists tokens.css among its prototype files", () => {
  assert.ok(fixture.source.files.some((file) => file.path === "tokens.css"));
});
