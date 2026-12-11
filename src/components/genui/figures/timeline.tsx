"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { datePosition, longDate, readTimelineDate, shortDate, type TimelineDate } from "@/lib/genui/timeline-dates";
import { cn } from "@/lib/utils";
import { actionsOf, FigureActions, FigureFrame } from "../figure-frame";
import { prefersReducedMotion, useClient, useFigureEnter, useMotionStop } from "../use-figure-enter";
import { stepOf, useElementWidth } from "../use-figure-size";
import { useFigureText } from "../use-figure-text";
import { cssCurve, tokenMs } from "./diagram-draw";
import { diagramTextWidth } from "./diagram-text";
import type { DrawingProps } from "./index";

// Timeline (proto/figures/js/timeline.js): a time axis with events as marks on it. Labels alternate above and below and
// move to a further tier instead of overlapping. Each kind has a hue and a shape (circle, diamond, square) and names
// itself on the date line; other events are rings. Hover, a tap, a drag or the arrow keys show an event's day and
// sentence in the status line. Too narrow for its labels, the axis runs down the page: gaps follow time, and a long
// empty stretch is cut short and drawn dashed.

type Kind = { id: string; label: string };
type Event = { date: string; title: string; kind?: string | null; detail?: string | null };
type TimelineProps = { title?: string | null; range: [string, string]; kinds?: Kind[] | null; events: Event[]; caption?: string | null };

type Shape = "circle" | "diamond" | "square" | "ring";
const SHAPES: Shape[] = ["circle", "diamond", "square"];
const HUES = [["var(--data-1)", "var(--data-1-edge)"], ["var(--data-2)", "var(--data-2-edge)"], ["var(--data-3)", "var(--data-3-edge)"]];
const DAYS_A_YEAR = 365.2425;
/** The narrowest drawing down the page; a narrower box scrolls it sideways. */
const LEAST_WIDTH = 240;

type Item = { source: number; event: Event; date: TimelineDate; t: number; kind: number; shape: Shape; dateText: string };
type Metrics = { label: number; tick: number; k: number };
type Placed = { cx: number; cy: number; lx: number; ly: number; side: "up" | "down" | null; lines: string[]; dateText: string; width: number };
type Tick = { x: number; label: string | null; labelX: number };
type Layout =
  | { mode: "across"; width: number; height: number; x0: number; x1: number; axisY: number; placed: Placed[]; ticks: Tick[] }
  | { mode: "down"; width: number; height: number; left: number; placed: Placed[]; breaks: [number, number][]; years: { y: number; label: string }[] };

const yearOf = (days: number) => days / DAYS_A_YEAR;
const px = (value: number) => Number(value.toFixed(2));

/** A label's width: its title and its date line, the wider of the two. */
function labelWidth(item: Item, metrics: Metrics) {
  return Math.ceil(Math.max(diagramTextWidth(item.event.title, metrics.label, 600), diagramTextWidth(item.dateText, metrics.tick, 450)));
}

/**
 * Across (proto/figures/js/timeline.js across()): each event a mark on the axis, its label on a leader line above or
 * below in turn. A label that would come within 16 px of another on its tier, or that a leader from further out would
 * cross, moves one tier out; a nearer label in the way slides aside along its tier if it still meets its own leader.
 */
