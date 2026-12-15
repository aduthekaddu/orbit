"use client";

import { scaleBand, scaleLinear, scaleLog } from "d3-scale";
import { curveMonotoneX, line } from "d3-shape";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { barDomain, changeReadout, distinctTicks, formatShort, formatValue, lineDomain, logTicks, spreadLabels, type NumberFormat } from "@/lib/genui/chart-math";
import type { Cell } from "@/lib/genui/format";
import { cn } from "@/lib/utils";
import { actionsOf, FigureActions, FigureFrame, reservedHeight, type FigureTable } from "../figure-frame";
import { prefersReducedMotion, useClient, useFigureEnter, useMotionStop } from "../use-figure-enter";
import { useFigureWidths } from "../use-figure-bleed";
import { stepOf } from "../use-figure-size";
import type { DrawingProps } from "./index";
import { fitText, numWidth, textWidth } from "./measure";
import { Num } from "./num";

// Chart (proto/core/js/chart.js, proto/figures/js/line.js and bar.js): hand-built SVG on d3-scale and d3-shape. Every
// mark is keyed by its index, so focus and state survive a resize, and every number in the drawing comes from the
// parsed, bounded spec. Model text enters only as React text.

type Column = { key: string; label: string };
type Annotation = { kind: "mean"; label?: string | null } | { kind: "point"; x: Cell; label: string } | { kind: "y"; at: number; label: string };
type ChartProps = {
  kind: "line" | "bar";
  title?: string | null;
  columns: Column[];
  x: string;
  y: string[];
  format?: NumberFormat | null;
  scales?: ("linear" | "log")[] | null;
  annotations?: Annotation[] | null;
  caption?: string | null;
  rows: Cell[][];
};

const SLOTS = ["var(--data-1-edge)", "var(--data-2-edge)", "var(--data-3-edge)", "var(--data-4-edge)"];
const px = (value: number) => Number(value.toFixed(2));

/** Text sizes inside a drawing: never under 12 px, and they follow the text size setting. */
function sizes() {
  const root = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return { tick: Math.max(12, 0.75 * root), label: Math.max(12, 0.78125 * root) };
}

function durationOf(token: string, fallback: number) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  if (!value) return fallback;
  return value.endsWith("ms") ? parseFloat(value) : parseFloat(value) * 1000;
}

export function ChartDrawing({ props, shared, expanded = false }: DrawingProps) {
  const chart = props as unknown as ChartProps;
  return chart.kind === "line" ? <LineChart chart={chart} shared={shared} expanded={expanded} /> : <BarChart chart={chart} shared={shared} expanded={expanded} />;
}

function useLayoutBox() {
  const figureRef = useRef<HTMLElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const { figureWidth, boxWidth } = useFigureWidths(figureRef, boxRef);
  const client = useClient();
  return { figureRef, boxRef, figureWidth, boxWidth, ready: client && boxWidth > 0 && figureWidth > 0 };
}

/* ------------------------------------------------------------------ line ------------------------------------------------------------------ */

