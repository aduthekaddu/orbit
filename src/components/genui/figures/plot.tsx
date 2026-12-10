"use client";

import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react";
import { scaleLinear } from "d3-scale";
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { evalPlot, parsePlotExpr, samplePlot, type PlotNode } from "@/lib/genui/plot-expr";
import { cn } from "@/lib/utils";
import { actionsOf, FigureActions, FigureFrame, type FigureTable } from "../figure-frame";
import { prefersReducedMotion, useClient, useFigureEnter, useMotionStop } from "../use-figure-enter";
import { stepOf, useElementWidth } from "../use-figure-size";
import { useFigureText } from "../use-figure-text";
import { tokenMs, traceIn } from "./diagram-draw";
import { diagramTextWidth } from "./diagram-text";
import { fitText } from "./measure";
import type { DrawingProps } from "./index";
import { Num } from "./num";

// Plot (proto/figures/js/plot.js): functions of x with sliders for their parameters. Each expression is a parsed tree
// (plot-expr.ts), never code. A slider redraws every curve in the frame its value changes; Reset restores them. Hover, a
// finger or the arrow keys put a hairline on the plot with a dot on each curve and a readout of x and every y, placed
// each frame with no easing. Data lists x and each y at 13 points.

type Fn = { expr: string; label?: string | null };
type Param = { name: string; label?: string | null; min: number; max: number; step?: number | null; value: number };
type PlotProps = { title?: string | null; x: [number, number]; xTicks?: "pi" | null; y?: [number, number] | null; functions: Fn[]; params?: Param[] | null; readout?: { label: string; expr: string } | null; caption?: string | null };

const HUES = ["var(--data-1-edge)", "var(--data-2-edge)", "var(--data-3-edge)"];
/** The narrowest drawing; a narrower box scrolls it sideways. */
const LEAST_WIDTH = 200;
const px = (value: number) => Number(value.toFixed(2));
const minus = (text: string) => text.replace(/^-/, "−");
/** Decimals that show each step of a slider: two, as the prototype prints, or more for a finer step, up to six. */
const digitsOf = (param: Param) => Math.min(6, Math.max(2, Math.ceil(-Math.log10(param.step ?? (param.max - param.min) / 100) - 1e-9)));
/** A slider's value at its step's precision. */
const fmtK = (value: number, digits = 2) => minus(value.toFixed(digits));
const fmtY = (value: number) => (!Number.isFinite(value) ? "—" : Math.abs(value) < 0.005 ? "0.00" : minus(value.toFixed(2)));
const numbers = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });
const fmtTick = (value: number) => minus(numbers.format(value));

/** x in units of π when the ticks are: an exact fraction with a small denominator when there is one, else 0.43π. */
function fmtX(x: number, pi: boolean) {
  if (!pi) return fmtTick(Number(x.toFixed(2)));
  const k = x / Math.PI;
  if (Math.abs(k) < 0.001) return "0";
  for (const d of [1, 2, 3, 4, 6, 12]) {
    const n = Math.round(k * d);
    if (Math.abs(k * d - n) < 0.002) return `${n < 0 ? "−" : ""}${Math.abs(n) === 1 ? "" : Math.abs(n)}π${d === 1 ? "" : `/${d}`}`;
  }
  return `${minus(k.toFixed(2))}π`;
}

/** A value as a multiple of π: "π", "2π" or "0.5π". */
function piText(value: number) {
  const k = value / Math.PI;
  if (Math.abs(k - 1) < 0.005) return "π";
  return `${minus(k.toFixed(2).replace(/0+$/, "").replace(/\.$/, ""))}π`;
}

/**
 * An expression as people write it, with the sliders' values in place: "2*pi/k" reads "2π ÷ 2.00" and "k*x" reads
 * "2.00x". A product is written without its sign only after a number, π or ")" and before a name or "(", so names never
 * run together ("x*k" reads "x × 2.00"). Each value is marked so the equation can set it in bold.
 */
