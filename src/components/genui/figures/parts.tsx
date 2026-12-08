"use client";

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatValue, type NumberFormat } from "@/lib/genui/chart-math";
import { partsModel, partWidths } from "@/lib/genui/parts-math";
import { cn } from "@/lib/utils";
import { actionsOf, FigureActions, FigureFrame, partsDrawingHeight, type FigureTable } from "../figure-frame";
import { prefersReducedMotion, useClient, useFigureEnter, useMotionStop } from "../use-figure-enter";
import { stepOf, useElementWidth } from "../use-figure-size";
import type { DrawingProps } from "./index";
import { fitText, textWidth } from "./measure";
import { Num } from "./num";

// Parts (proto/figures/js/parts.js): one bar split into parts, largest first, on the one-hue ramp. A part is named
// inside when its label fits, on a leader line below when it does not, and in a list of rows in a narrow figure or when
// the labels below cannot stand in one row.

type PartsProps = {
  title?: string | null;
  format?: NumberFormat | null;
  total?: number | null;
  groups?: { id: string; label: string }[] | null;
  items: { label: string; value: number; group?: string | null }[];
  caption?: string | null;
};

const px = (value: number) => Number(value.toFixed(2));

/* The ramp: the five --seq stops of the theme, interpolated in OKLab to one step per part; each part's ink is the one
   of the two inks that reads best on it, moved away from that ink until it reaches 4.5:1. */
const hexRgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const toLin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLin = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
function toOklab([r, g, b]: number[]) {
  [r, g, b] = [r, g, b].map(toLin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), q = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * q, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * q, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * q];
}
function fromOklab([L, A, B]: number[]) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3, m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3, q = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * q, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * q, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * q].map((c) => Math.min(1, Math.max(0, fromLin(c))));
}
const toHex = (rgb: number[]) => `#${rgb.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}`;
const luminance = (rgb: number[]) => 0.2126 * toLin(rgb[0]) + 0.7152 * toLin(rgb[1]) + 0.0722 * toLin(rgb[2]);
const contrast = (a: number[], b: number[]) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

/** A token's color as sRGB hex, through a probe, since --seq-N is light-dark() and only the page can resolve it. */
function tokenHex(probe: HTMLElement, name: string) {
  probe.style.color = `var(${name})`;
  const match = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/.exec(getComputedStyle(probe).color);
  return match ? toHex(match.slice(1, 4).map((v) => Number(v) / 255)) : "#2a78d6";
}

function rampColors(count: number, probe: HTMLElement) {
  const stops = [1, 2, 3, 4, 5].map((k) => toOklab(hexRgb(tokenHex(probe, `--seq-${k}`))));
  const inks = [tokenHex(probe, "--ink-on-ink"), tokenHex(probe, "--ink")].map(hexRgb).sort((a, b) => luminance(a) - luminance(b));
  return Array.from({ length: count }, (_, i) => {
    const t = count === 1 ? 1 : 1 - i / (count - 1);
    const p = t * (stops.length - 1), k = Math.min(stops.length - 2, Math.floor(p)), f = p - k;
    let lab = stops[k].map((v, j) => v + (stops[k + 1][j] - v) * f);
    let rgb = fromOklab(lab);
    const ink = contrast(rgb, inks[0]) >= contrast(rgb, inks[1]) ? inks[0] : inks[1];
    const away = ink === inks[0] ? 0.008 : -0.008;
    for (let n = 0; n < 12 && contrast(rgb, ink) < 4.6; n++) {
      lab = [lab[0] + away, lab[1], lab[2]];
      rgb = fromOklab(lab);
    }
    return { fill: toHex(rgb), ink: toHex(ink) };
  });
}

/** A part: square inner corners, 8 px on the bar's two outer ends. */
function segmentPath(x: number, y: number, w: number, h: number, rl: number, rr: number) {
  rl = Math.min(rl, w / 2, h / 2);
  rr = Math.min(rr, w / 2, h / 2);
  return `M${px(x + rl)},${px(y)}H${px(x + w - rr)}${rr ? `A${px(rr)},${px(rr)} 0 0 1 ${px(x + w)},${px(y + rr)}` : ""}V${px(y + h - rr)}${rr ? `A${px(rr)},${px(rr)} 0 0 1 ${px(x + w - rr)},${px(y + h)}` : ""}H${px(x + rl)}${rl ? `A${px(rl)},${px(rl)} 0 0 1 ${px(x)},${px(y + h - rl)}` : ""}V${px(y + rl)}${rl ? `A${px(rl)},${px(rl)} 0 0 1 ${px(x + rl)},${px(y)}` : ""}Z`;
}