function LineChart({ chart, shared, expanded }: { chart: ChartProps; shared: boolean; expanded: boolean }) {
  const { figureRef, boxRef, figureWidth, boxWidth, ready } = useLayoutBox();
  const { near, entered } = useFigureEnter(figureRef);
  const keys = chart.columns.map((column) => column.key);
  const xi = keys.indexOf(chart.x);
  const xLabel = chart.columns[xi].label;
  const xs = useMemo(() => chart.rows.map((row) => row[xi] as number), [chart.rows, xi]);
  const series = useMemo(() => chart.y.map((key, index) => {
    const column = keys.indexOf(key);
    return { key, label: chart.columns[column].label, color: SLOTS[index], values: chart.rows.map((row) => row[column] as number) };
  }), [chart.y, chart.rows, chart.columns]); // eslint-disable-line react-hooks/exhaustive-deps
  const scales = useMemo((): ("linear" | "log")[] => chart.scales ?? ["linear"], [chart.scales]);
  const [scale, setScale] = useState<"linear" | "log">(scales[0]);
  const [muted, setMuted] = useState<ReadonlySet<number>>(new Set());
  const [at, setAt] = useState<number | null>(null);
  const [spoken, setSpoken] = useState("");
  const [traced, setTraced] = useState(false);
  const last = xs.length - 1;
  const full = (value: number) => formatValue(chart.format, value);
  const short = (value: number) => formatShort(chart.format, value);

  const layout = useMemo(() => {
    if (!ready || (!near && !expanded)) return null;
    const text = sizes();
    const all = series.flatMap((one) => one.values);
    const linear = scaleLinear().domain(lineDomain(all, "linear")).nice(4);
    const domains = {
      linear: { domain: linear.domain() as [number, number], ticks: distinctTicks((count) => linear.ticks(count), short) },
      log: (() => {
        const domain = lineDomain(all.filter((value) => value > 0).length === all.length ? all : [1], "log");
        return { domain, ticks: logTicks(domain) };
      })(),
    };
    const bleed = Math.max(0, (boxWidth - figureWidth) / 2);
    const wide = stepOf(expanded ? boxWidth : figureWidth) === "wide";
    const roomy = expanded ? wide : bleed >= 64;
    const plotHeight = expanded ? (wide ? 420 : 260) : roomy ? 300 : 220;
    const tickWidth = Math.max(...scales.flatMap((kind) => domains[kind].ticks.map((tick) => numWidth(short(tick), text.tick, 450))));
    const endText = (value: number) => (roomy || chart.format?.kind !== "currency" ? full(value) : short(value));
    // An end label takes at most a third of the box; a longer name is cut to fit, and reads whole in the tooltip.
    const endRoom = Math.max(64, boxWidth / 3) - 22;
    const names = series.map((one) => fitText(one.label, endRoom, text.label, 600));
    const endWidth = 6 + 8 + 6 + Math.max(...series.map((one, index) => Math.max(numWidth(names[index], text.label, 600), numWidth(endText(one.values[last]), text.label, 450)))) + 2;
    const left = Math.ceil(tickWidth + 11);
    const right = Math.ceil(endWidth);
    const margin = expanded && wide ? { l: Math.max(56, left), r: Math.max(92, right) } : roomy ? { l: Math.max(bleed, left), r: Math.max(bleed, right) } : { l: left, r: right };
    const top = 10;
    const bottom = top + plotHeight;
    const g = { width: boxWidth, height: plotHeight + 40, x0: margin.l, x1: boxWidth - margin.r, top, bottom, roomy };
    const x = scaleLinear().domain([xs[0], xs[last]]).range([g.x0, g.x1]);
    const ticks = x.ticks(6);
    const minSpacing = Math.max(...ticks.map((tick) => numWidth(String(tick), text.tick, 450))) + 2;
    let stride = 1;
    while (stride < ticks.length && x(ticks[stride]) - x(ticks[0]) < minSpacing) stride++;
    const xTicks = ticks.filter((_, index) => index % stride === 0);
    const yOf = (kind: "linear" | "log") => (kind === "log" ? scaleLog() : scaleLinear()).domain(domains[kind].domain).range([g.bottom, g.top]);
    return { g, x, yOf, domains, endText, names, xTicks, text };
  }, [ready, near, boxWidth, figureWidth, expanded, series, scales, xs, last, chart.format]); // eslint-disable-line react-hooks/exhaustive-deps

  // The draw-in: lines trace in once, left to right, the first time the figure enters the viewport; the end labels
  // follow. Reduced motion draws them at once. It starts once per mount, and its end does not wait on later layouts,
  // which a hover or a resize brings.
  const paths = useRef<(SVGPathElement | null)[]>([]);
  const tracing = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (tracing.current) clearTimeout(tracing.current);
    tracing.current = null;
  }, []);
  useMotionStop(figureRef, () => setTraced(true));
  useEffect(() => {
    if (!layout || traced || tracing.current || (!entered && !expanded)) return;
    if (prefersReducedMotion() || expanded) {
      setTraced(true);
      return;
    }
    const stagger = durationOf("--stagger-trace", 60);
    const trace = durationOf("--dur-6", 520);
    for (const [index, path] of paths.current.entries()) {
      if (!path) continue;
      path.style.strokeDasharray = "1 2";
      path.style.animationDelay = `${index * stagger}ms`;
      path.classList.add("tracing");
      path.addEventListener("animationend", () => {
        path.classList.remove("tracing");
        path.style.strokeDasharray = "";
        path.style.animationDelay = "";
      }, { once: true });
    }
    tracing.current = setTimeout(() => setTraced(true), trace + Math.max(0, series.length - 2) * stagger);
  }, [layout, entered, traced, expanded, series.length]);

  // Before its draw-in a line is hidden by its dash; with motion reduced there is no draw-in to wait for.
  const hidden = !traced && !entered && !expanded && !prefersReducedMotion();
  const y = layout?.yOf(scale);
  const pathOf = (values: number[]) => (layout && y ? line<number>().x((_, index) => layout.x(xs[index])).y((value) => y(value)).curve(curveMonotoneX)(values) ?? "" : "");

  const svgRef = useRef<SVGSVGElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const touch = useRef<ReturnType<typeof setTimeout> | null>(null);
  const indexAt = (clientX: number) => {
    if (!layout || !svgRef.current) return 0;
    const value = layout.x.invert(clientX - svgRef.current.getBoundingClientRect().left);
    let best = 0;
    for (let index = 1; index < xs.length; index++) if (Math.abs(xs[index] - value) < Math.abs(xs[best] - value)) best = index;
    return best;
  };
  const onMove = (event: PointerEvent<SVGSVGElement>) => {
    if (!layout || !svgRef.current) return;
    const box = svgRef.current.getBoundingClientRect();
    const px0 = event.clientX - box.left, py0 = event.clientY - box.top;
    if (px0 < layout.g.x0 - 12 || px0 > layout.g.x1 + 12 || py0 < layout.g.top - 8 || py0 > layout.g.bottom + 8) {
      if (event.pointerType === "mouse") setAt(null);
      return;
    }
    if (touch.current) clearTimeout(touch.current);
    setAt(indexAt(event.clientX));
  };
  // What a key moves to is said aloud: the tooltip that shows it is hidden from assistive technology.
  const speak = (index: number) => `${xLabel} ${xs[index]}: ${series.map((one) => `${one.label} ${full(one.values[index])}`).join(", ")}`;
  const keyTo = (index: number) => {
    setAt(index);
    setSpoken(speak(index));
  };
  const onKey = (event: KeyboardEvent<SVGSVGElement>) => {
    const current = at ?? last;
    const step = ({ ArrowLeft: -1, ArrowRight: 1, PageDown: -5, PageUp: 5 } as Record<string, number>)[event.key];
    if (step) {
      event.preventDefault();
      keyTo(Math.max(0, Math.min(last, current + step)));
    } else if (event.key === "Home") {
      event.preventDefault();
      keyTo(0);
    } else if (event.key === "End") {
      event.preventDefault();
      keyTo(last);
    } else if (event.key === "Escape") {
      setAt(null);
      setSpoken("");
    }
  };

  // The tooltip moves in the frame the hand does, with no easing, to whichever side of the crosshair has room.
  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (!tip || !layout || at === null) return;
    const xAt = layout.x(xs[at]);
    const width = tip.offsetWidth;
    const right = xAt + 14 + width <= layout.g.x1;
    // Inside the drawing's box on both sides: where neither side of the point has room, the tooltip sits over it.
    const left = Math.max(0, Math.min(right ? xAt + 14 : xAt - 14 - width, layout.g.width - width));
    tip.style.translate = `${Math.round(left)}px ${layout.g.top}px`;
  });

  // End labels are the legend: each sits at its line's last value, nudged apart so two never overlap.
  const ends = useMemo(() => {
    if (!layout || !y) return [];
    const height = 2 * layout.text.label + 8;
    return spreadLabels(series.map((one) => ({ top: y(one.values[last]) - 8, height })), layout.g.bottom + 24);
  }, [layout, y, series, last]);

  const table = (): FigureTable => ({
    columns: [{ label: xLabel, numeric: true, format: (value) => String(value) }, ...series.map((one) => ({ label: one.label, numeric: true, format: (value: Cell) => (typeof value === "number" ? full(value) : String(value)) }))],
    rows: xs.map((value, row) => [value, ...series.map((one) => one.values[row])]),
  });
  const title = chart.title ?? null;
  const label = `Line chart: ${series.map((one) => one.label).join(", ")} by ${xLabel.toLowerCase()}, ${xs[0]} to ${xs[last]}.`;
  const height = layout ? layout.g.height : reservedHeight("Chart", "line", figureWidth, boxWidth);

  const tools = scales.length > 1 ? (
    <ToggleGroup aria-label="Scale" value={scale} onValueChange={(value) => value && setScale(value as "linear" | "log")}>
      {scales.map((kind) => <ToggleGroupItem key={kind} value={kind}>{kind === "log" ? "Log" : "Linear"}</ToggleGroupItem>)}
    </ToggleGroup>
  ) : null;

  return (
    <FigureFrame
      type="Chart"
      chart="line"
      state="ready"
      title={expanded ? null : title}
      caption={expanded ? null : chart.caption ?? null}
      tools={tools}
      figureRef={figureRef}
      actions={expanded ? null : <FigureActions actions={actionsOf("Chart", "line", shared)} title={title} table={table} figureRef={figureRef} expanded={() => <ChartDrawing props={chart as unknown as Record<string, unknown>} shared={shared} expanded />} />}
    >
      <div ref={boxRef} data-fig-wide data-fig-copy className="fig-plot-wrap fig-wide" style={{ height }}>
        {layout && y ? (
          <>
            <svg
              ref={svgRef}
              data-fig-drawing
              className="fig-svg fig-plot"
              viewBox={`0 0 ${px(layout.g.width)} ${px(layout.g.height)}`}
              style={{ height: layout.g.height }}
              tabIndex={0}
              role="img"
              aria-label={label}
              onPointerDown={(event) => {
                if (event.pointerType === "mouse") return;
                if (touch.current) clearTimeout(touch.current);
                setAt(indexAt(event.clientX));
              }}
              onPointerMove={onMove}
              onPointerLeave={(event) => {
                if (event.pointerType === "mouse") setAt(null);
                else touch.current = setTimeout(() => setAt(null), 1500);
              }}
              onFocus={(event) => {
                if (event.currentTarget.matches(":focus-visible")) keyTo(at ?? last);
              }}
              onBlur={() => {
                setAt(null);
                setSpoken("");
              }}
              onKeyDown={onKey}
            >
              <g className="fig-grid">
                {scales.map((kind) => {
                  const ys = layout.yOf(kind);
                  return (
                    <g key={kind} data-scale={kind} style={{ opacity: kind === scale ? 1 : 0 }}>
                      {layout.domains[kind].ticks.map((tick) => {
                        const py = Math.round(ys(tick)) + 0.5;
                        return (
                          <g key={tick}>
                            <line x1={px(layout.g.x0)} x2={px(layout.g.x1)} y1={py} y2={py} className={tick === layout.domains[kind].domain[0] ? "base" : undefined} />
                            <text data-tick x={px(layout.g.x0 - 10)} y={py} dy="0.34em" textAnchor="end" className="fig-tick">{formatShort(chart.format, tick)}</text>
                          </g>
                        );
                      })}
                    </g>
                  );
                })}
              </g>
              <g data-x-axis>
                {layout.xTicks.map((tick) => <text key={tick} x={px(layout.x(tick))} y={layout.g.bottom + 8 + layout.text.tick} textAnchor="middle" className="fig-tick">{String(tick)}</text>)}
              </g>
              <g>
                {series.map((one, index) => {
                  // The attribute is the geometry a copy reads and a browser without the CSS d property draws; the CSS d
                  // lets a scale change glide where it is supported.
                  const geometry = pathOf(one.values);
                  return (
                    <path
                      key={one.key}
                      ref={(node) => { paths.current[index] = node; }}
                      data-mark
                      data-series
                      pathLength={1}
                      className={cn("fig-series", muted.has(index) && "muted")}
                      d={geometry}
                      style={{ stroke: one.color, d: `path("${geometry}")`, strokeDashoffset: hidden ? 1.002 : undefined, strokeDasharray: hidden ? "1 2" : undefined }}
                    />
                  );
                })}
              </g>
              <g className={cn("fig-hover", at !== null && "on")}>
                {at !== null ? (
                  <>
                    <line data-crosshair data-row={at} className="fig-xhair" x1={Math.round(layout.x(xs[at])) + 0.5} x2={Math.round(layout.x(xs[at])) + 0.5} y1={layout.g.top} y2={layout.g.bottom} />
                    {series.map((one, index) => (muted.has(index) ? null : <circle key={one.key} className="fig-dot" r={4} cx={px(layout.x(xs[at]))} cy={px(y(one.values[at]))} style={{ fill: one.color }} />))}
                  </>
                ) : null}
              </g>
              <rect className="fig-plot-focus" rx={6} x={px(layout.g.x0 - 6)} y={layout.g.top - 6} width={px(layout.g.x1 - layout.g.x0 + 12)} height={layout.g.bottom - layout.g.top + 12} />
            </svg>
            <span aria-live="polite" className="sr-only">{spoken}</span>
            <div ref={tipRef} data-fig-tip data-fig-skip={at === null ? "" : undefined} aria-hidden className={cn("fig-tip", at !== null && "on")}>
              {at !== null ? (
                <>
                  <div data-tip-year className="fig-tip-year">{`${xLabel} ${xs[at]}`}</div>
                  {series.map((one, index) => ({ one, index, value: one.values[at] })).sort((a, b) => b.value - a.value).map(({ one, index, value }) => (
                    <div key={one.key} data-tip-row className={cn("fig-tip-row", muted.has(index) && "muted")}>
                      <span className="fig-tip-key" style={{ background: one.color }} />
                      <span className="fig-tip-value"><Num text={full(value)} /></span>
                      <span className="fig-tip-name">{one.label}</span>
                    </div>
                  ))}
                </>
              ) : null}
            </div>
            {series.map((one, index) => (
              <button
                key={one.key}
                type="button"
                data-end-label
                aria-pressed={!muted.has(index)}
                aria-label={`${one.label}: ${full(one.values[last])} at ${xLabel.toLowerCase()} ${xs[last]}`}
                className={cn("fig-end-label", (traced || expanded || prefersReducedMotion()) && "shown")}
                style={{ translate: `${px(layout.g.x1 + 6)}px ${px(ends[index] ?? 0)}px` }}
                onClick={() => setMuted((current) => {
                  const next = new Set(current);
                  if (next.has(index)) next.delete(index);
                  else if (next.size < series.length - 1) next.add(index);
                  return next;
                })}
              >
                <span data-snap="swatch" className="fig-end-key" style={{ background: one.color }} />
                <span data-snap className="fig-end-name">{layout.names[index]}</span>
                <span data-snap className="fig-end-value"><Num text={layout.endText(one.values[last])} /></span>
              </button>
            ))}
          </>
        ) : null}
      </div>
    </FigureFrame>
  );
}

