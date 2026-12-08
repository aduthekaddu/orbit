"use client";

/**
 * Text measured in the interface face, for layouts that must know a label's width before they place it: margins from
 * the widest tick, a label inside its part when it fits. Browser only.
 */
let context: CanvasRenderingContext2D | null = null;
let svgText: SVGTextElement | null = null;
let family: string | null = null;

// A width depends only on the text, its size and weight, and the face, so each is measured once. Every figure on the
// page lays out again at each width step, and a number's width needs a layout of its own to read. A face that finishes
// loading changes every width, so the widths measured before it are dropped.
const widths = new Map<string, number>();
let watching = false;
function remembered(key: string, measure: () => number) {
  if (!watching && typeof document !== "undefined" && document.fonts) {
    watching = true;
    document.fonts.addEventListener("loadingdone", () => {
      widths.clear();
      family = null;
    });
  }
  let width = widths.get(key);
  if (width === undefined) {
    width = measure();
    if (widths.size >= 5_000) widths.clear();
    widths.set(key, width);
  }
  return width;
}

export function textWidth(text: string, size = 12.5, weight = 550): number {
  return remembered(`t${weight} ${size} ${text}`, () => {
    context ??= document.createElement("canvas").getContext("2d");
    if (!context) return text.length * size * 0.55;
    family ??= getComputedStyle(document.documentElement).getPropertyValue("--font-sans").trim() || "sans-serif";
    context.font = `${weight} ${size}px ${family}`;
    return context.measureText(text).width;
  });
}

/** A number as a drawing writes it, in tabular figures, which a canvas cannot set. */
export function numWidth(text: string, size = 12, weight = 450): number {
  return remembered(`n${weight} ${size} ${text}`, () => measureNumber(text, size, weight));
}

function measureNumber(text: string, size: number, weight: number): number {
  if (!svgText) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("aria-hidden", "true");
    svg.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;visibility:hidden";
    svgText = document.createElementNS("http://www.w3.org/2000/svg", "text");
    svgText.style.fontFamily = "var(--font-sans)";
    svgText.style.fontVariantNumeric = "tabular-nums";
    svg.append(svgText);
    document.body.append(svg);
  }
  svgText.style.fontSize = `${size}px`;
  svgText.style.fontWeight = String(weight);
  svgText.textContent = text;
  return svgText.getComputedTextLength();
}

/** The longest start of a label that fits `max` px, with an ellipsis when it had to be cut. The whole label stays in the readout and the Data view. */
export function fitText(text: string, max: number, size = 12.5, weight = 550): string {
  if (textWidth(text, size, weight) <= max) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (textWidth(`${text.slice(0, mid).trimEnd()}…`, size, weight) <= max) low = mid;
    else high = mid - 1;
  }
  return low > 0 ? `${text.slice(0, low).trimEnd()}…` : "";
}
