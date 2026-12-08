"use client";

import { TABULAR_ADVANCES, TABULAR_CHARS, TEXT_ADVANCES, TEXT_CHARS } from "./text-widths";

// The width of a diagram's text for its layout. A diagram's height follows its text (a name that wraps, icons over
// names, a path in a row or a column), so a width that changed when the interface face finished loading would move
// everything under a saved or shared diagram. The face's own widths for its Latin characters (text-widths.ts, read from
// the font file), and the fallback faces' for any other, which are local and the same before and after the face loads.
// The drawings set `text-rendering: geometricPrecision`, so a browser draws the text at these advances at every size
// (hinting would round each one to a whole pixel and widen a long label by up to 4%).

const INDEX = new Map([...TEXT_CHARS].map((char, i) => [char, i]));
const TABULAR = new Map([...TABULAR_CHARS].map((char, i) => [char, i]));
const WEIGHTS = Object.keys(TEXT_ADVANCES).map(Number);
const FALLBACK = '"Schibsted Grotesk Fallback", ui-sans-serif, system-ui, sans-serif';
const others = new Map<string, number>();
let context: CanvasRenderingContext2D | null = null;

function other(char: string, weight: number) {
  const key = `${weight} ${char}`;
  let em = others.get(key);
  if (em === undefined) {
    context ??= typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
    if (!context) return 0.6;
    context.font = `${weight} 100px ${FALLBACK}`;
    em = context.measureText(char).width / 100;
    if (others.size >= 5_000) others.clear();
    others.set(key, em);
  }
  return em;
}

/** The width of `text` drawn at `size` px and `weight` in the interface face, with tabular figures when `tabular`. */
export function diagramTextWidth(text: string, size: number, weight: number, tabular = false) {
  const nearest = WEIGHTS.reduce((best, each) => (Math.abs(each - weight) < Math.abs(best - weight) ? each : best));
  const advances = TEXT_ADVANCES[nearest];
  const figures = TABULAR_ADVANCES[nearest];
  let em = 0;
  for (const char of text) {
    const t = tabular ? TABULAR.get(char) : undefined;
    const i = INDEX.get(char);
    em += t !== undefined ? figures[t] / 1000 : i === undefined ? other(char, nearest) : advances[i] / 1000;
  }
  return em * size;
}
