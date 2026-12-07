import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { GLOBALS_CSS_PATH, parseCss } from "./css-tokens";

// The serif reply is four Latin files of Newsreader (400 and 600, upright and italic) plus the Latin Extended and Vietnamese
// files of the same four styles. Font synthesis is off, so a weight with no file draws the nearest one: the reply's bold and
// heading tokens must name a weight a file provides, or the type scale would promise 620 and 650 and show 600.

const root = parseCss(readFileSync(GLOBALS_CSS_PATH, "utf8"));
const faces = root.children.filter((node) => node.prelude === "@font-face" && /Newsreader"?$/.test(node.declarations.get("font-family") ?? "") && !/Fallback/.test(node.declarations.get("font-family") ?? ""));
const fileOf = (face: (typeof faces)[number]) => /url\("\/fonts\/([^"]+)"\)/.exec(face.declarations.get("src") ?? "")?.[1] ?? "";
const block = (prelude: string) => root.children.find((node) => node.prelude === prelude)?.declarations ?? new Map<string, string>();

function covers(range: string, codePoint: number) {
  return range.split(",").some((part) => {
    const [from, to = from] = part.trim().replace(/^U\+/i, "").split("-").map((hex) => parseInt(hex, 16));
    return codePoint >= from && codePoint <= (to ?? from);
  });
}

test("Newsreader is declared as Latin, Latin Extended and Vietnamese files, each in four styles", () => {
  const files = faces.map(fileOf).sort();
  const expected = ["latin", "latin-ext", "vietnamese"].flatMap((subset) => [400, 600].flatMap((weight) => ["normal", "italic"].map((style) => `newsreader-${subset}-${weight}-${style}.woff2`))).sort();
  assert.deepEqual(files, expected);
  for (const file of files) assert.ok(existsSync(`public/fonts/${file}`), `public/fonts/${file} is missing`);
});

test("the Latin Extended and Vietnamese files carry the fontsource unicode-range, so a page downloads them only when it needs them", () => {
  const ranged = faces.filter((face) => /latin-ext|vietnamese/.test(fileOf(face)));
  assert.equal(ranged.length, 8);
  for (const face of ranged) assert.ok(face.declarations.get("unicode-range"), `${fileOf(face)} has no unicode-range`);
  const range = (subset: string) => faces.find((face) => fileOf(face).includes(`-${subset}-400-normal`))?.declarations.get("unicode-range") ?? "";
  // "ế" in tiếng, and Ł and ź in Łódź, are not in the Latin file; the Extended and Vietnamese files cover them.
  assert.ok(covers(range("vietnamese"), 0x1ebf), "Vietnamese lacks ế");
  assert.ok(covers(range("latin-ext"), 0x0141) && covers(range("latin-ext"), 0x017a), "Latin Extended lacks Ł or ź");
  // The Latin file has no unicode-range and stays declared first, so the ranged files win for the letters they cover.
  const order = faces.map(fileOf);
  assert.ok(order.findIndex((file) => file.includes("-latin-400-normal")) < order.findIndex((file) => file.includes("-latin-ext-400-normal")));
});

test("in serif mode the reply's bold and heading weights are weights a loaded file provides", () => {
  const provided = new Set(faces.map((face) => Number(face.declarations.get("font-weight"))));
  assert.deepEqual([...provided].sort(), [400, 600]);
  const serif = block(':root[data-reply-font="serif"]');
  for (const token of ["--font-weight-read-bold", "--font-weight-heading"]) {
    assert.ok(provided.has(Number(serif.get(token))), `${token} is ${serif.get(token) ?? "not set"} for the serif reply; the files provide ${[...provided].join(" and ")}`);
  }
});

test("a heading size takes its weight from the heading token, so the serif override reaches it", () => {
  const theme = root.children.find((node) => node.prelude === "@theme")?.declarations ?? new Map<string, string>();
  for (const size of ["h1", "h2", "h3"]) assert.equal(theme.get(`--text-${size}--font-weight`), "var(--font-weight-heading)");
});
