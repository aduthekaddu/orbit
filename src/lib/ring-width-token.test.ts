import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import test from "node:test";
import { cn } from "./utils";

// A focus ring takes its width from --ring-width-focus through the `ring-focus` utility, so one edit in globals.css
// changes every ring. cn() runs tailwind-merge, which read `ring-focus` as a ring color and dropped it next to
// `ring-ring/50`, so each class string must also survive cn().

const SOURCES = ["src/**/*.ts", "src/**/*.tsx"];
const SKIPPED = [/\.test\.tsx?$/, /^src\/vendor\//];

const FIX = "use `ring-focus`, the width of --ring-width-focus in src/app/globals.css";

// A focus ring that is not the focus width on purpose. Add an entry only with the reason.
const OWN_WIDTH: { file: string; token: string; reason: string }[] = [
  { file: "src/components/ui/scroll-fade.tsx", token: "focus-visible:ring-2", reason: "A scroller marks focus with a thin inset ring, so the focus width would cover its content." },
  { file: "src/components/ui/slider.tsx", token: "focus-visible:ring-4", reason: "The thumb grows a 4px halo at 30% opacity on hover and on focus. It is not a focus ring around a box." },
];

function sourceFiles() {
  return [...new Set(SOURCES.flatMap((pattern) => globSync(pattern)))].filter((file) => !SKIPPED.some((skip) => skip.test(file))).sort();
}

const WIDTH_VARIANT = /focus|aria-invalid/;

const RAW_WIDTH = /(?<![\w:[-])((?:[a-z][\w-]*(?:\[[^\]\s]*\])?:)*)ring-(\[\d[^\]\s]*\]|\d+)(?![\w-])/g;

export function findRawRingWidths(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(RAW_WIDTH)) {
    const [token, variants, width] = match;
    if (width.startsWith("[") || WIDTH_VARIANT.test(variants)) found.push(token);
  }
  return found;
}

test("the scan reports a raw ring width on a focus variant and on aria-invalid", () => {
  assert.deepEqual(
    findRawRingWidths('"outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:ring-[3px] aria-invalid:ring-3 has-focus-visible:ring-2"'),
    ["focus-visible:ring-[3px]", "aria-invalid:ring-[3px]", "aria-invalid:ring-3", "has-focus-visible:ring-2"],
  );
});

test("the scan leaves the token, a ring color, an inset ring and a width off focus alone", () => {
  assert.deepEqual(findRawRingWidths('"focus-visible:ring-focus focus-visible:ring-ring/50 ring-inset hover:ring-ring ring-2 ring-surface-sunken"'), []);
});

test("every focus ring width comes from the token", () => {
  const files = sourceFiles();
  assert.ok(files.length > 100, `the scan found only ${files.length} files; check SOURCES`);
  const problems: string[] = [];
  for (const file of files) {
    for (const token of findRawRingWidths(readFileSync(file, "utf8"))) {
      if (OWN_WIDTH.some((entry) => entry.file === file && entry.token === token)) continue;
      problems.push(`${file} has \`${token}\`. ${FIX}. A ring with its own width goes in OWN_WIDTH with its reason.`);
    }
  }
  for (const { file, token, reason } of OWN_WIDTH) {
    if (reason.trim() === "") problems.push(`OWN_WIDTH entry for ${file} has no reason.`);
    if (!findRawRingWidths(readFileSync(file, "utf8")).includes(token)) problems.push(`OWN_WIDTH lists \`${token}\` in ${file}, which no longer has it. Delete the entry.`);
  }
  assert.deepEqual(problems, []);
});

const RING_FOCUS_TOKEN = /(^|:)ring-focus$/;
const CLASS_RUN = /[^"'`\n]*ring-focus[^"'`\n]*/g;

test("cn keeps every ring-focus class string in the source", () => {
  let checked = 0;
  const dropped: string[] = [];
  for (const file of sourceFiles()) {
    for (const [run] of readFileSync(file, "utf8").matchAll(CLASS_RUN)) {
      const classes = run.replace(/\$\{[^}]*\}?/g, " ");
      const widths = (value: string) => value.split(/\s+/).filter((name) => RING_FOCUS_TOKEN.test(name));
      checked += 1;
      const lost = widths(classes).filter((name) => !widths(cn(classes)).includes(name));
      if (lost.length) dropped.push(`${file}: cn() drops ${lost.join(", ")} from "${classes.trim().slice(0, 80)}"`);
    }
  }
  assert.ok(checked >= 10, `the scan found only ${checked} class strings with ring-focus`);
  assert.deepEqual(dropped, []);
});
