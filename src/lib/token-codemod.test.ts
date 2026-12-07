import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

// The rules in scripts/codemod/token-map.mjs, by the position a class or a token can take in the source. The map is
// plain JavaScript under scripts/, so it is loaded at run time.

type Rewrite = { text: string; unmapped: { line: number; token: string }[]; counts: Record<string, number>; addedBorders: number };
type TokenMap = { rewriteSource: (source: string, kind: "js" | "css") => Rewrite };

const load = async (): Promise<TokenMap> => import(pathToFileURL(path.join(process.cwd(), "scripts/codemod/token-map.mjs")).href);

const CASES: [string, string, "js" | "css"][] = [
  ['className="hover:bg-accent group-hover:bg-accent peer-hover:bg-accent"', 'className="hover:bg-fill-hover group-hover:bg-fill-hover peer-hover:bg-fill-hover"', "js"],
  ['className="bg-accent focus:bg-accent focus-visible:bg-accent data-[highlighted]:bg-accent data-[selected=true]:bg-accent data-[state=on]:bg-accent/60"', 'className="bg-fill-selected focus:bg-fill-selected focus-visible:bg-fill-selected data-[highlighted]:bg-fill-selected data-[selected=true]:bg-fill-selected data-[state=on]:bg-fill-selected/60"', "js"],
  ['cn("text-accent-foreground", { "hover:bg-accent": on })', 'cn("text-foreground", { "hover:bg-fill-hover": on })', "js"],
  ['"bg-sun text-sun/80 fill-sun stroke-sun decoration-sun/50 before:bg-sun hover:decoration-sun"', '"bg-brand text-brand/80 fill-brand stroke-brand decoration-brand/50 before:bg-brand hover:decoration-brand"', "js"],
  ['"bg-surface-raised bg-surface-sunken/50 bg-canvas text-positive bg-positive text-negative"', '"bg-card bg-sunken/50 bg-sunken text-success bg-success text-destructive"', "js"],
  ['"outline-none focus-visible:ring-focus focus-visible:ring-ring/50 text-sm"', '"text-sm"', "js"],
  ['"has-focus-visible:ring-focus has-focus-visible:ring-ring/25 outline-none rounded-md"', '"rounded-md"', "js"],
  ['"sr-only focus:not-sr-only focus:outline-none focus:ring-focus focus:ring-ring/50"', '"sr-only focus:not-sr-only"', "js"],
  ['"rounded-md focus-visible:outline-hidden focus-visible:ring-focus focus-visible:ring-ring/50"', '"rounded-md"', "js"],
  ['"focus-visible:ring-focus focus-visible:ring-ring/50 focus-visible:ring-inset outline-none"', '"focus-visible:outline-offset-[-2px]"', "js"],
  ['"border focus-visible:border-ring outline-none focus-visible:ring-focus focus-visible:ring-ring/50 aria-invalid:ring-destructive/20"', '"border aria-invalid:outline-2 aria-invalid:outline-offset-2 aria-invalid:outline-destructive"', "js"],
  ['"transition-colors duration-150 ease-orbit"', '"transition-colors duration-150 ease-out"', "js"],
  ['"rounded-lg border bg-card shadow-card"', '"rounded-lg border bg-card"', "js"],
  ['"rounded-lg bg-card shadow-card"', '"rounded-lg bg-card border"', "js"],
  ['"num text-meta"', '"tabular-nums text-meta"', "js"],
  ['"font-serif"', '"font-reply"', "js"],
  ['"bg-[color-mix(in_oklab,var(--tile)_20%,var(--background))] text-[color-mix(in_oklab,var(--tile)_65%,var(--foreground))]"', '"bg-[color-mix(in_oklab,var(--tile)_20%,var(--bg-page))] text-[color-mix(in_oklab,var(--tile)_65%,var(--ink))]"', "js"],
  ['style={{ color: "var(--muted-foreground)", border: "1px solid var(--border)", background: "var(--surface-sunken)" }}', 'style={{ color: "var(--ink-2)", border: "1px solid var(--line)", background: "var(--bg-sunken)" }}', "js"],
  ['"var(--card) var(--popover) var(--border-strong) var(--canvas) var(--surface-raised) var(--sun)"', '"var(--bg-raised) var(--bg-raised) var(--line-strong) var(--bg-sunken) var(--bg-raised) var(--accent)"', "js"],
  ['"var(--positive) var(--negative) var(--chart-1) var(--chart-5) var(--syntax-keyword) var(--syntax-comment)"', '"var(--status-success) var(--status-error) var(--data-1) var(--data-5) var(--syn-keyword) var(--syn-comment)"', "js"],
  ['"var(--font-geist-sans) var(--font-geist-mono) var(--font-source-serif)"', '"var(--font-schibsted) var(--font-commit-mono) var(--font-newsreader)"', "js"],
  ["const variants = cva(\"base\", { variants: { tone: { quiet: \"hover:bg-accent\" } }, compoundVariants: [{ tone: \"quiet\", class: \"bg-surface-raised\" }] });", "const variants = cva(\"base\", { variants: { tone: { quiet: \"hover:bg-fill-hover\" } }, compoundVariants: [{ tone: \"quiet\", class: \"bg-card\" }] });", "js"],
  ["const a = `hover:bg-accent ${open ? \"bg-sun\" : \"\"} shadow-card border`;", "const a = `hover:bg-fill-hover ${open ? \"bg-brand\" : \"\"} border`;", "js"],
  [".row { @apply hover:bg-accent shadow-card; color: var(--muted-foreground); }", ".row { @apply hover:bg-fill-hover border; color: var(--ink-2); }", "css"],
  ['const num = 3; // bg-accent in a comment stays', 'const num = 3; // bg-accent in a comment stays', "js"],
  // An arbitrary value that names the old hover fill would now paint the brand color, so it becomes the fill token; an
  // arbitrary value that names the old brand variable becomes the brand utility, so no rule outputs `[var(--accent)]`.
  ['"bg-[var(--accent)] hover:bg-[var(--accent)] data-[selected=true]:bg-[var(--accent)]/50"', '"bg-fill-selected hover:bg-fill-hover data-[selected=true]:bg-fill-selected/50"', "js"],
  ['"bg-[var(--sun)] text-[var(--sun)]/80 border-[var(--sun)]"', '"bg-brand text-brand/80 border-brand"', "js"],
  // An opacity written in brackets is still an opacity.
  ['"hover:bg-accent/[35%] bg-sun/[0.3] bg-accent/60"', '"hover:bg-fill-hover/[35%] bg-brand/[0.3] bg-fill-selected/60"', "js"],
  // A string that reads as a sentence is not a class list, so a word that is also a class name stays.
  ['const message = "Type num to continue";', 'const message = "Type num to continue";', "js"],
  ['const help = "Use the num key, then press Enter";', 'const help = "Use the num key, then press Enter";', "js"],
  ['const label = "The bg-accent class is old";', 'const label = "The bg-accent class is old";', "js"],
];

