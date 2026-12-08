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
const OTHER_MARK = /(?:^|:)(?:focus-visible|focus|data-\[highlighted\]|data-\[selected=true\]|aria-selected|group-focus-visible|focus-within):(?:bg|border|text|underline|decoration|outline-(?!none$|hidden$|offset-))/;

// Class strings that turn the outline off with no other mark, each with the reason that is safe. Keep it short.
const SCRIPT_FOCUS = "a container focused by script (tabIndex -1) for focus return, not a Tab stop";
const WRAPPER = "a field inside a box that marks focus with focus-within on its border";
const EDITOR = "an editor that opens focused, in a box with an emphasized border while it is open";
const NO_OUTLINE: { file: string; contains: string; reason: string }[] = [
  { file: "src/components/artifacts/artifact-library.tsx", contains: "flex min-h-0 min-w-0 flex-1 flex-col outline-none", reason: SCRIPT_FOCUS },
  { file: "src/components/chat/chat-actions.tsx", contains: "fixed inset-y-0 right-0 z-50", reason: "the Files sheet's panel, focused when it opens; its controls show the outline" },
  { file: "src/components/chat/messages.tsx", contains: "group/message mx-auto -mt-4", reason: SCRIPT_FOCUS },
  { file: "src/components/tools/mcp-call-card.tsx", contains: "ml-auto min-w-0 text-right wrap-anywhere outline-none", reason: SCRIPT_FOCUS },
  { file: "src/components/shell/app-shell.tsx", contains: "fixed inset-y-0 left-0 z-50", reason: "the phone drawer's panel, focused when it opens; its rows show the outline" },
  { file: "src/components/shell/app-shell.tsx", contains: "flex min-h-0 flex-1 flex-col outline-none", reason: "the main region the skip link focuses" },
  { file: "src/components/ui/dialog.tsx", contains: "fixed top-1/2 left-1/2 z-50", reason: "the dialog panel, focused itself when no control asks for first focus (slice 24b rebuilds it)" },
  { file: "src/components/ui/dropdown-menu.tsx", contains: "z-50 min-w-36", reason: "the menu panel; its rows draw an inset outline (slice 24b rebuilds it)" },
  { file: "src/components/ui/popover.tsx", contains: "z-50 origin-(--radix-popover-content-transform-origin)", reason: "the popover panel; its controls show the outline (slice 24b rebuilds it)" },
  { file: "src/components/ui/sheet.tsx", contains: "fixed inset-x-0 bottom-0 z-50", reason: "the sheet panel; its controls show the outline (slice 24b rebuilds it)" },
  { file: "src/components/chat/composer.tsx", contains: "block max-h-60 min-h-12", reason: WRAPPER },
  { file: "src/components/chat/message-editor.tsx", contains: "block max-h-[60vh] min-h-24", reason: EDITOR },
  { file: "src/components/chat/messages.tsx", contains: "block max-h-60 max-w-full resize-none", reason: EDITOR },
  { file: "src/components/chat/model-picker-panel.tsx", contains: "h-9 min-w-0 flex-1 bg-transparent text-field outline-none", reason: WRAPPER },
  { file: "src/components/settings/model-list.tsx", contains: "h-8 min-w-0 flex-1 bg-transparent text-field outline-none", reason: WRAPPER },
  { file: "src/components/chat/code-block.tsx", contains: "block max-h-[60vh] min-h-20", reason: EDITOR },
  { file: "src/components/genui/registry.tsx", contains: "outline-none", reason: "a code field in a box that marks focus with has-focus on its border" },
  { file: "src/components/shell/command-palette.tsx", contains: "h-12 flex-1 bg-transparent text-field outline-none", reason: "the palette's search field shows a caret, as every search box in a dialog does" },
];

// True when a class list turns the base outline off, bare or under a focus variant, with no other mark beside it.
export function removesOutlineWithoutMark(classes: string): boolean {
  const tokens = classes.split(/\s+/);
  if (!tokens.some((token) => /(?:^|:)outline-(?:none|hidden)$/.test(token))) return false;
  return !tokens.some((token) => OTHER_MARK.test(token));
}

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
      if (!removesOutlineWithoutMark(classes)) continue;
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

test("an outline removal needs a real replacement mark beside it", () => {
  // Removing the outline under a focus variant is still a removal, and a removal is not its own replacement.
  assert.equal(removesOutlineWithoutMark("focus-visible:outline-none"), true);
  assert.equal(removesOutlineWithoutMark("outline-none focus-visible:outline-none"), true);
  assert.equal(removesOutlineWithoutMark("focus:outline-hidden rounded-md"), true);
  assert.equal(removesOutlineWithoutMark("outline-none focus-visible:outline-offset-2"), true);
  assert.equal(removesOutlineWithoutMark("outline-none"), true);
  // A fill, a border, a text color or an outline of its own is a mark.
  assert.equal(removesOutlineWithoutMark("outline-none focus-visible:bg-fill-selected"), false);
  assert.equal(removesOutlineWithoutMark("outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2"), false);
  assert.equal(removesOutlineWithoutMark("focus-visible:outline-none focus-visible:border-brand"), false);
  assert.equal(removesOutlineWithoutMark("rounded-md text-sm"), false);
});