export function PartsDrawing({ props, shared }: DrawingProps) {
  const spec = props as unknown as PartsProps;
  const figureRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const probeRef = useRef<HTMLSpanElement>(null);
  const width = useElementWidth(bodyRef);
  const client = useClient();
  const { near, entered } = useFigureEnter(figureRef);
  const clipId = `parts-clip-${useId().replace(/[^A-Za-z0-9]/g, "")}`;
  const model = useMemo(() => partsModel(spec.items, spec.total), [spec.items, spec.total]);
  const parts = model.parts;
  const count = parts.length;
  const money = (value: number) => formatValue(spec.format ?? null, value);
  const [mode, setMode] = useState<"amount" | "share">("amount");
  const [at, setAt] = useState<{ index: number; keys: boolean } | null>(null);
  // The row a tap or a click chose, apart from the one focus or a hover shows: a touch browser focuses a row before its
  // click, so the click must not read focus's choice as its own.
  const [picked, setPicked] = useState<number | null>(null);
  const [colors, setColors] = useState<{ fill: string; ink: string }[] | null>(null);
  const [shown, setShown] = useState(false);
  const narrow = stepOf(width) === "narrow";
  const groups = spec.groups ?? [];

  // The ramp differs by theme, so it is read from the page, and again when the theme changes.
  useEffect(() => {
    const probe = probeRef.current;
    if (!probe) return;
    const paint = () => setColors(rampColors(count, probe));
    paint();
    const observer = new MutationObserver(paint);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
    const scheme = matchMedia("(prefers-color-scheme: light)");
    scheme.addEventListener("change", paint);
    return () => {
      observer.disconnect();
      scheme.removeEventListener("change", paint);
    };
  }, [count]);

  const valueText = (index: number) => (mode === "amount" ? money(parts[index].value) : parts[index].shareText);

  const layout = useMemo(() => {
    if (!client || width <= 0 || !near) return null;
    const root = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const size = Math.max(12, 0.78125 * root);
    // The bar and the lines around it grow with the text size, so two lines of a name and an amount always fit a part.
    const k = Math.max(1, size / 12.5);
    const barH = Math.round(44 * k), barY = 4, gap = 1.5, padX = 10;
    const drawn = parts.map((part, index) => ({ part, index })).filter(({ part }) => part.drawn);
    const avail = width - gap * Math.max(0, drawn.length - 1);
    const widths = partWidths(parts, model.total, avail);
    let x = 0;
    const geo = new Map<number, { x: number; w: number; inside: boolean; insideName: boolean }>();
    const widest = (index: number) => Math.max(textWidth(parts[index].label, size, 600), textWidth(money(parts[index].value), size, 450), textWidth(parts[index].shareText, size, 450));
    for (const { part, index } of drawn) {
      const w = widths[index];
      geo.set(index, { x, w, inside: widest(index) + 2 * padX <= w, insideName: false });
      x += w + gap;
    }
    // Labels that do not fit inside go on leader lines under the bar, pushed apart; runs that would overlap take
    // their own level, 5 px apart. When they cannot all stand in one row, the list under the bar names every part, as
    // in a narrow figure, and a part names itself inside when its name alone fits.
    const outside = drawn.filter(({ index }) => !geo.get(index)!.inside).map(({ index }) => {
      const g = geo.get(index)!;
      const room = Math.max(40, width / 2);
      const name = fitText(parts[index].label, room, size, 600);
      const w = Math.min(room, Math.max(textWidth(name, size, 600), textWidth(money(parts[index].value), size, 450), textWidth(parts[index].shareText, size, 450)));
      return { index, name, cx: g.x + g.w / 2, w, lx: 0, level: 0 };
    });
    // The row ends 2 px short of the figure's edge: a label drawn in SVG can come out a pixel wider than the canvas
    // measured it.
    const row = width - 2;
    const list = narrow || outside.reduce((sum, label) => sum + label.w, 0) + 14 * Math.max(0, outside.length - 1) > row;
    if (list) for (const [index, g] of geo) g.insideName = !g.inside && textWidth(parts[index].label, size, 600) + 2 * padX <= g.w;
    const out = list ? [] : outside;
    for (const label of out) label.lx = Math.min(row - label.w, Math.max(0, label.cx - label.w / 2));
    for (let k = 1; k < out.length; k++) out[k].lx = Math.max(out[k].lx, out[k - 1].lx + out[k - 1].w + 14);
    for (let k = out.length - 1; k >= 0; k--) {
      if (out[k].lx + out[k].w > row) out[k].lx = row - out[k].w;
      if (k < out.length - 1 && out[k].lx + out[k].w + 14 > out[k + 1].lx) out[k].lx = out[k + 1].lx - out[k].w - 14;
    }
    const runs: { a: number; b: number; level: number }[] = [];
    for (const label of out) {
      const center = label.lx + label.w / 2;
      const a = Math.min(label.cx, center), b = Math.max(label.cx, center);
      let level = 0;
      while (runs.some((run) => run.level === level && run.a < b + 4 && a < run.b + 4)) level++;
      runs.push({ a, b, level });
      label.level = level;
    }
    const levels = Math.max(0, ...out.map((label) => label.level)) + 1;
    const leadTop = barY + barH + 22 * k + (levels - 1) * 5;
    const height = out.length ? leadTop + 34 * k : barY + barH + 4;
    return { width, height, barH, barY, padX, geo, out, leadTop, size, k, list, drawn };
  }, [client, width, near, parts, model.total, narrow, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  // The draw-in: the bar wipes in from the left, then the names, then the leader lines. Once.
  const svgRef = useRef<SVGSVGElement>(null);
  useMotionStop(figureRef);
  useEffect(() => {
    const figure = figureRef.current;
    if (!layout || !colors || shown || !entered || !figure) return;
    setShown(true);
    if (prefersReducedMotion()) return;
    const d6 = 520;
    const ease = getComputedStyle(document.documentElement).getPropertyValue("--ease-out").trim() || "ease-out";
    figure.querySelector(".fig-parts-clip")?.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: d6, easing: ease, fill: "backwards" });
    for (const node of figure.querySelectorAll<SVGElement>(".fig-part-name, .fig-part-value")) {
      const x = Number(node.getAttribute("x") ?? 0);
      node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, delay: (x / layout.width) * d6 * 0.55 + 120, fill: "backwards" });
    }
    for (const node of figure.querySelectorAll(".fig-lead")) node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, delay: d6 * 0.75, fill: "backwards" });
    figure.querySelector(".fig-parts-readout")?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, delay: 60, fill: "backwards" });
    figure.querySelectorAll(".fig-parts-row").forEach((row, index) => row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, delay: 120 + Math.min(index, 5) * 30, fill: "backwards" }));
  }, [layout, colors, entered, shown]);

  const indexAt = (x: number, y: number) => {
    if (!layout) return -1;
    if (y <= layout.barY + layout.barH + 6) {
      for (const [index, g] of layout.geo) if (x >= g.x - 1 && x <= g.x + g.w + 1) return index;
      return -1;
    }
    const label = layout.out.find((one) => x >= one.lx - 6 && x <= one.lx + one.w + 6 && y >= layout.leadTop - 10);
    return label ? label.index : -1;
  };
  const drawnIndexes = layout?.drawn.map(({ index }) => index) ?? [];
  const onKey = (event: KeyboardEvent<SVGSVGElement>) => {
    if (!drawnIndexes.length) return;
    const position = at ? Math.max(0, drawnIndexes.indexOf(at.index)) : 0;
    const to = ({ ArrowLeft: position - 1, ArrowRight: position + 1, Home: 0, End: drawnIndexes.length - 1 } as Record<string, number>)[event.key];
    if (to !== undefined) {
      event.preventDefault();
      setAt({ index: drawnIndexes[Math.max(0, Math.min(drawnIndexes.length - 1, to))], keys: true });
    } else if (event.key === "Escape") setAt(null);
  };

  const groupSums = groups.map((group) => {
    const sum = parts.filter((part) => part.group === group.id).reduce((total, part) => total + part.value, 0);
    const percent = model.total > 0 ? Math.round((sum / model.total) * 100) : 0;
    return { group, sum, percent };
  });
  const title = spec.title ?? null;
  const table = (): FigureTable => ({
    columns: [
      { label: "Part", numeric: false },
      { label: "Amount", numeric: true, format: (value) => (typeof value === "number" ? money(value) : String(value)) },
      { label: "Share", numeric: true, format: (value) => String(value) },
      ...(groups.length ? [{ label: "Group", numeric: false }] : []),
    ],
    rows: parts.map((part) => [part.label, part.value, part.shareText, ...(groups.length ? [groups.find((group) => group.id === part.group)?.label ?? ""] : [])]),
  });
  const aria = `Bar split into ${count} parts of ${money(model.total)}, largest first: ${parts.map((part) => `${part.label} ${money(part.value)}, ${part.shareText}`).join("; ")}.`;
  const active = at ? parts[at.index] : null;
  const height = layout ? layout.height : partsDrawingHeight(width);

  return (
    <FigureFrame
      type="Parts"
      state="ready"
      title={title}
      caption={spec.caption ?? null}
      figureRef={figureRef}
      tools={(
        <ToggleGroup aria-label="Show" value={mode} onValueChange={(value) => value && setMode(value as "amount" | "share")}>
          <ToggleGroupItem value="amount">Amount</ToggleGroupItem>
          <ToggleGroupItem value="share">Share</ToggleGroupItem>
        </ToggleGroup>
      )}
      actions={<FigureActions actions={actionsOf("Parts", null, shared)} title={title} table={table} figureRef={figureRef} />}
    >
      <span ref={probeRef} aria-hidden data-fig-skip className="hidden" />
      <div ref={bodyRef} data-fig-copy className={cn(layout && colors && !shown && !prefersReducedMotion() && "parts-pre-body")}>
        <div data-parts-readout aria-live="polite" className="fig-parts-readout">
          <div data-big data-snap className="fig-parts-big"><Num text={active ? active.shareText : money(model.total)} /></div>
          <div className="fig-parts-sub">
            {active ? (
              <span className="fig-parts-line"><strong>{active.label}</strong><Num text={`  ·  ${money(active.value)} of ${money(model.total)}`} /></span>
            ) : groupSums.length ? (
              groupSums.map(({ group, sum, percent }) => (
                <span key={group.id} className="fig-parts-group">
                  <span className="fig-parts-group-name">{group.label}</span>
                  <span className="fig-parts-group-value"><Num text={`${money(sum)} · ${percent}%`} /></span>
                </span>
              ))
            ) : (
              `${count} parts`
            )}
          </div>
        </div>
        <div style={{ height }}>
          {layout && colors ? (
            <svg
              ref={svgRef}
              data-fig-drawing
              data-active={active ? "" : undefined}
              className="fig-svg fig-parts-svg"
              viewBox={`0 0 ${px(layout.width)} ${px(layout.height)}`}
              style={{ height: layout.height }}
              tabIndex={0}
              role="img"
              aria-label={aria}
              onPointerMove={(event) => {
                const box = svgRef.current?.getBoundingClientRect();
                if (!box) return;
                const index = indexAt(event.clientX - box.left, event.clientY - box.top);
                if (index < 0) {
                  if (event.pointerType === "mouse" && !at?.keys) setAt(null);
                  return;
                }
                if (index !== at?.index || at?.keys) setAt({ index, keys: false });
              }}
              onPointerDown={(event) => {
                if (event.pointerType === "mouse") return;
                const box = svgRef.current?.getBoundingClientRect();
                if (!box) return;
                const index = indexAt(event.clientX - box.left, event.clientY - box.top);
                setAt(index < 0 ? null : { index, keys: false });
              }}
              onPointerLeave={(event) => {
                if (event.pointerType === "mouse") setAt(null);
              }}
              onFocus={(event) => {
                if (event.currentTarget.matches(":focus-visible")) setAt((current) => current ?? (drawnIndexes.length ? { index: drawnIndexes[0], keys: true } : null));
              }}
              onBlur={() => setAt(null)}
              onKeyDown={onKey}
            >
              <defs>
                <clipPath id={clipId}>
                  <rect className="fig-parts-clip" x={-4} y={-8} width={layout.width + 8} height={layout.height + 16} style={{ transformOrigin: "0px 0px" }} />
                </clipPath>
              </defs>
              <g clipPath={`url(#${clipId})`}>
                {layout.drawn.map(({ index }) => {
                  const g = layout.geo.get(index)!;
                  const on = at?.index === index;
                  const first = index === layout.drawn[0].index;
                  const last = index === layout.drawn[layout.drawn.length - 1].index;
                  const name = g.inside || g.insideName ? fitText(parts[index].label, g.w - 2 * layout.padX, layout.size, 600) : "";
                  return (
                    <g key={index} data-part data-on-mark data-label={parts[index].label} data-on={on ? "" : undefined} className={cn("fig-part", at?.keys && on && "is-kbd")}>
                      <path data-mark data-block className="fig-part-block" d={segmentPath(g.x, layout.barY, g.w, layout.barH, first ? 8 : 0, last ? 8 : 0)} style={{ fill: colors[index]?.fill }} />
                      {name ? <text data-inside-name className="fig-part-name" x={px(g.x + layout.padX)} y={px(g.inside ? layout.barY + 19 * layout.k : layout.barY + layout.barH / 2 + 4.5 * layout.k)} style={{ fill: colors[index]?.ink }}>{name}</text> : null}
                      {g.inside ? <text data-part-value className="fig-part-value" x={px(g.x + layout.padX)} y={px(layout.barY + 35 * layout.k)} style={{ fill: colors[index]?.ink }}><Num svg text={valueText(index)} /></text> : null}
                      <path className="fig-focus-ring" d={segmentPath(g.x - 3, layout.barY - 3, g.w + 6, layout.barH + 6, 8, 8)} />
                    </g>
                  );
                })}
              </g>
              <g>
                {layout.out.map((label) => {
                  const g = layout.geo.get(label.index)!;
                  const center = Math.round(g.x + g.w / 2) + 0.5, middle = Math.round(label.lx + label.w / 2) + 0.5;
                  const y0 = layout.barY + layout.barH + 4, mid = y0 + 8 + label.level * 5, y1 = layout.leadTop - 6;
                  return (
                    <g key={label.index} data-leader data-label={parts[label.index].label} data-on={at?.index === label.index ? "" : undefined} className="fig-lead">
                      <path data-edge className="fig-lead-line" d={Math.abs(center - middle) < 2 ? `M${center},${px(y0)}V${px(y1)}` : `M${center},${px(y0)}V${px(mid)}H${middle}V${px(y1)}`} />
                      <text className="fig-lead-name" x={px(label.lx)} y={px(layout.leadTop + 7 * layout.k)}>{label.name}</text>
                      <text data-part-value className="fig-lead-value" x={px(label.lx)} y={px(layout.leadTop + 23 * layout.k)}><Num svg text={valueText(label.index)} /></text>
                    </g>
                  );
                })}
              </g>
            </svg>
          ) : null}
        </div>
        <div role="group" aria-label="Parts" data-active={active ? "" : undefined} data-shown={layout?.list ? "" : undefined} className="fig-parts-list">
          {parts.map((part, index) => (
            <button
              key={index}
              type="button"
              data-parts-row
              data-on={at?.index === index ? "" : undefined}
              className="fig-parts-row"
              onClick={() => {
                const next = picked === index ? null : index;
                setPicked(next);
                setAt(next === null ? null : { index, keys: false });
              }}
              onFocus={() => setAt({ index, keys: true })}
              onBlur={() => {
                setAt(null);
                setPicked(null);
              }}
              onPointerEnter={(event) => {
                if (event.pointerType === "mouse") setAt({ index, keys: false });
              }}
              onPointerLeave={(event) => {
                if (event.pointerType === "mouse") {
                  setAt(null);
                  setPicked(null);
                }
              }}
            >
              <span data-snap="swatch" className="fig-parts-key" style={{ background: colors?.[index]?.fill }} />
              <span data-snap className="fig-parts-row-name">{part.label}</span>
              <span data-part-value data-snap className="fig-parts-row-value"><Num text={valueText(index)} /></span>
            </button>
          ))}
        </div>
      </div>
    </FigureFrame>
  );
}