function across(items: Item[], width: number, a: number, b: number, metrics: Metrics) {
  const x0 = 8, x1 = width - 8;
  const X = (t: number) => x0 + ((t - a) / (b - a)) * (x1 - x0);
  type Spot = { tier: number; cx: number; lx: number; rx: number; index: number };
  const placed: Record<"up" | "down", Spot[]> = { up: [], down: [] };
  const GAP = 16, CLEAR = 6, MAX_TIERS = 4;
  const ok = (side: "up" | "down", me: Spot, lx: number, rx: number) => lx >= x0 && rx <= x1 && me.cx >= lx + 2 && me.cx <= rx - 2
    && !placed[side].some((other) => other !== me && other.tier === me.tier && lx < other.rx + GAP && other.lx < rx + GAP)
    && !placed[side].some((other) => other !== me && other.tier > me.tier && other.cx > lx - CLEAR && other.cx < rx + CLEAR);
  const tryAt = (side: "up" | "down", tier: number, index: number, cx: number, lx: number, rx: number) => {
    const me = { tier, cx, lx, rx, index };
    if (!ok(side, me, lx, rx)) return null;
    const moves: [Spot, number][] = [];
    for (const other of placed[side].filter((spot) => spot.tier < tier && cx > spot.lx - CLEAR && cx < spot.rx + CLEAR)) {
      const shift = [cx - CLEAR - other.rx, cx + CLEAR - other.lx].sort((p, q) => Math.abs(p) - Math.abs(q)).find((d) => ok(side, other, other.lx + d, other.rx + d));
      if (shift === undefined) return null;
      moves.push([other, shift]);
    }
    return { me, moves };
  };
  let fits = true;
  const sides: ("up" | "down")[] = [];
  const spots: Spot[] = [];
  for (const [index, item] of items.entries()) {
    const cx = X(item.t);
    const w = labelWidth(item, metrics);
    const spans = [Math.min(x1 - w, Math.max(x0, cx - w / 2)), cx - 4, cx + 4 - w].map((lx) => [lx, lx + w] as const);
    let pick: { side: "up" | "down"; me: Spot; moves: [Spot, number][] } | null = null;
    for (const side of index % 2 === 0 ? (["up", "down"] as const) : (["down", "up"] as const)) {
      for (let tier = 0; tier < MAX_TIERS && !pick; tier++) {
        for (const [lx, rx] of spans) {
          const found = tryAt(side, tier, index, cx, lx, rx);
          if (found) {
            pick = { side, ...found };
            break;
          }
        }
      }
      if (pick) break;
    }
    if (!pick) {
      fits = false;
      pick = { side: index % 2 === 0 ? "up" : "down", me: { tier: MAX_TIERS - 1, cx, lx: spans[0][0], rx: spans[0][1], index }, moves: [] };
    }
    for (const [other, shift] of pick.moves) {
      other.lx += shift;
      other.rx += shift;
    }
    placed[pick.side].push(pick.me);
    sides[index] = pick.side;
    spots[index] = pick.me;
  }
  const tiers = (side: "up" | "down") => Math.max(1, ...placed[side].map((spot) => spot.tier + 1));
  return { fits, X, x0, x1, sides, spots, upN: tiers("up"), downN: tiers("down") };
}

/** The ticks of an axis from a to b (in years): years, months or days, the finest whose labels have room. */
function axisTicks(a: number, b: number, X: (t: number) => number, width: number, metrics: Metrics, stems: number[], axisRange: [number, number]): Tick[] {
  const room = Math.max(1, Math.floor(width / 44));
  const startDay = a * DAYS_A_YEAR, endDay = b * DAYS_A_YEAR;
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const years = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];
  const spanYears = b - a;
  let bounds: { t: number; label: string }[] = [];
  if (spanYears >= 2) {
    const step = years.find((each) => spanYears / each <= room) ?? 5000;
    // `a` and `b` are day counts over 365.2425, so a year's first day sits up to a few days off a whole number.
    for (let y = Math.ceil((a - 0.01) / step) * step; y <= b + 0.01; y += step) bounds.push({ t: yearStart(y), label: y < 0 ? `−${-y}` : String(y) });
  } else {
    // Months across a short range, with the year on January and on the first label; days across a very short one.
    const first = readTimelineDate(yearText(Math.floor(a))).ok ? Math.floor(a) : 0;
    const months: { t: number; label: string }[] = [];
    for (let y = first; y <= Math.ceil(b); y++) {
      for (let m = 1; m <= 12; m++) {
        const read = readTimelineDate(`${yearText(y)}-${String(m).padStart(2, "0")}`);
        if (!read.ok) continue;
        const t = yearOf(read.date.start);
        if (t >= a - 1e-9 && t <= b + 1e-9) months.push({ t, label: MONTHS[m - 1] + (m === 1 ? ` ${yearText(y)}` : "") });
      }
    }
    if (months.length >= 2) {
      const step = [1, 2, 3, 6].find((each) => months.length / each <= room) ?? 12;
      bounds = months.filter((_, i) => i % step === 0);
      if (bounds[0] && !/\d/.test(bounds[0].label)) bounds[0] = { ...bounds[0], label: `${bounds[0].label} ${yearText(Math.floor(bounds[0].t))}` };
    } else {
      const days = Math.round(endDay - startDay);
      const step = [1, 2, 7, 14].find((each) => days / each <= room) ?? 14;
      for (let day = Math.ceil(startDay); day <= endDay; day += step) bounds.push({ t: yearOf(day), label: String(day - Math.floor(startDay) + 1) });
    }
  }
  // A label sits in the middle of its stretch; a leader going down through it nudges it aside, or hides it.
  return bounds.map((bound, i) => {
    const x = Math.round(X(bound.t)) + 0.5;
    const next = bounds[i + 1]?.t ?? Infinity;
    if (next > b + 1e-9 && bound.t >= axisRange[1] - 1e-9) return { x, label: null, labelX: x };
    const w = diagramTextWidth(bound.label, metrics.tick, 450, true);
    const lo = X(bound.t) + 2, hi = X(Math.min(next, b)) - 2;
    const middle = X((bound.t + Math.min(next, b)) / 2);
    const clear = (c: number) => stems.every((sx) => sx < c - w / 2 - 5 || sx > c + w / 2 + 5);
    let at: number | undefined = middle;
    if (!clear(middle)) at = stems.flatMap((sx) => [sx - w / 2 - 6, sx + w / 2 + 6]).filter((c) => c - w / 2 >= lo && c + w / 2 <= hi && clear(c)).sort((p, q) => Math.abs(p - middle) - Math.abs(q - middle))[0];
    if (at === undefined || middle - w / 2 < X(a) - 8 || hi - lo < w) return { x, label: null, labelX: x };
    return { x, label: bound.label, labelX: at };
  });
}