/* ------------------------------------------------------------------ bar ------------------------------------------------------------------- */

/** A column with a 4 px rounded data end and a square foot on the baseline (proto/figures/js/bar.js colPath). */
function columnPath(x: number, y: number, w: number, h: number, r = 4) {
  if (h <= 0) return "";
  const rr = Math.min(r, h, w / 2);
  return `M${px(x)},${px(y + h)}V${px(y + rr)}A${px(rr)},${px(rr)} 0 0 1 ${px(x + rr)},${px(y)}H${px(x + w - rr)}A${px(rr)},${px(rr)} 0 0 1 ${px(x + w)},${px(y + rr)}V${px(y + h)}Z`;
}

/** A note in at most two lines: a head before ": " and its body, or wrapped to fit. */
function noteLines(text: string, max: number, size: number) {
  const colon = text.indexOf(": ");
  if (colon > 0) return [text.slice(0, colon), text.slice(colon + 2)];
  if (textWidth(text, size, 500) <= max) return [text];
  const words = text.split(" ");
  let first = "";
  while (words.length && textWidth(`${first} ${words[0]}`.trim(), size, 500) <= max) first = `${first} ${words.shift()}`.trim();
  return first ? [first, words.join(" ")] : [words.shift() ?? "", words.join(" ")];
}

