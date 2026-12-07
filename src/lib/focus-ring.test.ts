import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import test from "node:test";
import { findBlock, parseCss } from "./css-tokens";

// Keyboard focus is one outline from the base layer of src/app/globals.css: 2px solid in the accent, 2px from the
// control (proto/core/css/base.css). A class that turns the outline off beats that rule, so a control that sets
// outline-none or outline-hidden must mark focus some other way, and the old box-shadow rings must be gone.

const SOURCES = ["src/**/*.ts", "src/**/*.tsx"];
const SKIPPED = [/\.test\.tsx?$/, /^src\/vendor\//];
const STRING = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
const RING = /(?<![\w-])(?:[\w-]+(?:\[[^\]\s]*\])?:)*(?:ring-focus|ring-ring(?:\/\d+)?|ring-\d+|ring-\[[^\]]+\]|ring-inset|ring-offset-\d+)(?![\w-])/g;
const RING_VARIANT = /(?:^|:)(?:focus|focus-visible|focus-within|has-focus-visible|aria-invalid|group-focus-visible|peer-focus-visible)(?::|$)/;
// A class that shows focus without the outline: a fill, a border, a text color or an outline of its own.
const OTHER_MARK = /(?:^|:)(?:focus-visible|focus|data-\[highlighted\]|data-\[selected=true\]|aria-selected|group-focus-visible|focus-within):(?:bg|border|text|outline|underline|decoration)-/;

// Class strings that turn the outline off with no other mark, each with the reason that is safe. Keep it short.
const NO_OUTLINE: { file: string; contains: string; reason: string }[] = [];

function sourceFiles() {
  return [...new Set(SOURCES.flatMap((pattern) => globSync(pattern)))].filter((file) => !SKIPPED.some((skip) => skip.test(file))).sort();
}

function classStrings(source: string) {
  return [...source.matchAll(STRING)].map((match) => ({ line: source.slice(0, match.index).split("\n").length, classes: match[0].slice(1, -1) }));
}

export function findFocusRings(classes: string): string[] {
  return [...classes.matchAll(RING)].map((match) => match[0]).filter((token) => /ring-focus|ring-ring/.test(token) || RING_VARIANT.test(token.slice(0, token.lastIndexOf(":") + 1)));
}

test("the scan finds the old focus rings and leaves other rings alone", () => {
  assert.deepEqual(findFocusRings("outline-none focus-visible:ring-focus focus-visible:ring-ring/50 aria-invalid:ring-destructive/20"), ["focus-visible:ring-focus", "focus-visible:ring-ring/50"]);
  assert.deepEqual(findFocusRings("ring-2 ring-inset ring-ring has-focus-visible:ring-2"), ["ring-ring", "has-focus-visible:ring-2"]);
  assert.deepEqual(findFocusRings("ring-1 ring-line shadow-float"), []);
});

test("no control draws a focus ring with box-shadow", () => {
  const files = sourceFiles();
  assert.ok(files.length > 100, `the scan found only ${files.length} files; check SOURCES`);
  const problems = files.flatMap((file) => {
    const source = readFileSync(file, "utf8");
    return [
      ...classStrings(source).flatMap(({ line, classes }) => findFocusRings(classes).map((token) => `${file}:${line} has \`${token}\`; focus is the base-layer outline`)),
      ...(source.includes("--ring-width-focus") ? [`${file} reads --ring-width-focus, which is gone; use --focus-reach for a clip margin`] : []),
    ];
  });
  assert.deepEqual(problems, []);
});

test("the base layer draws focus as a 2px accent outline 2px from the control", () => {
  const root = parseCss(readFileSync("src/app/globals.css", "utf8"));
  const focus = findBlock(root, "@layer base", ":focus-visible")?.declarations;
  assert.ok(focus, "no :focus-visible rule in @layer base");
  assert.equal(focus.get("outline"), "2px solid var(--accent)");
  assert.equal(focus.get("outline-offset"), "2px");
  const all = findBlock(root, "@layer base", "*")?.declarations;
  assert.ok(!all || ![...all.values()].some((value) => /outline-ring/.test(value)), "the * rule still sets an outline color");
});

test("a class string that turns the outline off marks focus another way", () => {
  const problems: string[] = [];
  const used = new Set<string>();
  for (const file of sourceFiles()) {
    for (const { line, classes } of classStrings(readFileSync(file, "utf8"))) {
      const tokens = classes.split(/\s+/);
      if (!tokens.some((token) => /(?:^|:)outline-(?:none|hidden)$/.test(token) && !token.includes("focus"))) continue;
      if (tokens.some((token) => OTHER_MARK.test(token))) continue;
      const entry = NO_OUTLINE.find((candidate) => candidate.file === file && classes.includes(candidate.contains));
      if (entry) used.add(`${entry.file}|${entry.contains}`);
      else problems.push(`${file}:${line} turns the outline off with no other focus mark: "${classes.slice(0, 100)}"`);
    }
  }
  for (const entry of NO_OUTLINE) {
    if (!entry.reason.trim()) problems.push(`NO_OUTLINE entry for ${entry.file} has no reason`);
    if (!used.has(`${entry.file}|${entry.contains}`)) problems.push(`NO_OUTLINE lists "${entry.contains}" in ${entry.file}, which no longer matches. Delete the entry.`);
  }
  assert.deepEqual(problems, []);
});
