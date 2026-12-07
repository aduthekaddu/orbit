import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import test from "node:test";

// Slice 24a replaced Orbit's tokens with the prototype's. This scan fails on any old spelling in the app, the
// verify-orbit scenarios and the scripts, with the file, line and name. A pull request written against the old names
// fails here after a merge; run `node scripts/codemod/tokens.mjs --write <files>` on the files it changed.
// LEFTOVERS lists what later slices remove, each with its owner. An entry that no longer matches fails, so the slice
// that removes a leftover deletes its entry.

const SCANNED = ["src/**/*.{ts,tsx,mjs,js,css,svg}", ".agents/skills/verify-orbit/**/*.{mjs,js}", "scripts/**/*.{ts,mjs,js,sh}"];
const SKIPPED = [
  /^src\/vendor\//,
  /^scripts\/codemod\//,
  /^src\/lib\/(legacy-names|token-codemod)\.test\.ts$/,
  // Scanners whose fixtures name the old spelling they reject.
  /^src\/lib\/(motion-ease|focus-ring)\.test\.ts$/,
];

const OLD_COLORS = "accent|accent-foreground|sun|surface-raised|surface-sunken|canvas|positive|negative|info|skeleton|chart-[1-5]|ring";
const COLOR_PREFIXES = "bg|text|border|border-[trblxyse]|ring|ring-offset|outline|fill|stroke|decoration|from|via|to|divide|placeholder|caret|accent|shadow";
// An exact arbitrary value that names the old hover fill (--accent) now paints the brand color.
const OLD_ARBITRARY = /^(?:bg|text|border|ring|outline|fill|stroke|decoration|from|via|to|divide|placeholder|caret|shadow)-\[var\(--accent\)\]$/;
const OLD_UTILITY = new RegExp(`^(?:(?:${COLOR_PREFIXES})-(?:${OLD_COLORS})|ring-focus|ease-orbit|shadow-card|num|font-serif|outline-ring)$`);
const OLD_VARIABLES =
  "background|foreground|card|card-foreground|popover|popover-foreground|primary|primary-foreground|secondary|secondary-foreground|muted|muted-foreground|accent-foreground|destructive|border|border-strong|input|ring|ring-width-focus|sun|overlay|canvas|surface-sunken|surface-raised|positive|negative|warning|info|skeleton|skeleton-highlight|chart-[1-5]|syntax-[a-z]+|orbit-[a-z]+|hairline-[a-z]+|shadow-(?:card|highlight|drop|far|near)|chat-column|reply-font|font-geist-sans|font-geist-mono|font-source-serif|accent-preset-(?:sun|sky|rose|sand)|ease-orbit";
const OLD_VARIABLE = new RegExp(`(?<![\\w-])--(?:${OLD_VARIABLES})(?![\\w-])`, "g");
const STRING = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
const DYNAMIC_COLOR = new RegExp(`(?<![\\w-])(?:${COLOR_PREFIXES})-\\$\\{`, "g");
const OLD_ORANGE = /#(?:ff9e5e|c85a1c|cf5f22|ad4316)\b/gi;
const BRAND_BAR = /(?<![\w-])(?:[\w-]+:)*before:bg-brand(?:\/\d+)?(?![\w-])/g;
const JS_RING = /0 0 0 \d+px var\(--(?:sun|accent)\)/g;

type Hit = { file: string; line: number; name: string; text: string };
type Leftover = { file: string; name: RegExp; slice: string };

