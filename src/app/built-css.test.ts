import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import tailwind from "@tailwindcss/postcss";
import postcss from "postcss";

// Compiles src/app/globals.css with the repo's Tailwind and a fixed list of utilities, so a token that emits no rule,
// a shadow inlined into its utility (a light override would never apply), a var() of an undefined property or a
// property that reads itself fails here before it reaches a screen.

const UTILITIES = [
  "text-person", "text-activity", "text-cell", "text-title", "text-wordmark", "text-meta", "text-prose", "text-field", "text-code", "text-2xs",
  "text-h1", "text-h2", "text-h3", "text-h4", "text-h5", "text-h6",
  "font-ui", "font-ui-strong", "font-label", "font-read", "font-read-bold", "font-heading", "font-title", "font-sans", "font-mono", "font-reply",
  "bg-background", "bg-sidebar", "bg-card", "bg-popover", "bg-sunken", "bg-overlay", "bg-primary", "text-primary-foreground",
  "text-foreground", "text-muted-foreground", "text-tertiary", "text-on-brand", "border-border", "border-border-strong", "border-line", "border-line-strong",
  "bg-fill-hover", "bg-fill-selected", "bg-fill-press", "bg-fill-disabled",
  "bg-brand", "text-brand", "decoration-brand", "outline-brand", "fill-brand", "stroke-brand", "before:bg-brand",
  "text-destructive", "bg-destructive", "outline-destructive", "text-success", "bg-success", "text-warning", "bg-warning",
  "bg-data-1", "bg-data-2", "bg-data-3", "bg-data-4", "bg-data-5",
  "ease-out", "ease-out-strong", "ease-move", "ease-standard", "ease-pop", "ease-snap", "duration-(--dur-3)",
  "shadow-float", "shadow-tooltip", "shimmer", "shimmer-text", "scrollbar-thin", "tabular-nums",
  "max-w-chat", "max-w-figure", "rounded-sm", "rounded-md", "rounded-lg", "rounded-xl", "min-h-touch",
];
const ALLOWED_UNDEFINED = [/^--tw-/, /^--radix-/, /^--font-(schibsted|newsreader|commit-mono)$/];

let built: Promise<string> | null = null;
function build() {
  built ??= (async () => {
    const file = path.join(process.cwd(), "src/app/globals.css");
    const source = fs.readFileSync(file, "utf8").replace('@import "tailwindcss";', '@import "tailwindcss" source(none);');
    const input = `${source}\n@source inline(${JSON.stringify(UTILITIES.join(" "))});\n`;
    const result = await postcss([tailwind({ base: process.cwd() })]).process(input, { from: file });
    return result.css;
  })();
  return built;
}

const escape = (name: string) => name.replace(/[:()/.[\]-]/g, (char) => (char === "-" ? "-" : `\\${char}`));

test("every token utility emits a rule", async () => {
  const css = await build();
  const missing = UTILITIES.filter((name) => {
    const selector = `.${escape(name)}`;
    return !css.includes(`${selector} {`) && !css.includes(`${selector}:`) && !css.includes(`${selector},`);
  });
  assert.deepEqual(missing, []);
});

test("the floating shadows read their variable, so the light set can change them", async () => {
  const css = await build();
  for (const name of ["shadow-float", "shadow-tooltip"]) {
    const rule = new RegExp(`\\.${name} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
    assert.match(rule, new RegExp(`var\\(--${name}\\)`), `.${name} is ${rule.trim() || "missing"}`);
  }
});

test("no var() names an undefined property and no property reads itself", async () => {
  const css = await build();
  const defined = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]));
  // A var() with a fallback is safe when its property is undefined; Tailwind's preflight reads several that way.
  const undefinedNames = [...new Set([...css.matchAll(/var\((--[\w-]+)\)/g)].map((match) => match[1]))].filter(
    (name) => !defined.has(name) && !ALLOWED_UNDEFINED.some((allowed) => allowed.test(name)),
  );
  assert.deepEqual(undefinedNames, []);
  const selfReferences = [...css.matchAll(/(--[\w-]+)\s*:([^;}]*)/g)].filter(([, name, value]) => value.includes(`var(${name})`) || value.includes(`var(${name},`)).map(([, name]) => name);
  assert.deepEqual([...new Set(selfReferences)], []);
});
