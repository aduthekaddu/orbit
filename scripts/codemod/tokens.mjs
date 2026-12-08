#!/usr/bin/env node
// Slice 24a token codemod. Safe to run twice: the second run finds nothing.
//
//   node scripts/codemod/tokens.mjs --check [paths...]   counts each old name, lists unmapped hits, exits 1 if a file would change
//   node scripts/codemod/tokens.mjs --write [paths...]   rewrites the files in place
//
// Paths default to src, .agents/skills/verify-orbit and scripts. It skips src/vendor, docs, node_modules, this folder,
// src/app/globals.css (hand-written), the artifact frame's document (its --background and the rest are the frame's own
// variables) and the four tests whose fixtures name the old spellings on purpose. --write refuses test and
// scenario files, which are edited by hand; --check still reports their hits.
import fs from "node:fs";
import path from "node:path";
import { rewriteSource } from "./token-map.mjs";

const ROOTS = ["src", ".agents/skills/verify-orbit", "scripts"];
const EXTENSIONS = new Set([".ts", ".tsx", ".mjs", ".js", ".css"]);
const SKIPPED = [/^src\/vendor\//, /^docs\//, /(^|\/)node_modules\//, /^scripts\/codemod\//, /^src\/app\/globals\.css$/, /^src\/lib\/artifacts\/document\.ts$/, /^src\/lib\/(token-codemod|legacy-names|focus-ring|motion-ease)\.test\.ts$/];
const HAND_EDITED = [/\.test\.[mc]?[jt]sx?$/, /^\.agents\/skills\/verify-orbit\/scenarios\//];

const [mode, ...given] = process.argv.slice(2);
if (mode !== "--check" && mode !== "--write") {
  console.error("usage: node scripts/codemod/tokens.mjs --check|--write [paths...]");
  process.exit(2);
}

function walk(target) {
  const stat = fs.statSync(target);
  if (stat.isFile()) return [target];
  return fs.readdirSync(target, { withFileTypes: true }).flatMap((entry) => walk(path.join(target, entry.name)));
}

const files = (given.length ? given : ROOTS)
  .flatMap((target) => walk(target))
  .map((file) => path.relative(process.cwd(), path.resolve(file)).split(path.sep).join("/"))
  .filter((file) => EXTENSIONS.has(path.extname(file)) && !SKIPPED.some((skip) => skip.test(file)))
  .sort();

const totals = new Map();
const perName = new Map();
const unmapped = [];
const changed = [];
const refused = [];
let addedBorders = 0;
for (const file of files) {
  const source = fs.readFileSync(file, "utf8");
  const result = rewriteSource(source, path.extname(file) === ".css" ? "css" : "js");
  for (const [name, count] of Object.entries(result.counts)) {
    totals.set(name, (totals.get(name) ?? 0) + count);
    perName.set(name, (perName.get(name) ?? new Set()).add(file));
  }
  for (const hit of result.unmapped) unmapped.push(`UNMAPPED ${file}:${hit.line} ${hit.token}`);
  if (result.text === source) continue;
  if (mode === "--write" && HAND_EDITED.some((pattern) => pattern.test(file))) {
    refused.push(file);
    continue;
  }
  addedBorders += result.addedBorders;
  changed.push(file);
  if (mode === "--write") fs.writeFileSync(file, result.text);
}

for (const [name, count] of [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) console.log(`${String(count).padStart(5)} ${name} in ${perName.get(name).size} files`);
for (const line of unmapped) console.log(line);
console.log(`${files.length} files read; ${changed.length} ${mode === "--write" ? "written" : "would change"}; ${unmapped.length} unmapped; ${addedBorders} borders added where shadow-card left a surface with none`);
if (refused.length) console.log(`refused (edit by hand): ${refused.join(", ")}`);
if (mode === "--check" && changed.length) process.exit(1);