// Code, JSON and identifiers keep the mono face. A label, a timestamp, a model name or a number does not.
const CODE_FACE: { file: string; contains: string }[] = [
  { file: "src/app/globals.css", contains: "font-family: var(--font-mono)" },
  { file: "src/components/share/share-dialog.tsx", contains: "px-3 font-mono text-meta leading-9 select-all" },
  { file: "src/components/tools/mcp-call-card.tsx", contains: "font-mono" },
  { file: "src/components/tools/mcp-servers.tsx", contains: "font-mono" },
  { file: "src/components/tools/code-run.tsx", contains: "font-mono" },
  { file: "src/components/tools/tools-list.tsx", contains: "font-mono text-sm font-medium break-all" },
  { file: "src/components/tools/generic-output.tsx", contains: "font-mono" },
  { file: "src/components/artifacts/artifact-panel.tsx", contains: "font-mono text-code" },
  { file: "src/components/artifacts/artifact-diff.tsx", contains: "font-mono text-code" },
  { file: "src/components/admin/account-settings.tsx", contains: "font-mono" },
  { file: "src/components/genui/registry.tsx", contains: "font-mono text-code" },
  { file: "src/components/genui/render-ui.tsx", contains: "font-mono text-code" },
  { file: "src/components/chat/code-block.tsx", contains: "font-mono text-field" },
  { file: "src/components/chat/markdown-elements.tsx", contains: "font-mono" },
  { file: "src/components/chat/highlighted-code.tsx", contains: "font-mono text-code" },
];

const LEFTOVERS: Leftover[] = [
  { file: "src/app/globals.css", name: /--hairline-/, slice: "26, 27, 31, 32 (the slice that removes the last hairline figure)" },
  { file: "src/components/chat/reply-label.tsx", name: /^font-mono$/, slice: "27" },
  { file: "src/components/chat/code-block.tsx", name: /^font-mono$/, slice: "27" },
  { file: "src/components/chat/model-picker.tsx", name: /^font-mono$/, slice: "28" },
  { file: "src/components/tools/run-card.tsx", name: /^font-mono$/, slice: "29" },
  { file: "src/components/admin/admin-form.tsx", name: /^font-mono$/, slice: "31" },
  { file: "src/components/share/shared-thread.tsx", name: /^font-mono$/, slice: "32" },
  { file: "src/components/auth/auth-demo.css", name: /^#/, slice: "32" },
  { file: "src/app/icon.svg", name: /^#/, slice: "26" },
  // The active row's brand bar in the sidebar and the library. The brand dots that later slices also drop (thread map
  // 27, tools sheet 26, the select's check 24b) are plain bg-brand, which Send uses too, so the scan cannot list them.
  { file: "src/components/chat/chat-row-menu.tsx", name: /before:bg-brand/, slice: "26" },
  { file: "src/components/artifacts/artifact-list.tsx", name: /before:bg-brand/, slice: "30" },
  { file: "src/components/chat/thread.tsx", name: /0 0 0 \d+px var\(--accent\)/, slice: "27" },
  // The sandboxed artifact document sets its own --background, --ring and the rest from ARTIFACT_THEME_TOKENS.
  { file: "src/lib/artifacts/document.ts", name: /^--/, slice: "none: the frame's own variables" },
  { file: "src/lib/artifacts/document.test.ts", name: /^--/, slice: "none: the frame's own variables" },
];

const lineOf = (source: string, index: number) => source.slice(0, index).split("\n").length;

function utilityOf(token: string): string {
  let depth = 0;
  let last = 0;
  for (let i = 0; i < token.length; i += 1) {
    if (token[i] === "[" || token[i] === "(") depth += 1;
    else if (token[i] === "]" || token[i] === ")") depth -= 1;
    else if (token[i] === ":" && depth === 0) last = i + 1;
  }
  return token.slice(last).replace(/^!|!$/g, "").replace(/\/(?:[\w.]+|\[[^\]]*\]|\([^)]*\))$/, "");
}