const yearText = (year: number) => (year < 0 ? `-${String(-year).padStart(4, "0")}` : String(year).padStart(4, "0"));
const yearStart = (year: number) => {
  const read = readTimelineDate(yearText(year));
  return read.ok ? yearOf(read.date.start) : year;
};

/** `text` cut to `room` with an ellipsis, for the one line of an event's date and kind. */
function fitLine(text: string, room: number, measure: (text: string) => number) {
  if (measure(text) <= room) return text;
  let cut = text.length - 1;
  while (cut > 1 && measure(`${text.slice(0, cut).trimEnd()}…`) > room) cut--;
  return `${text.slice(0, cut).trimEnd()}…`;
}

/** Words of a title in lines no wider than `room`, a word wider than the room cut by characters. */
function wrap(text: string, room: number, measure: (text: string) => number) {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (measure(next) <= room) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = "";
    let rest = word;
    while (measure(rest) > room && rest.length > 1) {
      let cut = rest.length - 1;
      while (cut > 1 && measure(rest.slice(0, cut)) > room) cut--;
      lines.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    line = rest;
  }
  if (line) lines.push(line);
  return lines;
}

function layoutOf(items: Item[], width: number, range: [TimelineDate, TimelineDate], metrics: Metrics): Layout {
  const a = yearOf(range[0].start), b = yearOf(range[1].end);
  const LBL = 31 * metrics.k, TIER = LBL + 13;
  const fit = stepOf(width) !== "narrow" ? across(items, width, a, b, metrics) : null;
  if (fit && fit.fits && fit.upN <= 3 && fit.downN <= 3) {
    // Tier 0 sits 22 px off the axis; the year row under the axis keeps the labels below 34 px off it.
    const up0 = 22, down0 = 34 * metrics.k;
    const axisY = 4 + LBL + up0 + (fit.upN - 1) * TIER;
    const placed = items.map((item, i) => {
      const side = fit.sides[i];
      const tier = fit.spots[i].tier;
      const ly = side === "up" ? axisY - up0 - tier * TIER - LBL : axisY + down0 + tier * TIER;
      return { cx: fit.X(item.t), cy: axisY, lx: fit.spots[i].lx, ly, side, lines: [item.event.title], dateText: item.dateText, width: labelWidth(item, metrics) };
    });
    const stems = placed.filter((place) => place.side === "down").map((place) => place.cx);
    const height = axisY + down0 + (fit.downN - 1) * TIER + LBL + 4;
    return { mode: "across", width, height, x0: fit.x0, x1: fit.x1, axisY, placed, ticks: axisTicks(a, b, fit.X, width, metrics, stems, [a, b]) };
  }
  // Down the page: gaps follow time, never closer than one row; a gap longer than three rows is cut to two and dashed.
  const drawn = Math.max(width, LEAST_WIDTH);
  const left = 56, perYear = 30, Y0 = 16;
  const lx = left + 18;
  const room = Math.max(40, drawn - lx - 8);
  const lineHeight = 16 * metrics.k;
  const placed: Placed[] = [];
  const breaks: [number, number][] = [];
  let before: { cy: number; t: number; height: number } | null = null;
  for (const item of items) {
    const lines = wrap(item.event.title, room, (text) => diagramTextWidth(text, metrics.label, 600));
    const height = Math.max(46, (lines.length - 1) * lineHeight + 46 * metrics.k);
    let cy = Y0;
    if (before) {
      const rowH = before.height;
      const span = (item.t - before.t) * perYear;
      cy = before.cy + Math.max(rowH, span > 3 * rowH ? 2 * rowH : span);
      if (span > 3 * rowH) breaks.push([before.cy + 14, cy - 14]);
    }
    const dateText = fitLine(item.dateText, room, (text) => diagramTextWidth(text, metrics.tick, 450));
    placed.push({ cx: left, cy, lx, ly: cy - 15, side: null, lines, dateText, width: Math.max(...lines.map((one) => diagramTextWidth(one, metrics.label, 600)), diagramTextWidth(dateText, metrics.tick, 450)) });
    before = { cy, t: item.t, height };
  }
  const last = placed.at(-1);
  const lastLines = last ? last.lines.length - 1 : 0;
  const height = (last?.cy ?? Y0) + 24 + lastLines * lineHeight + (metrics.k - 1) * 20;
  const years: { y: number; label: string }[] = [];
  const seen = new Set<number>();
  for (const [i, item] of items.entries()) {
    if (seen.has(item.date.year)) continue;
    seen.add(item.date.year);
    years.push({ y: placed[i].cy, label: item.date.year < 0 ? `−${-item.date.year}` : String(item.date.year) });
  }
  return { mode: "down", width: drawn, height, left, placed, breaks, years };
}