function BarChart({ chart, shared, expanded }: { chart: ChartProps; shared: boolean; expanded: boolean }) {
  const { figureRef, boxRef, figureWidth, boxWidth, ready } = useLayoutBox();
  const { near, entered } = useFigureEnter(figureRef);
  const keys = chart.columns.map((column) => column.key);
  const xi = keys.indexOf(chart.x);
  const yi = keys.indexOf(chart.y[0]);
  const labels = useMemo(() => chart.rows.map((row) => String(row[xi])), [chart.rows, xi]);
  const values = useMemo(() => chart.rows.map((row) => row[yi] as number), [chart.rows, yi]);
  const annotations = chart.annotations ?? [];
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const meanNote = annotations.find((note) => note.kind === "mean");
  const point = annotations.find((note): note is Extract<Annotation, { kind: "point" }> => note.kind === "point");
  const marked = point ? labels.indexOf(String(point.x)) : -1;
  const lines = annotations.filter((note): note is Extract<Annotation, { kind: "y" }> => note.kind === "y");
  const [at, setAt] = useState<{ index: number; keys: boolean } | null>(null);
  const [shown, setShown] = useState(false);
  const fmt = (value: number) => formatValue(chart.format, value);
  const meanText = formatShort(chart.format, mean);
  const xLabel = chart.columns[xi].label;
  const yLabel = chart.columns[yi].label;
  const narrow = stepOf(figureWidth) === "narrow";
  const hatchId = `bar-hatch-${useRef(Math.random().toString(36).slice(2, 8)).current}`;

  const layout = useMemo(() => {
    if (!ready || (!near && !expanded)) return null;
    const text = sizes();
    // A note that cannot fit inside the plot gets room above it in the same pass, so the drawing mounts once and a
    // focused chart keeps its focus at every width.
    const place = (extraTop: number) => {
      const bleed = Math.max(0, (boxWidth - figureWidth) / 2);
      const roomy = expanded ? stepOf(boxWidth) === "wide" : bleed >= 64;
      const plotHeight = expanded ? 340 : roomy ? 260 : narrow ? 200 : 220;
      const domain = barDomain([...values, ...lines.map((note) => note.at)]);
      const ticks = distinctTicks((count) => scaleLinear().domain(domain).nice(4).ticks(count), fmt);
      const tickWidth = Math.max(...ticks.map((tick) => numWidth(fmt(tick), text.tick, 450)));
      const sideRoom = Math.max(48, boxWidth / 4);
      const sideLabels = [...(meanNote ? [meanNote.label ?? "Mean"] : []), ...lines.map((note) => note.label)].map((label) => fitText(label, sideRoom, text.tick, 450));
      const meanWidth = sideLabels.length ? Math.max(...sideLabels.map((label) => numWidth(label, text.tick, 450)), meanNote ? numWidth(meanText, text.tick, 550) : 0) + 10 : 4;
      const left = Math.ceil(tickWidth + 11), right = Math.ceil(meanWidth + 1);
      const margin = roomy ? { l: expanded ? Math.max(56, left) : Math.max(bleed, left), r: expanded ? Math.max(96, right) : Math.max(bleed, right) } : { l: left, r: right };
      const top = 12 + extraTop;
      const g = { width: boxWidth, height: plotHeight + top + 30, x0: margin.l, x1: boxWidth - margin.r, top, bottom: top + plotHeight, roomy };
      const y = scaleLinear().domain(domain).nice(4).range([g.bottom, g.top]);
      const x = scaleBand<number>().domain(values.map((_, index) => index)).range([g.x0, g.x1]);
      const band = Math.max(0, x.bandwidth());
      // A column is 56% of its band and at least 24 px where its band has room, never wider than its band less 2 px.
      const width = Math.max(1, Math.min(Math.round(Math.max(24, band * 0.56)), Math.floor(band - 2)));
      const bars = values.map((value, index) => {
        const bx = Math.round((x(index) ?? 0) + (band - width) / 2);
        return { bx, by: y(value), bw: width, bh: y(0) - y(value), band: x(index) ?? 0 };
      });
      // Offsets that grow with the text size: a note's line, the room over a value label, a reference line's labels.
      const kl = text.label / 12.5, kt = text.tick / 12;
      const valueTop = (by: number) => by - 9 - 15 * kl;
      const my = Math.round(y(mean)) + 0.5;
      // The mean's name sits over its line and its value under it; a y line's label sits on its line. Labels that would
      // overlap move apart along the right edge.
      const tops = spreadLabels([
        ...(meanNote ? [{ top: my - 14.5 * kt, height: 31 * kt }] : []),
        ...lines.map((line) => ({ top: Math.round(y(line.at)) + 0.5 - 8 * kt, height: 16 * kt })),
      ], top + plotHeight + 30);
      const side = {
        mean: meanNote ? { name: tops[0] + 12 * kt, value: tops[0] + 28 * kt } : null,
        lines: tops.slice(meanNote ? 1 : 0).map((lineTop) => lineTop + 12 * kt),
      };
      // The note sits above every value label its span crosses, clear of the mean line, with a hairline down to its bar.
      let note: { lines: string[]; x: number; base: number; step: number; leader: [number, number, number] } | null = null;
      if (point && marked >= 0) {
        const bar = bars[marked];
        const center = bar.bx + bar.bw / 2;
        const wrapped = noteLines(point.label, Math.max(band * 1.6, 120), text.label).map((line) => fitText(line, g.x1 - g.x0, text.label, 600)).filter(Boolean);
        const widest = Math.max(...wrapped.map((line) => textWidth(line, text.label, 600)));
        const nx = Math.min(g.x1 - widest / 2, Math.max(g.x0 + widest / 2, center));
        const step = 16 * kl;
        let over = valueTop(bar.by);
        bars.forEach((other, index) => {
          const half = textWidth(fmt(values[index]), text.label, 550) / 2 + 4;
          const c = other.bx + other.bw / 2;
          if (c + half > nx - widest / 2 && c - half < nx + widest / 2) over = Math.min(over, valueTop(other.by));
        });
        let base = over - 10 * kl;
        if (meanNote && base > my - step && base - (wrapped.length - 1) * step - 12 * kl < my + 6 * kl) base = my - step;
        const noteTop = base - (wrapped.length - 1) * step - 13 * kl;
        note = { lines: wrapped, x: nx, base, step, leader: [center + 0.5, base + 6 * kl, valueTop(bar.by)] };
        if (noteTop < g.top + 2 && extraTop === 0) return { needs: Math.ceil(g.top + 2 - noteTop) };
      }
      // A value or a category that does not fit its band is left to the readout and the Data view.
      const valuesFit = values.every((value) => numWidth(fmt(value), text.label, 550) <= band - 2);
      const categories = labels.map((name) => fitText(name, Math.max(0, band - 4), text.label, 450));
      return { g, y, ticks, bars, note, text, sideLabels, side, valuesFit, categories };
    };
    const first = place(0);
    return first.needs === undefined ? first : place(first.needs);
  }, [ready, near, boxWidth, figureWidth, expanded, narrow, values, point, marked]); // eslint-disable-line react-hooks/exhaustive-deps
  const drawn = layout && layout.needs === undefined ? layout : null;

  // The draw-in: columns grow from the baseline, then their values, the mean line and the note. Once.
  const svgRef = useRef<SVGSVGElement>(null);
  useMotionStop(figureRef);
  useEffect(() => {
    const svg = svgRef.current;
    if (!drawn || shown || (!entered && !expanded) || !svg) return;
    setShown(true);
    svg.classList.remove("pre");
    if (prefersReducedMotion() || expanded) return;
    const stagger = durationOf("--stagger", 30), d5 = durationOf("--dur-5", 320), d3 = durationOf("--dur-3", 160);
    const easeOut = getComputedStyle(document.documentElement).getPropertyValue("--ease-out").trim() || "ease-out";
    const easeMove = getComputedStyle(document.documentElement).getPropertyValue("--ease-move").trim() || "ease-in-out";
    svg.querySelectorAll<SVGElement>("[data-bar]").forEach((group, index) => {
      for (const node of group.querySelectorAll<SVGElement>(".fig-bar-col, .fig-bar-hatch, .fig-bar-edge")) node.animate([{ transform: "scaleY(0)" }, { transform: "scaleY(1)" }], { duration: d5, easing: easeOut, delay: index * stagger, fill: "backwards" });
      group.querySelector(".fig-bar-value")?.animate([{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: d3, easing: easeOut, delay: index * stagger + d5 * 0.7, fill: "backwards" });
    });
    const after = (values.length - 1) * stagger + d5;
    svg.querySelector(".fig-mean-line")?.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: d5, easing: easeMove, delay: after * 0.8, fill: "backwards" });
    for (const node of svg.querySelectorAll(".fig-mean-name, .fig-mean-value")) node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: d3, delay: after * 0.8 + d5 * 0.6, fill: "backwards" });
    svg.querySelector(".fig-note-group")?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: durationOf("--dur-4", 220), delay: after + d3, fill: "backwards" });
  }, [drawn, entered, shown, expanded, values.length]);

  const touch = useRef<ReturnType<typeof setTimeout> | null>(null);
  const indexAt = (clientX: number) => {
    if (!drawn || !svgRef.current) return null;
    const offset = clientX - svgRef.current.getBoundingClientRect().left;
    if (offset < drawn.g.x0 || offset > drawn.g.x1) return null;
    return Math.min(values.length - 1, Math.floor(((offset - drawn.g.x0) / (drawn.g.x1 - drawn.g.x0)) * values.length));
  };
  const readout = at === null ? null : changeReadout(values, labels, at.index, chart.format, narrow);
  const table = (): FigureTable => ({
    columns: [
      { label: xLabel, numeric: false },
      { label: yLabel, numeric: true, format: (value) => (typeof value === "number" ? formatValue(chart.format ? { ...chart.format, compact: false } : null, value) : String(value)) },
      { label: "Change from previous", numeric: true, format: (value) => (typeof value === "number" ? `${value > 0 ? "+" : value < 0 ? "−" : ""}${formatValue(chart.format ? { ...chart.format, compact: false } : null, Math.abs(value))}` : "") },
    ],
    rows: values.map((value, index) => [labels[index], value, index > 0 ? value - values[index - 1] : ""]),
  });
  const title = chart.title ?? null;
  const height = drawn ? drawn.g.height : reservedHeight("Chart", "bar", figureWidth, boxWidth);
  const aria = `Bar chart: ${yLabel.toLowerCase()} by ${xLabel.toLowerCase()}. ${labels.map((name, index) => `${name} ${formatValue(chart.format ? { ...chart.format, compact: false } : null, values[index])}`).join(", ")}.${point ? ` ${point.label}.` : ""}`;

  let head: ReactNode = null;
  if (readout) head = <div data-fig-readout aria-live="polite" className="fig-readout"><strong>{readout.head}</strong>{"  "}<Num text={readout.rest} /></div>;
  else head = <div data-fig-readout aria-live="polite" className="fig-readout" />;

  return (
    <FigureFrame
      type="Chart"
      chart="bar"
      state="ready"
      title={expanded ? null : title}
      caption={expanded ? null : chart.caption ?? null}
      tools={head}
      figureRef={figureRef}
      actions={expanded ? null : <FigureActions actions={actionsOf("Chart", "bar", shared)} title={title} table={table} figureRef={figureRef} />}
    >
      <div ref={boxRef} data-fig-wide data-fig-copy className="fig-plot-wrap fig-wide" style={{ height }}>
        {drawn ? (
          <svg
            ref={svgRef}
            data-fig-drawing
            className={cn("fig-svg", !shown && !expanded && !prefersReducedMotion() && "pre")}
            viewBox={`0 0 ${px(drawn.g.width)} ${px(drawn.g.height)}`}
            style={{ height: drawn.g.height }}
            tabIndex={0}
            role="img"
            aria-label={aria}
            onPointerMove={(event) => {
              const box = svgRef.current?.getBoundingClientRect();
              if (!box) return;
              const offsetY = event.clientY - box.top;
              if (offsetY < drawn.g.top - 8 || offsetY > drawn.g.bottom + 26) {
                if (event.pointerType === "mouse" && !at?.keys) setAt(null);
                return;
              }
              const index = indexAt(event.clientX);
              if (index !== at?.index || at?.keys) setAt(index === null ? null : { index, keys: false });
            }}
            onPointerDown={(event) => {
              if (event.pointerType === "mouse") return;
              if (touch.current) clearTimeout(touch.current);
              const index = indexAt(event.clientX);
              setAt(index === null ? null : { index, keys: false });
            }}
            onPointerLeave={(event) => {
              if (event.pointerType === "mouse") setAt(null);
              else touch.current = setTimeout(() => setAt(null), 2500);
            }}
            onFocus={(event) => {
              if (event.currentTarget.matches(":focus-visible")) setAt((current) => current ?? { index: 0, keys: true });
            }}
            onBlur={() => setAt(null)}
            onKeyDown={(event) => {
              const current = at?.index ?? 0;
              const to = ({ ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: values.length - 1 } as Record<string, number>)[event.key];
              if (to !== undefined) {
                event.preventDefault();
                setAt({ index: Math.max(0, Math.min(values.length - 1, to)), keys: true });
              } else if (event.key === "Escape") setAt(null);
            }}
          >
            <defs>
              <pattern id={hatchId} patternUnits="userSpaceOnUse" width={6} height={6} patternTransform="rotate(45)">
                <line x1={0} y1={0} x2={0} y2={6} className="fig-hatch-line" />
              </pattern>
            </defs>
            <g>
              {drawn.ticks.map((tick) => {
                const py = Math.round(drawn.y(tick)) + 0.5;
                return (
                  <g key={tick} className="fig-grid">
                    <line x1={px(drawn.g.x0)} x2={px(drawn.g.x1)} y1={py} y2={py} className={tick === 0 ? "base" : undefined} />
                    <text data-tick x={px(drawn.g.x0 - 10)} y={py} dy="0.34em" textAnchor="end" className="fig-tick"><Num svg text={fmt(tick)} /></text>
                  </g>
                );
              })}
            </g>
            {meanNote ? (
              <g>
                <line data-mean-line className="fig-mean-line" x1={px(drawn.g.x0)} x2={px(drawn.g.x1)} y1={Math.round(drawn.y(mean)) + 0.5} y2={Math.round(drawn.y(mean)) + 0.5} style={{ transformOrigin: `${px(drawn.g.x0)}px ${Math.round(drawn.y(mean)) + 0.5}px` }} />
                <text data-mean-name className="fig-mean-name" x={px(drawn.g.x1 + (drawn.g.roomy ? 10 : 8))} y={px(drawn.side.mean?.name ?? 0)}>{drawn.sideLabels[0]}</text>
                <text data-mean-value className="fig-mean-value" x={px(drawn.g.x1 + (drawn.g.roomy ? 10 : 8))} y={px(drawn.side.mean?.value ?? 0)}><Num svg text={meanText} /></text>
              </g>
            ) : null}
            {lines.map((note, index) => {
              const py = Math.round(drawn.y(note.at)) + 0.5;
              return (
                <g key={`y-${index}`}>
                  <line className="fig-mean-line" x1={px(drawn.g.x0)} x2={px(drawn.g.x1)} y1={py} y2={py} />
                  <text className="fig-mean-name" x={px(drawn.g.x1 + 8)} y={px(drawn.side.lines[index])}>{drawn.sideLabels[(meanNote ? 1 : 0) + index]}</text>
                </g>
              );
            })}
            <g>
              {drawn.bars.map((bar, index) => {
                const on = at?.index === index;
                return (
                  <g key={index} data-bar data-marked={index === marked ? "" : undefined} data-dim={at !== null && !on ? "" : undefined} className={cn("fig-bar", at?.keys && on && "is-kbd")}>
                    <rect data-hit className="fig-bar-hit" x={px(bar.band)} y={drawn.g.top} width={px(drawn.bars.length ? Math.max(0, drawn.g.x1 - drawn.g.x0) / drawn.bars.length : 0)} height={drawn.g.bottom - drawn.g.top} />
                    <path data-mark data-block className="fig-bar-col" d={columnPath(bar.bx, bar.by, bar.bw, bar.bh)} style={{ transformOrigin: `${px(bar.bx + bar.bw / 2)}px ${px(drawn.y(0))}px` }} />
                    {index === marked ? (
                      <>
                        <path data-hatch className="fig-bar-hatch" fill={`url(#${hatchId})`} d={columnPath(bar.bx, bar.by, bar.bw, bar.bh)} style={{ transformOrigin: `${px(bar.bx + bar.bw / 2)}px ${px(drawn.y(0))}px` }} />
                        <path data-edge-mark className="fig-bar-edge" d={columnPath(bar.bx + 1, bar.by + 1, bar.bw - 2, bar.bh - 1, 3)} style={{ transformOrigin: `${px(bar.bx + bar.bw / 2)}px ${px(drawn.y(0))}px` }} />
                      </>
                    ) : null}
                    <rect className="fig-focus-ring" rx={6} x={px(bar.bx - 4)} y={px(bar.by - 26)} width={px(bar.bw + 8)} height={px(bar.bh + 30)} />
                    {drawn.valuesFit ? <text data-value className="fig-bar-value" textAnchor="middle" x={px(bar.bx + bar.bw / 2)} y={px(bar.by - 9)}><Num svg text={fmt(values[index])} /></text> : null}
                  </g>
                );
              })}
            </g>
            {drawn.note ? (
              <g className="fig-note-group">
                <line data-edge className="fig-note-leader" x1={drawn.note.leader[0]} x2={drawn.note.leader[0]} y1={px(drawn.note.leader[1])} y2={px(drawn.note.leader[2])} />
                <text data-note className="fig-note" textAnchor="middle">
                  {drawn.note.lines.map((line, index) => (
                    <tspan key={index} x={px(drawn.note!.x)} y={px(drawn.note!.base - (drawn.note!.lines.length - 1 - index) * drawn.note!.step)} className={index === 0 ? "fig-note-head" : "fig-note-body"}>{line}</tspan>
                  ))}
                </text>
              </g>
            ) : null}
            <g>
              {drawn.bars.map((bar, index) => (
                <text key={index} className="fig-tick fig-bar-cat" textAnchor="middle" x={px(bar.bx + bar.bw / 2)} y={drawn.g.bottom + 8 + drawn.text.tick}>{drawn.categories[index]}</text>
              ))}
            </g>
          </svg>
        ) : null}
      </div>
    </FigureFrame>
  );
}
