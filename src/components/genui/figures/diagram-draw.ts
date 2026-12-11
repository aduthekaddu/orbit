"use client";

import type { Point } from "@/lib/genui/diagram-layout";

// Drawing helpers the diagrams share: their lines and arrowheads as SVG paths on the pixel grid, the motion tokens in
// ms, and the stroke draw-in.

const at = (value: number) => Math.round(value) + 0.5;

/** An orthogonal route as straight runs. */
export function linePath(points: readonly Point[]) {
  return points.map(([x, y], i) => `${i ? "L" : "M"}${at(x)},${at(y)}`).join("");
}

/** An orthogonal route whose corners round by 6 px. */
export function roundedPath(points: readonly Point[]) {
  const r = (value: number) => Number(value.toFixed(2));
  let d = `M${r(points[0][0] + 0.5)},${r(points[0][1] + 0.5)}`;
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i];
    if (i < points.length - 1) {
      const [px, py] = points[i - 1];
      const [nx, ny] = points[i + 1];
      const radius = Math.min(6, Math.hypot(x - px, y - py) / 2, Math.hypot(nx - x, ny - y) / 2);
      const ax = x - Math.sign(x - px) * radius;
      const ay = y - Math.sign(y - py) * radius;
      const bx = x + Math.sign(nx - x) * radius;
      const by = y + Math.sign(ny - y) * radius;
      d += `L${r(ax + 0.5)},${r(ay + 0.5)}Q${r(x + 0.5)},${r(y + 0.5)} ${r(bx + 0.5)},${r(by + 0.5)}`;
    } else d += `L${r(x + 0.5)},${r(y + 0.5)}`;
  }
  return d;
}

/** A small filled arrowhead at the route's end, 7 px long. */
export function arrowHead(points: readonly Point[], length = 7, half = 3.5) {
  const [x1, y1] = points[points.length - 2];
  const [x2, y2] = points[points.length - 1];
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const bx = x2 - Math.cos(angle) * length;
  const by = y2 - Math.sin(angle) * length;
  const nx = -Math.sin(angle) * half;
  const ny = Math.cos(angle) * half;
  const r = (value: number) => Number((value + 0.5).toFixed(2));
  return `M${r(x2)},${r(y2)}L${r(bx + nx)},${r(by + ny)}L${r(bx - nx)},${r(by - ny)}Z`;
}

/** A motion token in ms, read live so reduced motion applies; `fallback` when the page has none. */
export function tokenMs(name: string, fallback: number) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (!value) return fallback;
  return value.endsWith("ms") ? parseFloat(value) : parseFloat(value) * 1000;
}

/** A motion curve token, for the Web Animations API, which cannot read a CSS variable; `ease-out` when the page has none. */
export function cssCurve(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "ease-out";
}

/**
 * Draws a stroke in from its start (proto/figures/js/figure.js traceIn): a path measured as length 1 while the dash runs,
 * as it was once the animation ends or is finished early.
 */
export function traceIn(path: Element | null, timing: { duration: number; easing?: string; delay?: number }) {
  if (!(path instanceof SVGGeometryElement)) return null;
  path.setAttribute("pathLength", "1");
  const animation = path.animate([{ strokeDasharray: "1 2", strokeDashoffset: 1.002 }, { strokeDasharray: "1 2", strokeDashoffset: 0 }], { ...timing, fill: "backwards" });
  const done = () => path.removeAttribute("pathLength");
  animation.finished.then(done, done);
  return animation;
}