export function findLegacyNames(file: string, source: string): Hit[] {
  const hits: Hit[] = [];
  const add = (index: number, name: string, text: string) => hits.push({ file, line: lineOf(source, index), name, text });
  // Faces and brand bars are judged where the interface is built, not in tests that list utilities.
  const component = file.startsWith("src/") && !/\.test\.tsx?$/.test(file);
  const classSources = file.endsWith(".css") ? [...source.matchAll(/@apply([^;]*);/g)].map((match) => ({ index: match.index, text: match[1] })) : [...source.matchAll(STRING)].map((match) => ({ index: match.index, text: match[0].slice(1, -1) }));
  for (const { index, text } of classSources) {
    for (const token of text.split(/\s+/).filter(Boolean)) {
      const utility = utilityOf(token);
      if (OLD_UTILITY.test(utility) || OLD_ARBITRARY.test(utility)) add(index, token, text);
      if (component && utility === "font-mono" && !CODE_FACE.some((entry) => entry.file === file && text.includes(entry.contains))) add(index, "font-mono", text);
    }
    for (const match of text.matchAll(DYNAMIC_COLOR)) add(index, match[0], text);
    if (component) for (const match of text.matchAll(BRAND_BAR)) add(index, match[0], text);
  }
  for (const match of source.matchAll(OLD_VARIABLE)) add(match.index, match[0], source.slice(match.index, match.index + 40));
  if (file.startsWith("src/")) for (const match of source.matchAll(OLD_ORANGE)) add(match.index, match[0], "the old orange accent");
  for (const match of source.matchAll(JS_RING)) add(match.index, match[0], "a focus ring painted by script");
  return hits;
}

test("the scan finds old names in classes, variables, @apply and dynamic class parts", () => {
  const source = [
    'const a = "hover:bg-accent text-accent-foreground data-[state=on]:bg-sun/20 ring-focus";',
    'const b = cn({ "focus-visible:ring-ring/50": on }, `bg-surface-raised ${x}`, "bg-" + tone, `text-${tone}`);',
    'const c = "num ease-orbit shadow-card font-serif text-positive bg-negative";',
    'const d = "var(--background) var(--sun) var(--chart-3) var(--syntax-keyword) var(--font-geist-sans)";',
    'const e = "bg-brand text-brand bg-fill-hover text-foreground bg-card font-reply tabular-nums";',
  ].join("\n");
  const names = findLegacyNames("x.tsx", source).map((hit) => hit.name);
  assert.deepEqual(names, [
    "hover:bg-accent", "text-accent-foreground", "data-[state=on]:bg-sun/20", "ring-focus",
    "focus-visible:ring-ring/50", "bg-surface-raised", "text-${",
    "num", "ease-orbit", "shadow-card", "font-serif", "text-positive", "bg-negative",
    "--background", "--sun", "--chart-3", "--syntax-keyword", "--font-geist-sans",
  ]);
  assert.deepEqual(findLegacyNames("x.css", ".a { @apply border-border outline-ring/50; }").map((hit) => hit.name), ["outline-ring/50"]);
});

test("no old token name is left outside the permitted leftovers", () => {
  const files = [...new Set(SCANNED.flatMap((pattern) => globSync(pattern)))].filter((file) => !SKIPPED.some((skip) => skip.test(file))).sort();
  assert.ok(files.length > 300, `the scan found only ${files.length} files; check SCANNED`);
  const used = new Set<Leftover>();
  const problems: string[] = [];
  for (const file of files) {
    for (const hit of findLegacyNames(file, readFileSync(file, "utf8"))) {
      const leftover = LEFTOVERS.find((entry) => entry.file === file && entry.name.test(hit.name));
      if (leftover) used.add(leftover);
      else problems.push(`${hit.file}:${hit.line} ${hit.name}`);
    }
  }
  for (const entry of LEFTOVERS) if (!used.has(entry)) problems.push(`LEFTOVERS lists ${entry.name} in ${entry.file} (slice ${entry.slice}), which no longer matches. Delete the entry.`);
  assert.deepEqual(problems, []);
});

test("the scan sees an opacity in brackets and an arbitrary value that names the old hover fill", () => {
  const source = ['const a = "hover:bg-accent/[35%] bg-sun/[0.3] text-negative/[40%]";', 'const b = "bg-[var(--accent)] hover:bg-[var(--accent)]/50 shadow-[0_0_0_2px_var(--accent)]";', 'const c = "bg-brand/[35%] bg-fill-hover/[35%]";'].join("\n");
  assert.deepEqual(
    findLegacyNames("x.tsx", source).map((hit) => hit.name),
    ["hover:bg-accent/[35%]", "bg-sun/[0.3]", "text-negative/[40%]", "bg-[var(--accent)]", "hover:bg-[var(--accent)]/50"],
  );
});