export function TimelineDrawing({ props, shared }: DrawingProps) {
  const spec = props as unknown as TimelineProps;
  const figureRef = useRef<HTMLElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const width = useElementWidth(wrapRef);
  const text = useFigureText();
  const client = useClient();
  const { entered } = useFigureEnter(figureRef);
  const kinds = useMemo(() => spec.kinds ?? [], [spec.kinds]);

  // Events by their place on the axis, then by the order the model wrote them.
  const items = useMemo((): Item[] => spec.events.map((event, source) => {
    const read = readTimelineDate(event.date);
    const date = read.ok ? read.date : { year: 0, month: null, day: null, start: 0, end: 1 };
    const kind = kinds.findIndex((one) => one.id === event.kind);
    return { source, event, date, t: yearOf(datePosition(date)), kind, shape: kind < 0 ? "ring" : SHAPES[kind], dateText: kind < 0 ? shortDate(date) : `${shortDate(date)} · ${kinds[kind].label}` } satisfies Item;
  }).sort((p, q) => p.t - q.t || p.source - q.source), [spec.events, kinds]);
  const range = useMemo((): [TimelineDate, TimelineDate] => {
    const [first, second] = spec.range.map((date) => readTimelineDate(date));
    return first.ok && second.ok ? [first.date, second.date] : [items[0].date, items[items.length - 1].date];
  }, [spec.range, items]);
  const metrics = useMemo(() => {
    const label = Math.max(12, 0.78125 * text.root);
    return { label, tick: Math.max(12, 0.75 * text.root), k: label / 12.5 };
  }, [text.root]);
  const layout = useMemo(() => (width > 0 ? layoutOf(items, width, range, metrics) : null), [items, width, range, metrics]);

  // Hover and focus each show an event; the hand wins while it is over one, then focus, then a pin.
  const [hovered, setHovered] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const [stop, setStop] = useState(0);
  const shown = hovered ?? focused ?? pinned;
  const nodes = useRef<(SVGGElement | null)[]>([]);
  const focusAt = (index: number) => {
    const to = Math.max(0, Math.min(items.length - 1, index));
    setStop(to);
    nodes.current[to]?.focus();
  };

  // The draw-in: the axis draws, then each event lands in date order. Once, when the figure first enters the viewport.
  const [drawn, setDrawn] = useState(false);
  useMotionStop(figureRef);
  useEffect(() => {
    const svg = svgRef.current;
    if (!client || drawn || !entered || !svg || !layout) return;
    setDrawn(true);
    if (prefersReducedMotion()) return;
    const d4 = tokenMs("--dur-4", 220);
    const ease = cssCurve("--ease-out");
    const stagger = tokenMs("--stagger", 30);
    svg.querySelector("[data-axis]")?.animate([{ transform: layout.mode === "down" ? "scaleY(0)" : "scaleX(0)" }, { transform: "none" }], { duration: tokenMs("--dur-6", 520), easing: ease, fill: "backwards" });
    svg.querySelector("[data-years]")?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: d4, delay: 120, fill: "backwards" });
    svg.querySelectorAll("[data-event]").forEach((event, k) => {
      const delay = 200 + Math.min(k, 6) * stagger;
      event.querySelector("[data-mark]")?.animate([{ opacity: 0, transform: "scale(0.4)" }, { opacity: 1, transform: "none" }], { duration: d4, delay, fill: "backwards" });
      for (const part of event.querySelectorAll("[data-edge], [data-event-title], [data-event-date]")) part.animate([{ opacity: 0 }, { opacity: 1 }], { duration: d4, delay: delay + 80, fill: "backwards" });
    });
  }, [client, drawn, entered, layout]);

  // A finger dragged along the axis shows the nearest event; a tap on an event goes through its own click.
  const drag = useRef<{ id: number; x: number; y: number; moving: boolean } | null>(null);
  const nearest = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg || !layout) return 0;
    const box = svg.getBoundingClientRect();
    const scale = layout.width / box.width;
    const px0 = (clientX - box.left) * scale, py0 = (clientY - box.top) * scale;
    let best = 0;
    layout.placed.forEach((place, k) => {
      const d = layout.mode === "down" ? Math.abs(place.cy - py0) : Math.abs(place.cx - px0);
      const bestD = layout.mode === "down" ? Math.abs(layout.placed[best].cy - py0) : Math.abs(layout.placed[best].cx - px0);
      if (d < bestD) best = k;
    });
    return best;
  };
  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (event.pointerType !== "mouse") drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moving: false };
  };
  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const held = drag.current;
    if (!held || held.id !== event.pointerId) return;
    if (!held.moving && Math.hypot(event.clientX - held.x, event.clientY - held.y) < 6) return;
    if (!held.moving) {
      held.moving = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    setPinned(nearest(event.clientX, event.clientY));
  };
  const onPointerEnd = () => {
    drag.current = null;
  };

  const onKey = (event: KeyboardEvent<SVGGElement>, index: number) => {
    const to = ({ ArrowRight: index + 1, ArrowDown: index + 1, ArrowLeft: index - 1, ArrowUp: index - 1, Home: 0, End: items.length - 1 } as Record<string, number>)[event.key];
    if (to !== undefined) {
      event.preventDefault();
      focusAt(to);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setPinned((current) => (current === index ? null : index));
    } else if (event.key === "Escape") {
      setHovered(null);
      setFocused(null);
      setPinned(null);
    }
  };

  const say = (item: Item) => (
    <>
      <strong>{`${longDate(item.date)}.`}</strong>
      {/* Two events on one date would say the same words: the live region also says the title. */}
      <span className="sr-only">{` ${item.event.title}.`}</span>
      {item.event.detail ? ` ${item.event.detail}` : null}
    </>
  );
  const list = () => (
    <ul className="fig-outline-list">
      {items.map((item) => (
        <li key={item.source}>
          <strong>{`${longDate(item.date)} · ${item.event.title}`}</strong>
          {item.event.detail ? <div>{item.event.detail}</div> : null}
        </li>
      ))}
    </ul>
  );
  const title = spec.title ?? null;
  const scrolls = layout !== null && layout.width > width + 0.5;
  const pre = client && !drawn && !prefersReducedMotion();
  const kindNames = kinds.length ? `, ${kinds.map((kind, k) => `${kind.label} as ${SHAPES[k] === "circle" ? "a circle" : SHAPES[k] === "diamond" ? "a diamond" : "a square"}`).join(", ")}` : "";
  const label = `Timeline, ${spec.range[0]} to ${spec.range[1]}: ${items.length} event${items.length === 1 ? "" : "s"}${kindNames}.`;

  const drawing = layout ? (
    <svg
      ref={svgRef}
      data-fig-drawing
      data-mode={layout.mode}
      role="group"
      aria-label={label}
      className={cn("fig-svg tl-svg", shown !== null && "has-focus", pre && "pre")}
      viewBox={`0 0 ${px(layout.width)} ${px(layout.height)}`}
      style={{ width: layout.width, height: layout.height }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
    >
      <g className="tl-axis">
        {layout.mode === "across" ? (
          <line data-axis className="tl-line" x1={px(layout.x0)} x2={px(layout.x1)} y1={px(layout.axisY + 0.5)} y2={px(layout.axisY + 0.5)} style={{ transformOrigin: `${px(layout.x0)}px 0px` }} />
        ) : (
          <line data-axis className="tl-line" x1={layout.left + 0.5} x2={layout.left + 0.5} y1={4} y2={px(layout.height - 4)} style={{ transformOrigin: `${layout.left}px 0px` }} />
        )}
        {layout.mode === "down" ? layout.breaks.map(([y0, y1], k) => (
          <g key={k} className="tl-breaks">
            <rect className="tl-gapbg" x={layout.left - 3} y={px(y0)} width={7} height={px(y1 - y0)} />
            <line className="tl-gap" x1={layout.left + 0.5} x2={layout.left + 0.5} y1={px(y0)} y2={px(y1)} />
          </g>
        )) : null}
        <g data-years className="tl-ticks">
          {layout.mode === "across" ? layout.ticks.map((tick, k) => (
            <g key={k}>
              <line className="tl-tick" x1={tick.x} x2={tick.x} y1={layout.axisY - 3} y2={layout.axisY + 4} />
              {tick.label ? <text className="fig-tick" x={px(tick.labelX)} y={px(layout.axisY + 8 + metrics.tick)} textAnchor="middle">{tick.label}</text> : null}
            </g>
          )) : layout.years.map((year) => <text key={year.label} className="fig-tick" x={layout.left - 14} y={px(year.y + 4)} textAnchor="end">{year.label}</text>)}
        </g>
      </g>
      <g className="tl-events">
        {items.map((item, k) => {
          const place = layout.placed[k];
          const { cx, cy } = place;
          const on = shown === k;
          const hue = item.kind < 0 ? null : HUES[item.kind];
          let titleX = place.lx;
          let anchor: "start" | "middle" = "start";
          if (layout.mode === "across") {
            const mid = Math.min(place.lx + place.width, Math.max(place.lx, cx));
            if (mid === cx && cx - place.width / 2 >= place.lx - 0.5 && cx + place.width / 2 <= place.lx + place.width + 0.5) {
              anchor = "middle";
              titleX = cx;
            }
          }
          const sx = Math.round(cx) + 0.5;
          const lineHeight = 16 * metrics.k;
          const titleY = layout.mode === "across" ? place.ly + 12 * metrics.k : cy + 4;
          const dateY = layout.mode === "across" ? place.ly + 27 * metrics.k : cy + 4 + (place.lines.length - 1) * lineHeight + 15 * metrics.k;
          const top = layout.mode === "across" ? Math.min(place.ly - 4, cy - 12) : cy - 14;
          // Down the page a row is at least 40 px tall, a touch target, and rows sit 46 px or more apart.
          const bottom = layout.mode === "across" ? Math.max(place.ly + 31 * metrics.k + 4, cy + 12) : Math.max(dateY + 6, top + 40);
          const hitX = layout.mode === "across" ? Math.min(place.lx, cx - 12) - 4 : 0;
          const hitW = layout.mode === "across" ? Math.max(place.lx + place.width, cx + 12) - Math.min(place.lx, cx - 12) + 8 : layout.width;
          // Across, the label and the mark are each a target of their own: one area around both would cover the
          // labels of other tiers that sit between them.
          const hits = layout.mode === "across"
            ? [
              { x: place.lx - 4, y: place.ly - 4, width: place.width + 8, height: 31 * metrics.k + 8 },
              { x: cx - 12, y: cy - 12, width: 24, height: 24 },
            ]
            : [{ x: hitX, y: top, width: hitW, height: bottom - top }];
          const mark = item.shape === "diamond"
            ? <path data-mark className="tl-mark" d={`M${px(cx)},${px(cy - 7)}L${px(cx + 7)},${px(cy)}L${px(cx)},${px(cy + 7)}L${px(cx - 7)},${px(cy)}Z`} />
            : item.shape === "square"
              ? <path data-mark className="tl-mark" d={`M${px(cx - 5)},${px(cy - 5)}h10v10h-10Z`} />
              : <circle data-mark className={cn("tl-mark", item.shape === "ring" && "ring")} cx={px(cx)} cy={px(cy)} r={item.shape === "ring" ? 4.5 : 5.5} />;
          return (
            <g
              key={item.source}
              ref={(node) => { nodes.current[k] = node; }}
              data-event
              data-side={place.side ?? undefined}
              data-shape={item.shape}
              data-kind={item.kind < 0 ? undefined : kinds[item.kind].id}
              data-on={on ? "" : undefined}
              data-pinned={pinned === k ? "" : undefined}
              role="button"
              tabIndex={k === stop ? 0 : -1}
              aria-pressed={pinned === k}
              aria-label={`${longDate(item.date)}, ${item.event.title}${item.kind < 0 ? "" : `, ${kinds[item.kind].label}`}`}
              className={cn("tl-ev", on && "on")}
              style={hue ? ({ "--hue": hue[0], "--edge": hue[1] } as React.CSSProperties) : undefined}
              onFocus={() => {
                setStop(k);
                setFocused(k);
              }}
              onBlur={() => setFocused((current) => (current === k ? null : current))}
              onPointerEnter={(event) => {
                if (event.pointerType === "mouse") setHovered(k);
              }}
              onPointerLeave={(event) => {
                if (event.pointerType === "mouse") setHovered((current) => (current === k ? null : current));
              }}
              onClick={() => setPinned((current) => (current === k ? null : k))}
              onKeyDown={(event) => onKey(event, k)}
            >
              <rect className="fig-focus-ring" rx={6} x={px(hitX)} y={px(top)} width={px(hitW)} height={px(bottom - top)} />
              {layout.mode === "across" ? (
                <line data-edge className="tl-stem" x1={sx} x2={sx} y1={place.side === "up" ? px(place.ly + 31 * metrics.k + 5) : px(cy + 9)} y2={place.side === "up" ? px(cy - 9) : px(place.ly - 6)} />
              ) : (
                <line data-edge className="tl-stem" x1={px(cx + 9)} x2={px(place.lx - 6)} y1={px(cy + 0.5)} y2={px(cy + 0.5)} />
              )}
              <text data-event-title className="tl-title" x={px(titleX)} y={px(titleY)} textAnchor={anchor}>
                {place.lines.length === 1 ? place.lines[0] : place.lines.map((line, i) => <tspan key={i} x={px(titleX)} dy={i ? px(lineHeight) : 0}>{line}</tspan>)}
              </text>
              <text data-event-date className="tl-date" x={px(titleX)} y={px(dateY)} textAnchor={anchor}>{place.dateText}</text>
              {mark}
              {hits.map((hit, h) => <rect key={h} data-fig-skip className="tl-hit" x={px(hit.x)} y={px(hit.y)} width={px(hit.width)} height={px(hit.height)} />)}
            </g>
          );
        })}
      </g>
      {shown !== null ? (
        <g className="tl-marker on" aria-hidden>
          {layout.mode === "across"
            ? <rect className="tl-knob" rx={3} x={px(layout.placed[shown].cx - 7)} y={layout.axisY - 3} width={14} height={6} />
            : <rect className="tl-knob" rx={3} x={layout.left - 3} y={px(layout.placed[shown].cy - 7)} width={6} height={14} />}
        </g>
      ) : null}
    </svg>
  ) : null;

  return (
    <FigureFrame
      type="Timeline"
      state="ready"
      title={title}
      caption={spec.caption ?? null}
      figureRef={figureRef}
      status={{ current: shown === null ? null : say(items[shown]), every: items.map(say) }}
      actions={<FigureActions actions={actionsOf("Timeline", null, shared)} title={title} outline={list} figureRef={figureRef} />}
    >
      <div ref={wrapRef} data-fig-wide data-fig-copy className="fig-wide tl-wrap" style={layout ? undefined : { height: 214 }}>
        {scrolls ? <div className="fig-hscroll" tabIndex={0} role="region" aria-label={`${title ?? "Timeline"}, scrolls sideways`}>{drawing}</div> : drawing}
      </div>
    </FigureFrame>
  );
}