function pretty(source: string, params: Param[], values: Record<string, number>): (string | { value: string })[] {
  const tokens = source.match(/[A-Za-z_]+|\d+\.?\d*|\.\d+|\s+|\S/g) ?? [];
  const byName = new Map(params.map((param) => [param.name, param]));
  const parts: (string | { value: string })[] = [];
  const push = (part: string | { value: string }) => {
    const last = parts.at(-1);
    if (typeof part === "string" && typeof last === "string") parts[parts.length - 1] = last + part;
    else parts.push(part);
  };
  const solid = (k: number, by: number) => {
    for (let i = k + by; i >= 0 && i < tokens.length; i += by) if (!/^\s+$/.test(tokens[i])) return tokens[i];
    return "";
  };
  tokens.forEach((token, k) => {
    if (/^\s+$/.test(token)) {
      if (!/^[*/]$/.test(solid(k, -1)) && !/^[*/]$/.test(solid(k, 1))) push(token);
    } else if (token === "*") {
      const before = solid(k, -1), after = solid(k, 1);
      const quantity = /^[\d.]/.test(before) || before === "pi" || before === ")" || byName.has(before);
      push(quantity && /^[A-Za-z_(]/.test(after) && !byName.has(after) ? "" : " × ");
    } else if (token === "/") push(" ÷ ");
    else if (token === "pi") push("π");
    else {
      // A label may write a product as people do, "kx": a slider's name joined to x.
      const name = byName.has(token) ? token : token.endsWith("x") && byName.has(token.slice(0, -1)) ? token.slice(0, -1) : null;
      if (name === null) push(token);
      else {
        push({ value: fmtK(values[name], digitsOf(byName.get(name)!)) });
        if (name !== token) push("x");
      }
    }
  });
  return parts.length ? parts : [source];
}
const plain = (parts: (string | { value: string })[]) => parts.map((part) => (typeof part === "string" ? part : part.value)).join("");

/** The furthest from 0 an automatic y range reaches, so its span and every scale step stay finite. */
const Y_LIMIT = 1e300;

/** The y range a plot with no `y` shows: what its curves take at the sliders' first values, outliers left out. */
function autoRange(trees: PlotNode[], values: Record<string, number>, x: [number, number]): [number, number] {
  const ys: number[] = [];
  for (const tree of trees) for (const piece of samplePlot(tree, values, x, Infinity, 120)) for (const point of piece) ys.push(point.y);
  if (!ys.length) return [-1, 1];
  // A range wider than about 1e308 has a span that is not a number: the ends are held well inside it.
  for (let i = 0; i < ys.length; i++) ys[i] = Math.max(-Y_LIMIT, Math.min(Y_LIMIT, ys[i]));
  ys.sort((p, q) => p - q);
  const low = ys[Math.floor((ys.length - 1) * 0.02)], high = ys[Math.ceil((ys.length - 1) * 0.98)];
  if (high - low < 1e-9) return low === 0 ? [-1, 1] : [low - Math.abs(low) * 0.1, high + Math.abs(high) * 0.1];
  const pad = (high - low) * 0.1;
  return [low - pad, high + pad];
}

export function PlotDrawing({ props, shared }: DrawingProps) {
  const spec = props as unknown as PlotProps;
  const params = useMemo(() => spec.params ?? [], [spec.params]);
  const names = useMemo(() => params.map((param) => param.name), [params]);
  const trees = useMemo(() => spec.functions.map((fn) => {
    const parsed = parsePlotExpr(fn.expr, names);
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.tree;
  }), [spec.functions, names]);
  const readoutTree = useMemo(() => {
    if (!spec.readout) return null;
    const parsed = parsePlotExpr(spec.readout.expr, names);
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.tree;
  }, [spec.readout, names]);
  const first = useMemo(() => Object.fromEntries(params.map((param) => [param.name, param.value])) as Record<string, number>, [params]);
  const [values, setValues] = useState(first);
  const x = spec.x;
  const pi = spec.xTicks === "pi";
  const yRange = useMemo((): [number, number] => spec.y ?? autoRange(trees, first, x), [spec.y, trees, first, x]);

  const figureRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const width = useElementWidth(bodyRef);
  const text = useFigureText();
  const client = useClient();
  const { entered } = useFigureEnter(figureRef);
  const tick = Math.max(12, 0.75 * text.root);
  const labelSize = Math.max(12, 0.78125 * text.root);

  const labels = spec.functions.map((fn) => plain(pretty(fn.label ?? fn.expr, params, values)));
  const layout = useMemo(() => {
    if (width <= 0) return null;
    const W = Math.max(width, LEAST_WIDTH);
    const phone = W < 520;
    const H = phone ? 230 : 280;
    const yTicks = scaleLinear().domain(yRange).ticks(3);
    const left = Math.max(phone ? 30 : 34, Math.ceil(Math.max(...yTicks.map((value) => diagramTextWidth(fmtTick(value), tick, 450, true)))) + 14);
    const right = phone ? 8 : Math.min(Math.max(92, Math.ceil(Math.max(...labels.map((label) => diagramTextWidth(label, labelSize, 600)))) + 30), Math.round(W * 0.35));
    const m = { l: left, r: right, t: 12, b: 30 };
    const X = scaleLinear().domain(x).range([m.l, W - m.r]);
    const Y = scaleLinear().domain(yRange).range([H - m.b, m.t]);
    let xTicks: { value: number; label: string }[];
    if (pi) {
      const count = Math.max(2, Math.floor((W - m.l - m.r) / 56));
      const half = Math.PI / 2;
      const step = [1, 2, 4, 8, 16, 32, 64].find((each) => (x[1] - x[0]) / (half * each) <= count) ?? 64;
      xTicks = [];
      for (let k = Math.ceil(x[0] / (half * step)) * step; k * half <= x[1] + 1e-9; k += step) xTicks.push({ value: k * half, label: fmtX(k * half, true) });
    } else xTicks = X.ticks(Math.max(2, Math.floor((W - m.l - m.r) / 80))).map((value) => ({ value, label: fmtTick(value) }));
    return { W, H, m, X, Y, phone, yTicks, xTicks, scroll: W > width + 0.5 };
  }, [width, yRange, x, pi, tick, labelSize, labels.join("\u0000")]); // eslint-disable-line react-hooks/exhaustive-deps

  // Each curve at the sliders' values: pieces of 361 samples, a pole ending one piece and starting the next. Values far
  // outside the plot are held two plot heights away, so a path's numbers stay small; the clip hides them.
  const curves = useMemo(() => {
    if (!layout) return [];
    const span = yRange[1] - yRange[0];
    const clamp = (value: number) => Math.max(-layout.H * 2, Math.min(layout.H * 3, value));
    // A point whose place is not a number ends its piece, so no path ever holds NaN.
    const placed = (piece: { x: number; y: number }[]) => {
      const runs: string[][] = [[]];
      for (const point of piece) {
        const sx = layout.X(point.x), sy = clamp(layout.Y(point.y));
        if (Number.isFinite(sx) && Number.isFinite(sy)) runs[runs.length - 1].push(`${runs[runs.length - 1].length ? "L" : "M"}${px(sx)},${px(sy)}`);
        else if (runs[runs.length - 1].length) runs.push([]);
      }
      return runs.filter((run) => run.length > 1).map((run) => run.join("")).join("");
    };
    return trees.map((tree) => samplePlot(tree, values, x, span).map(placed).join(""));
  }, [layout, trees, values, x, yRange]);
  const readout = readoutTree ? evalPlot(readoutTree, values) : null;

  // The hairline: where it stands (x), and whether a key put it there, which says it aloud.
  const [hover, setHover] = useState<{ x: number; kbd: boolean } | null>(null);
  const [spoken, setSpoken] = useState("");
  const rows = hover ? trees.map((tree, i) => ({ i, y: evalPlot(tree, { ...values, x: hover.x }) })) : [];
  const showAt = (at: number, kbd: boolean) => {
    const clamped = Math.max(x[0], Math.min(x[1], at));
    setHover({ x: clamped, kbd });
    if (kbd) setSpoken(`x ${fmtX(clamped, pi)}: ${trees.map((tree, i) => `${labels[i]} ${fmtY(evalPlot(tree, { ...values, x: clamped }))}`).join(", ")}`);
  };
  const hide = () => {
    setHover(null);
    setSpoken("");
  };
  // The readout moves in the frame the hand does, to whichever side of the hairline has room.
  useLayoutEffect(() => {
    const tip = tipRef.current;
    const svg = svgRef.current;
    const body = bodyRef.current;
    if (!tip || !svg || !body || !layout || !hover) return;
    const gx = layout.X(hover.x);
    const tw = tip.offsetWidth;
    const top = svg.getBoundingClientRect().top - body.getBoundingClientRect().top + layout.m.t;
    const right = gx + 14 + tw <= layout.W - layout.m.r + (layout.phone ? 0 : 60);
    const left = Math.max(0, Math.min(right ? gx + 14 : gx - 14 - tw, layout.W - tw));
    tip.style.translate = `${Math.round(left)}px ${Math.round(top)}px`;
  });
  const touch = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (touch.current) clearTimeout(touch.current);
  }, []);
  const xAt = (clientX: number) => {
    const svg = svgRef.current;
    if (!svg || !layout) return x[0];
    const box = svg.getBoundingClientRect();
    return layout.X.invert((clientX - box.left) * (layout.W / box.width));
  };
  const inside = (event: PointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg || !layout) return false;
    const box = svg.getBoundingClientRect();
    const scale = layout.W / box.width;
    const sx = (event.clientX - box.left) * scale, sy = (event.clientY - box.top) * scale;
    return sx >= layout.m.l - 8 && sx <= layout.W - layout.m.r + 8 && sy >= layout.m.t - 8 && sy <= layout.H - layout.m.b + 8;
  };
  const onKey = (event: KeyboardEvent<SVGSVGElement>) => {
    const step = pi ? Math.PI / 24 : (x[1] - x[0]) / 48;
    const at = hover?.x ?? x[0];
    const to = ({ ArrowRight: at + step, ArrowLeft: at - step, PageUp: at + step * 6, PageDown: at - step * 6 } as Record<string, number>)[event.key];
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      showAt(event.key === "Home" ? x[0] : x[1], true);
    } else if (to !== undefined) {
      event.preventDefault();
      showAt(Math.round(to / step) * step, true);
    } else if (event.key === "Escape") hide();
  };

  // A slider's value snaps to its step from its minimum, rounded to 6 decimals, so a long drag gathers no drift.
  const setParam = (param: Param, raw: number) => {
    const step = param.step ?? (param.max - param.min) / 100;
    const snapped = Number((param.min + Math.round((raw - param.min) / step) * step).toFixed(6));
    setValues((current) => ({ ...current, [param.name]: Math.max(param.min, Math.min(param.max, snapped)) }));
  };

  // The draw-in: the grid fades in, each curve traces from the left, then its label. Once.
  const [drawn, setDrawn] = useState(false);
  useMotionStop(figureRef);
  useEffect(() => {
    const svg = svgRef.current;
    if (!client || drawn || !entered || !svg || !layout) return;
    setDrawn(true);
    if (prefersReducedMotion()) return;
    const d4 = tokenMs("--dur-4", 220);
    const d6 = tokenMs("--dur-6", 520);
    const stagger = tokenMs("--stagger-trace", 60);
    svg.querySelector("[data-plot-grid]")?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: d4, fill: "backwards" });
    svg.querySelectorAll("path[data-curve]").forEach((path, i) => traceIn(path, { duration: d6, delay: 120 + i * stagger }));
    svg.querySelectorAll("[data-curve-label], [data-curve-key]").forEach((label) => label.animate([{ opacity: 0 }, { opacity: 1 }], { duration: d4, delay: 120 + d6 * 0.8, fill: "backwards" }));
  }, [client, drawn, entered, layout]);

  const equation = (() => {
    const last = pretty(spec.functions[spec.functions.length - 1].expr, params, values);
    const set = (parts: (string | { value: string })[]) => parts.map((part, i) => (typeof part === "string" ? <Fragment key={i}>{part}</Fragment> : <b key={i}><Num text={part.value} /></b>));
    let value: ReactNode = null;
    if (spec.readout && readout !== null) {
      value = !Number.isFinite(readout) ? <> = <b>—</b></> : pi ? <> = <b><Num text={piText(readout)} /></b> ≈ <Num text={fmtY(readout)} /></> : <> = <b><Num text={fmtY(readout)} /></b></>;
    }
    return (
      <div data-plot-equation data-snap className="pl-eq">
        <span className="pl-eq-f">y = {set(last)}</span>
        {spec.readout ? <span className="pl-eq-r">{`${spec.readout.label} = `}<Num text={plain(pretty(spec.readout.expr, params, values))} />{value}</span> : null}
      </div>
    );
  })();

  const table = (): FigureTable => {
    const xs = Array.from({ length: 13 }, (_, i) => x[0] + (i / 12) * (x[1] - x[0]));
    return {
      columns: [{ label: "x", numeric: true }, ...labels.map((label) => ({ label, numeric: true }))],
      rows: xs.map((at) => [fmtX(at, pi), ...trees.map((tree) => fmtY(evalPlot(tree, { ...values, x: at })))]),
    };
  };
  const title = spec.title ?? null;
  const clipId = `plot-clip-${useId().replace(/[^A-Za-z0-9]/g, "")}`;
  const readoutSentence = spec.readout && readout !== null ? ` ${spec.readout.label} ${fmtY(readout)}.` : "";
  const label = `Plot of ${labels.join(" and ")}${params.length ? ` with ${params.map((param) => `${param.label ?? param.name} = ${fmtK(values[param.name], digitsOf(param))}`).join(", ")}` : ""}.${readoutSentence}`;
  const pre = client && !drawn && !prefersReducedMotion();
  const narrow = stepOf(width || 480) === "narrow";

  const tools = params.length ? (
    <Button type="button" variant="outline" className="fig-btn pl-reset pointer-coarse:h-10" onClick={() => {
      setValues(first);
      if (hover) showAt(hover.x, hover.kbd);
    }}>
      <ArrowCounterClockwiseIcon weight="bold" aria-hidden className="size-3.5" />Reset
    </Button>
  ) : null;

  // A curve's name keeps to its column (or, under 520 px, to the plot) and ends in an ellipsis; Data has it whole.
  const fitted = layout ? labels.map((label) => fitText(label, layout.phone ? Math.max(40, layout.W - layout.m.l - layout.m.r - 28) : layout.m.r - 26, labelSize, 600)) : labels;
  // A tick label at either end moves in so it stays inside the drawing.
  const edgeX = (vx: number, label: string) => {
    const half = diagramTextWidth(label, tick, 450) / 2 + 1;
    return layout ? Math.min(Math.max(vx, half), layout.W - half) : vx;
  };
  const drawing = layout ? (
    <svg
      ref={svgRef}
      data-fig-drawing
      role="img"
      tabIndex={0}
      aria-label={label}
      className={cn("fig-svg pl-svg", hover && "hovering", pre && "pre")}
      viewBox={`0 0 ${px(layout.W)} ${layout.H}`}
      style={{ width: layout.W, height: layout.H }}
      onPointerDown={(event) => {
        if (event.pointerType === "mouse" || !inside(event)) return;
        if (touch.current) clearTimeout(touch.current);
        event.currentTarget.setPointerCapture(event.pointerId);
        showAt(xAt(event.clientX), false);
      }}
      onPointerMove={(event) => {
        if (event.pointerType === "mouse") {
          if (inside(event)) showAt(xAt(event.clientX), false);
          else hide();
          return;
        }
        if (event.currentTarget.hasPointerCapture(event.pointerId)) showAt(xAt(event.clientX), false);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") hide();
      }}
      onPointerUp={(event) => {
        if (event.pointerType === "mouse") return;
        if (touch.current) clearTimeout(touch.current);
        touch.current = setTimeout(hide, 1500);
      }}
      onPointerCancel={(event) => {
        // The browser took the touch over to scroll: no pointerup follows.
        if (event.pointerType === "mouse") return;
        if (touch.current) clearTimeout(touch.current);
        hide();
      }}
      onFocus={(event) => {
        if (event.currentTarget.matches(":focus-visible")) showAt(hover?.x ?? (x[0] + x[1]) / 4, true);
      }}
      onBlur={hide}
      onKeyDown={onKey}
    >
      <defs>
        <clipPath id={clipId}>
          <rect x={layout.m.l - 3} y={layout.m.t - 3} width={px(layout.W - layout.m.l - layout.m.r + 6)} height={layout.H - layout.m.t - layout.m.b + 6} />
        </clipPath>
      </defs>
      <g data-plot-grid>
        <g data-y-axis>
          {layout.yTicks.map((value) => {
            const py = Math.round(layout.Y(value)) + 0.5;
            return (
              <g key={value}>
                <line className={value === 0 ? "pl-base" : "pl-grid"} x1={layout.m.l} x2={px(layout.W - layout.m.r)} y1={py} y2={py} />
                <text className="fig-tick" x={layout.m.l - 10} y={py} dy="0.34em" textAnchor="end">{fmtTick(value)}</text>
              </g>
            );
          })}
        </g>
        <g data-x-axis>
          {layout.xTicks.map(({ value, label: tickLabel }) => {
            const vx = Math.round(layout.X(value)) + 0.5;
            return (
              <g key={value}>
                {vx > layout.m.l + 1 ? <line className="pl-grid" x1={vx} x2={vx} y1={layout.m.t} y2={layout.H - layout.m.b} /> : null}
                <text className="fig-tick" x={edgeX(vx, tickLabel)} y={layout.H - layout.m.b + 20} textAnchor="middle">{tickLabel}</text>
              </g>
            );
          })}
        </g>
      </g>
      <g clipPath={`url(#${clipId})`}>
        {curves.map((d, i) => <path key={i} data-curve data-mark className="pl-curve" d={d} style={{ stroke: HUES[i] }} />)}
      </g>
      <g>
        {fitted.map((name, i) => {
          const widest = Math.max(...fitted.map((one) => diagramTextWidth(one, labelSize, 600)));
          let lx: number, ly: number, kx: number;
          if (layout.phone) {
            ly = layout.m.t + 13 + i * 17;
            const right = layout.W - layout.m.r - 2;
            lx = right - widest;
            kx = lx - 16;
          } else {
            const ends = spread(trees.map((tree, k) => {
              const end = layout.Y(evalPlot(tree, { ...values, x: x[1] }));
              return Number.isFinite(end) ? end + (k === 0 ? -8 : 14) + 4 : layout.m.t + 13 + k * 17;
            }), 17, layout.m.t + 12, layout.H - layout.m.b);
            ly = ends[i];
            lx = layout.W - layout.m.r + 22;
            kx = layout.W - layout.m.r + 8;
          }
          return (
            <g key={i}>
              <line data-curve-key className="pl-key" x1={px(kx)} x2={px(kx + 8)} y1={px(ly - 4)} y2={px(ly - 4)} style={{ stroke: HUES[i] }} />
              <text data-curve-label className="pl-flabel" x={px(lx)} y={px(ly)}>{name}</text>
            </g>
          );
        })}
      </g>
      <g className="pl-hover" data-fig-skip={hover ? undefined : ""}>
        {hover ? (
          <>
            <line data-plot-hairline className="pl-xhair" x1={Math.round(layout.X(hover.x)) + 0.5} x2={Math.round(layout.X(hover.x)) + 0.5} y1={layout.m.t} y2={layout.H - layout.m.b} />
            {rows.map(({ i, y }) => (Number.isFinite(y) && y >= yRange[0] && y <= yRange[1] ? <circle key={i} data-plot-dot className="pl-dot" r={4} cx={px(layout.X(hover.x))} cy={px(layout.Y(y))} style={{ fill: HUES[i] }} /> : null))}
          </>
        ) : <line data-plot-hairline className="pl-xhair" x1={0} x2={0} y1={0} y2={0} />}
      </g>
      <rect className="fig-plot-focus" rx={8} x={layout.m.l - 6} y={layout.m.t - 6} width={px(layout.W - layout.m.l - layout.m.r + 12)} height={layout.H - layout.m.t - layout.m.b + 12} />
    </svg>
  ) : null;

  return (
    <FigureFrame
      type="Plot"
      state="ready"
      title={title}
      caption={spec.caption ?? null}
      tools={tools}
      figureRef={figureRef}
      actions={<FigureActions actions={actionsOf("Plot", null, shared)} title={title} table={table} figureRef={figureRef} />}
    >
      <div ref={bodyRef} data-fig-copy className="pl-body fig-plot-wrap">
        <div data-plot-controls className={cn("pl-ctrl", narrow && "narrow")}>
          {params.map((param) => {
            const value = values[param.name];
            const step = param.step ?? (param.max - param.min) / 100;
            return (
              <label key={param.name} data-plot-slider className="pl-slider">
                <span data-plot-name data-snap className="pl-name">{param.label ?? param.name}</span>
                <input
                  type="range"
                  min={param.min}
                  max={param.max}
                  step={step}
                  value={value}
                  aria-valuetext={`${param.label ?? param.name} = ${fmtK(value, digitsOf(param))}`}
                  style={{ "--fill": `${((value - param.min) / (param.max - param.min)) * 100}%` } as CSSProperties}
                  onChange={(event) => setParam(param, Number(event.currentTarget.value))}
                />
                <output data-plot-value data-snap className="pl-val">{fmtK(value, digitsOf(param))}</output>
              </label>
            );
          })}
          {equation}
        </div>
        {layout?.scroll ? <div className="fig-hscroll" tabIndex={0} role="region" aria-label={`${title ?? "Plot"}, scrolls sideways`}>{drawing}</div> : drawing}
        <span data-plot-live aria-live="polite" className="sr-only">{spoken}</span>
        <div ref={tipRef} data-fig-tip data-fig-skip={hover ? undefined : ""} aria-hidden className={cn("fig-tip pl-tip", hover && "on")}>
          {hover ? (
            <>
              <div className="fig-tip-year">{`x = ${fmtX(hover.x, pi)}`}</div>
              {rows.map(({ i, y }) => (
                <div key={i} className="fig-tip-row">
                  <span className="fig-tip-key" style={{ background: HUES[i] }} />
                  <span className="fig-tip-value"><Num text={fmtY(y)} /></span>
                  <span className="fig-tip-name">{labels[i]}</span>
                </div>
              ))}
            </>
          ) : null}
        </div>
      </div>
    </FigureFrame>
  );
}

/** Label tops at least `gap` apart, in their order, held between `top` and `bottom`. */
function spread(wanted: number[], gap: number, top: number, bottom: number) {
  const order = wanted.map((y, i) => ({ y: Math.max(top, Math.min(bottom, y)), i })).sort((p, q) => p.y - q.y);
  for (let k = 1; k < order.length; k++) order[k].y = Math.max(order[k].y, order[k - 1].y + gap);
  const over = order.length ? order[order.length - 1].y - bottom : 0;
  if (over > 0) for (const entry of order) entry.y -= over;
  const out: number[] = [];
  for (const entry of order) out[entry.i] = entry.y;
  return out;
}