test("each rule rewrites its old spelling in every position a class can take", async () => {
  const { rewriteSource } = await load();
  for (const [before, after, kind] of CASES) assert.equal(rewriteSource(before, kind).text, after, before);
});

test("a second run changes nothing", async () => {
  const { rewriteSource } = await load();
  for (const [before, , kind] of CASES) {
    const once = rewriteSource(before, kind).text;
    assert.equal(rewriteSource(once, kind).text, once, before);
  }
});

test("a class built from parts or touching ${} is reported, never rewritten", async () => {
  const { rewriteSource } = await load();
  const source = ['const a = "hover:bg-" + tone;', "const b = `text-${tone} bg-accent`;", "const c = `bg-sun${suffix}`;", 'const d = "ring-ring ring-2 bg-info before:bg-info text-info var(--ring) var(--info) var(--orbit-sun) var(--hairline-hi)";'].join("\n");
  const result = rewriteSource(source, "js");
  assert.equal(result.text, source.replace("`text-${tone} bg-accent`", "`text-${tone} bg-fill-selected`"));
  assert.deepEqual(
    result.unmapped.map((hit) => `${hit.line} ${hit.token}`),
    ["1 hover:bg-", "2 text-${", "3 bg-sun${", "4 ring-ring", "4 ring-2", "4 bg-info", "4 before:bg-info", "4 text-info", "4 var(--ring)", "4 var(--info)", "4 var(--orbit-sun)", "4 var(--hairline-hi)"],
  );
});

test("the run counts each old name and each border it adds", async () => {
  const { rewriteSource } = await load();
  const result = rewriteSource('"rounded-lg bg-card shadow-card hover:bg-accent num" "bg-card shadow-card border"', "js");
  assert.equal(result.addedBorders, 1);
  assert.equal(result.counts["shadow-card"], 2);
  assert.equal(result.counts["bg-accent"], 1);
  assert.equal(result.counts.num, 1);
});

test("a ring pair whose color token touches ${} is reported and left whole", async () => {
  const { rewriteSource } = await load();
  const source = "const a = `outline-none focus-visible:ring-focus focus-visible:ring-ring${suffix} rounded-md`;";
  const result = rewriteSource(source, "js");
  assert.equal(result.text, source);
  assert.ok(result.unmapped.some((hit) => hit.token.startsWith("focus-visible:ring-ring")), JSON.stringify(result.unmapped));
});

test("--write leaves a .test.mjs file to be edited by hand", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "orbit-codemod-"));
  try {
    const file = path.join(dir, "fixture.test.mjs");
    const text = 'export const classes = "hover:bg-accent num";\n';
    writeFileSync(file, text);
    const out = execFileSync(process.execPath, ["scripts/codemod/tokens.mjs", "--write", file], { cwd: process.cwd(), encoding: "utf8" });
    assert.equal(readFileSync(file, "utf8"), text, out);
    assert.match(out, /refused \(edit by hand\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
