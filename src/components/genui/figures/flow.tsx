"use client";

import { ArrowsSplitIcon, CloudIcon, DatabaseIcon, GearSixIcon, GlobeSimpleIcon, HardDrivesIcon, LightningIcon, PlayIcon, QueueIcon, type Icon } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { fitLine, layoutFlow, type FlowLayout, type Point } from "@/lib/genui/diagram-layout";
import { cn } from "@/lib/utils";
import { actionsOf, FigureActions, FigureFrame } from "../figure-frame";
import { prefersReducedMotion, useClient, useFigureEnter, useMotionStop } from "../use-figure-enter";
import { stepOf, useElementWidth } from "../use-figure-size";
import { useFigureText } from "../use-figure-text";
import { arrowHead, roundedPath, tokenMs, traceIn } from "./diagram-draw";
import type { DrawingProps } from "./index";
import { diagramTextWidth } from "./diagram-text";

// Flow (proto/figures/js/flow.js): nodes in labelled lanes, orthogonal edges with small arrowheads. A hovered, focused
// or tapped node lights its edges and neighbours, the rest dim, and its detail takes the status line. The trace moves a
// dot along the path and back, and the status line names each stop. A node with a count draws as a stack.

type FlowNode = { id: string; label: string; kind?: keyof typeof ICONS | null; group?: string | null; count?: number | null; detail?: string | null };
type FlowProps = {
  title?: string | null;
  groups?: { id: string; label: string }[] | null;
  nodes: FlowNode[];
  edges: { from: string; to: string }[];
  path?: { label?: string | null; nodes: string[]; back?: boolean | null } | null;
  caption?: string | null;
};

const ICONS = { client: GlobeSimpleIcon, cdn: CloudIcon, balancer: ArrowsSplitIcon, server: HardDrivesIcon, worker: GearSixIcon, cache: LightningIcon, database: DatabaseIcon, queue: QueueIcon } satisfies Record<string, Icon>;
const px = (value: number) => Number(value.toFixed(2));
/** What a node previews while it is under the pointer or has focus. A pick (a tap, Enter or Space) is kept apart. */
type Preview = { id: string; by: "hover" | "focus" } | null;

export function FlowDrawing({ props, shared }: DrawingProps) {
  const spec = props as unknown as FlowProps;
  const figureRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const dotRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef(new Map<string, SVGGElement>());
  const width = useElementWidth(bodyRef);
  const client = useClient();
  const { entered } = useFigureEnter(figureRef);
  const text = useFigureText();
  const groups = useMemo(() => spec.groups ?? [], [spec.groups]);
  const byId = useMemo(() => new Map(spec.nodes.map((node) => [node.id, node])), [spec.nodes]);
  const laneOf = (node: FlowNode) => (node.group ? groups.findIndex((group) => group.id === node.group) + 1 : 0);
  const neighbours = useMemo(() => {
    const map = new Map<string, Set<string>>(spec.nodes.map((node) => [node.id, new Set<string>()]));
    for (const edge of spec.edges) {
      map.get(edge.from)?.add(edge.to);
      map.get(edge.to)?.add(edge.from);
    }
    return map;
  }, [spec.nodes, spec.edges]);
  const sizes = { name: Math.max(12, 0.78125 * text.root), count: Math.max(12, 0.75 * text.root), padX: 0.75 * text.root, padY: 0.5 * text.root, gap: 1.5 * text.root };
  const narrow = stepOf(width) === "narrow";

  const layout: FlowLayout | null = useMemo(() => {
    if (!client || width <= 0) return null;
    return layoutFlow({
      groups,
      nodes: spec.nodes.map((node) => ({ id: node.id, label: node.label, group: node.group ?? null, count: node.count ?? 1, icon: Boolean(node.kind) })),
      edges: spec.edges,
    }, { width, narrow, padX: sizes.padX, padY: sizes.padY, gap: sizes.gap, nameSize: sizes.name, countSize: sizes.count, measure: diagramTextWidth });
  }, [client, width, narrow, groups, spec.nodes, spec.edges, text.root, text.version]); // eslint-disable-line react-hooks/exhaustive-deps

  const [preview, setPreview] = useState<Preview>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [focus, setFocus] = useState(spec.nodes[0]?.id ?? "");
  const [trace, setTrace] = useState<{ lit: Set<string>; edges: Set<number>; said: ReactNode } | null>(null);
  const pointerDown = useRef(false);
  const on = trace ? null : preview?.id ?? selected;
  const near = on ? neighbours.get(on) ?? new Set<string>() : null;

  const name = (node: FlowNode) => ((node.count ?? 1) > 1 ? `${node.label} (${node.count})` : node.label);
  const detailOf = (node: FlowNode): ReactNode => <><strong>{name(node)}</strong>{`  ${node.detail ?? ""}`}</>;
  const backOf = (node: FlowNode, first: boolean): ReactNode => <><strong>{node.label}</strong>{first ? "  The answer arrives." : "  The answer passes back through."}</>;
  const every = [...spec.nodes.map(detailOf), ...spec.nodes.map((node) => backOf(node, false)), ...spec.nodes.map((node) => backOf(node, true))];

  // The draw-in: lanes, then nodes row by row, then the edges between drawn nodes. Once.
  const [shown, setShown] = useState(false);
  useMotionStop(figureRef);
  useEffect(() => {
    const svg = svgRef.current;
    if (!layout || shown || !entered || !svg) return;
    setShown(true);
    if (prefersReducedMotion()) {
      svg.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 80, easing: "linear" });
      return;
    }
    const stagger = tokenMs("--stagger", 30);
    const d4 = tokenMs("--dur-4", 220);
    const ease = getComputedStyle(document.documentElement).getPropertyValue("--ease-out").trim() || "ease-out";
    svg.querySelectorAll("[data-lane-band]").forEach((band, k) => {
      for (const part of band.querySelectorAll("rect, text")) part.animate([{ opacity: 0 }, { opacity: 1 }], { duration: d4, easing: ease, delay: k * stagger, fill: "backwards" });
    });
    const delays = new Map<string, number>();
    for (const node of svg.querySelectorAll<SVGGElement>("[data-node]")) {
      const box = layout.nodes[node.dataset.id ?? ""];
      const slot = Math.round(box.x / Math.max(1, layout.width / 8));
      const delay = Math.min(box.row * 2 + slot, 6) * stagger + 60;
      delays.set(node.dataset.id ?? "", delay);
      node.animate([{ opacity: 0, transform: "translateY(3px)" }, { opacity: 1, transform: "none" }], { duration: d4, easing: ease, delay, fill: "backwards" });
    }
    for (const edge of svg.querySelectorAll<SVGGElement>("[data-flow-edge]")) {
      const at = Math.max(delays.get(edge.dataset.from ?? "") ?? 0, delays.get(edge.dataset.to ?? "") ?? 0) + d4 * 0.6;
      traceIn(edge.querySelector("[data-edge]"), { duration: d4, easing: ease, delay: at });
      edge.querySelector("[data-head]")?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: tokenMs("--dur-2", 120), delay: at + d4 * 0.8, fill: "backwards" });
    }
  }, [layout, entered, shown]);

  // The trace: a dot travels the path and back; each stop lights as the dot reaches it, and the status line names it.
  const timers = useRef<{ frame: number; timeout: ReturnType<typeof setTimeout> | null; animation: Animation | null }>({ frame: 0, timeout: null, animation: null });
  const cancelTrace = () => {
    cancelAnimationFrame(timers.current.frame);
    if (timers.current.timeout) clearTimeout(timers.current.timeout);
    timers.current.timeout = null;
    timers.current.animation?.cancel();
    timers.current.animation = null;
  };
  useEffect(() => cancelTrace, []); // eslint-disable-line react-hooks/exhaustive-deps
  // A trace is drawn in the layout it started in: a new layout (the figure was resized) ends it.
  useEffect(() => {
    cancelTrace();
    setTrace(null);
  }, [layout]); // eslint-disable-line react-hooks/exhaustive-deps
  const startTrace = () => {
    const path = spec.path;
    if (!path || trace || !layout) return;
    setPreview(null);
    const stops = [...path.nodes, ...(path.back ? path.nodes.slice(0, -1).reverse() : [])];
    const legs = stops.slice(1).map((to, i) => {
      const from = stops[i];
      const forward = spec.edges.findIndex((edge) => edge.from === from && edge.to === to);
      const backward = spec.edges.findIndex((edge) => edge.from === to && edge.to === from);
      const index = forward >= 0 ? forward : backward;
      const route = layout.edges[index].points;
      const a = layout.nodes[from];
      const b = layout.nodes[to];
      const along = forward >= 0 ? route : [...route].reverse();
      const points: Point[] = [[a.x + a.w / 2, a.y + a.h / 2], ...along, [b.x + b.w / 2, b.y + b.h / 2]];
      return { index, to, back: forward < 0, points };
    });
    const length = (points: readonly Point[]) => points.slice(1).reduce((sum, point, i) => sum + Math.hypot(point[0] - points[i][0], point[1] - points[i][1]), 0);
    const lengths = legs.map((leg) => length(leg.points));
    const total = lengths.reduce((a, b) => a + b, 0) || 1;
    const duration = tokenMs("--dur-trace-request", 2400);
    const reached: number[] = [];
    lengths.reduce((sum, len) => {
      reached.push((sum + len) / total);
      return sum + len;
    }, 0);
    const first = byId.get(stops[0]) as FlowNode;
    setTrace({ lit: new Set([stops[0]]), edges: new Set(), said: detailOf(first) });
    const dot = dotRef.current;
    if (dot && !prefersReducedMotion()) {
      dot.style.offsetPath = `path("${legs.map((leg) => leg.points.map(([x, y], i) => `${i ? "L" : "M"}${px(x)},${px(y)}`).join("")).join("")}")`;
      const easing = "cubic-bezier(0.4, 0, 0.2, 1)";
      const frames: Keyframe[] = [{ offsetDistance: "0%", opacity: 0, easing }, { offsetDistance: `${(Math.min(6, lengths[0]) / total) * 100}%`, opacity: 1, offset: 0.02, easing }];
      reached.forEach((at, i) => frames.push({ offsetDistance: `${at * 100}%`, opacity: i === reached.length - 1 ? 0 : 1, offset: at, easing }));
      timers.current.animation = dot.animate(frames, { duration });
    }
    const started = performance.now();
    let seen = 0;
    const tick = () => {
      const progress = Math.min(1, (performance.now() - started) / duration);
      let arrived = false;
      const lit = new Set<string>();
      const edges = new Set<number>();
      let said: ReactNode = null;
      while (seen < legs.length && progress >= reached[seen] - 0.004) {
        const leg = legs[seen];
        const node = byId.get(leg.to) as FlowNode;
        said = leg.back ? backOf(node, leg.to === stops[0]) : detailOf(node);
        lit.add(leg.to);
        edges.add(leg.index);
        const glow = nodeRefs.current.get(leg.to)?.querySelector(".flow-arrive");
        if (glow && !prefersReducedMotion()) glow.animate([{ opacity: 0.9 }, { opacity: 0 }], { duration: tokenMs("--dur-5", 320), easing: "ease-out" });
        seen += 1;
        arrived = true;
      }
      if (arrived) setTrace((current) => current && { lit: new Set([...current.lit, ...lit]), edges: new Set([...current.edges, ...edges]), said: said ?? current.said });
      if (progress < 1) timers.current.frame = requestAnimationFrame(tick);
      else timers.current.timeout = setTimeout(() => setTrace(null), tokenMs("--dur-6", 520) * 2);
    };
    timers.current.frame = requestAnimationFrame(tick);
  };

  const onKey = (event: KeyboardEvent<SVGGElement>, id: string) => {
    if (!layout) return;
    if (event.key === "Escape") {
      setPreview(null);
      setSelected(null);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!trace) setSelected((current) => (current === id ? null : id));
      return;
    }
    const direction = ({ ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] } as Record<string, [number, number]>)[event.key];
    if (!direction) return;
    event.preventDefault();
    const a = layout.nodes[id];
    const ax = a.x + a.w / 2;
    const ay = a.y + a.h / 2;
    let best: string | null = null;
    let bestScore = Infinity;
    for (const [other, b] of Object.entries(layout.nodes)) {
      if (other === id) continue;
      const dx = b.x + b.w / 2 - ax;
      const dy = b.y + b.h / 2 - ay;
      const ahead = dx * direction[0] + dy * direction[1];
      if (ahead <= 4) continue;
      const score = ahead + 2.5 * Math.abs(dx * direction[1] - dy * direction[0]);
      if (score < bestScore) {
        bestScore = score;
        best = other;
      }
    }
    if (best) {
      setFocus(best);
      nodeRefs.current.get(best)?.focus({ preventScroll: true });
    }
  };

  const title = spec.title ?? null;
  const outline = () => (
    <ul className="fig-outline-list">
      {spec.nodes.map((node) => {
        const lane = groups.find((group) => group.id === node.group);
        const next = spec.edges.filter((edge) => edge.from === node.id);
        return (
          <li key={node.id}>
            <strong>{name(node)}</strong>
            {lane ? <span className="fig-outline-kind">{` · ${lane.label} lane`}</span> : null}
            {node.detail ? <div>{node.detail}</div> : null}
            {next.length ? <ul>{next.map((edge, k) => <li key={k}>{`→ ${byId.get(edge.to)?.label ?? edge.to}`}</li>)}</ul> : null}
          </li>
        );
      })}
    </ul>
  );
  const status = trace ? trace.said : on ? detailOf(byId.get(on) as FlowNode) : null;
  const height = layout ? layout.height : 160;
  // A drawing wider than its box (the layouts keep at least MIN_DIAGRAM_WIDTH) keeps its width and scrolls sideways.
  const scrolls = layout !== null && layout.width > width + 0.5;
  const pre = Boolean(layout) && !shown && !prefersReducedMotion();
  const k = Math.max(1, sizes.name / 12.5);
  const lineH = Math.round(16 * k);
  // The trace button's label fits the figure's width beside its icon: 0.75rem sides, a 0.875rem icon, a 0.375rem gap.
  const traceLabel = spec.path?.label ?? "Trace a request";
  const traceSize = 0.84375 * text.root;
  const traceShown = width > 0 ? fitLine(traceLabel, width - 2.75 * text.root - 4, (line) => diagramTextWidth(line, traceSize, 550)) : traceLabel;
  return (
    <FigureFrame
      type="Flow"
      state="ready"
      title={title}
      caption={spec.caption ?? null}
      figureRef={figureRef}
      tools={spec.path ? (
        <Button type="button" variant="outline" data-trace aria-disabled={trace ? true : undefined} aria-label={traceLabel} className="fig-btn max-w-full min-w-0 shrink pointer-coarse:h-10" onClick={startTrace}>
          <PlayIcon weight="bold" aria-hidden className="size-3.5" />
          <span className="truncate">{traceShown}</span>
        </Button>
      ) : null}
      status={{ current: status, every }}
      actions={<FigureActions actions={actionsOf("Flow", null, shared)} title={title} outline={outline} figureRef={figureRef} />}
    >
      <div
        ref={bodyRef}
        data-fig-copy
        className={cn("flow-wrap", scrolls && "fig-hscroll")}
        style={{ height: scrolls ? undefined : height }}
        {...(scrolls ? { tabIndex: 0, role: "region", "aria-label": `Flow diagram, ${spec.nodes.length} parts. Scrolls sideways.` } : {})}
      >
        {layout ? (
          <svg
            ref={svgRef}
            data-fig-drawing
            className={cn("fig-svg flow-svg", on && "has-on", trace && "tracing", pre && "pre")}
            viewBox={`0 0 ${px(layout.width)} ${px(layout.height)}`}
            style={{ height: layout.height, ...(scrolls ? { width: layout.width, maxWidth: "none" } : {}) }}
            role="group"
            aria-label={`Flow diagram: ${spec.nodes.length} parts${groups.length ? ` in ${groups.length} lanes` : ""}.`}
            onPointerDown={() => {
              pointerDown.current = true;
            }}
          >
            <g>
              {layout.lanes.map((lane) => (
                <g key={lane.id} data-lane-band>
                  <rect data-lane className="flow-lane" x={px(lane.x + 0.5)} y={px(lane.y + 0.5)} width={px(lane.w - 1)} height={px(lane.h - 1)} rx={10} />
                  {lane.name ? <text data-lane-name className="flow-lane-name" x={layout.namesAbove ? 12 : 14} y={px(layout.namesAbove ? lane.y + 19 * k : lane.y + lane.h / 2 + 4 * k)}>{lane.name}</text> : null}
                </g>
              ))}
            </g>
            <g>
              {spec.edges.map((edge, n) => {
                const lit = trace ? trace.edges.has(n) : on !== null && (edge.from === on || edge.to === on);
                return (
                  <g key={n} data-flow-edge data-from={edge.from} data-to={edge.to} data-lit={lit ? "" : undefined} className={cn("flow-edge", lit && "lit")}>
                    <path data-edge className="flow-line" d={roundedPath(layout.edges[n].points)} />
                    <path data-head className="flow-head" d={arrowHead(layout.edges[n].points)} />
                  </g>
                );
              })}
            </g>
            <g>
              {spec.nodes.map((node) => {
                const box = layout.nodes[node.id];
                const count = node.count ?? 1;
                const stack = count > 1;
                const lane = laneOf(node);
                const Glyph = node.kind ? ICONS[node.kind] : null;
                const isOn = on === node.id;
                const isNear = near?.has(node.id) ?? false;
                const lit = trace?.lit.has(node.id) ?? false;
                const countW = stack ? diagramTextWidth(`×${count}`, sizes.count, 500) + 6 : 0;
                const offset = stack ? 8 : 4;
                const lanes = groups.find((group) => group.id === node.group);
                return (
                  <g
                    key={node.id}
                    ref={(element) => {
                      if (element) nodeRefs.current.set(node.id, element);
                      else nodeRefs.current.delete(node.id);
                    }}
                    data-node
                    data-id={node.id}
                    data-hue={lane || undefined}
                    data-on={isOn ? "" : undefined}
                    data-near={isNear ? "" : undefined}
                    data-lit={lit ? "" : undefined}
                    role="button"
                    tabIndex={focus === node.id ? 0 : -1}
                    aria-label={`${node.label}${stack ? `, ${count} of them` : ""}${lanes ? `, ${lanes.label} lane` : ""}. ${node.detail ?? ""}`.trim()}
                    aria-pressed={selected === node.id}
                    className={cn("flow-node", !lane && "neutral", isOn && "on", isNear && "near", lit && "lit")}
                    onPointerEnter={(event) => {
                      if (event.pointerType === "mouse" && !trace) setPreview({ id: node.id, by: "hover" });
                    }}
                    onPointerLeave={(event) => {
                      if (event.pointerType === "mouse" && !trace) setPreview((current) => (current?.by === "hover" ? null : current));
                    }}
                    onFocus={() => {
                      setFocus(node.id);
                      // A tap focuses the node before its click: the click decides, so the tap never undoes itself.
                      const byPointer = pointerDown.current;
                      pointerDown.current = false;
                      if (!trace) setPreview((current) => (byPointer ? (current?.by === "focus" ? null : current) : { id: node.id, by: "focus" }));
                    }}
                    onBlur={(event) => {
                      if (!svgRef.current?.contains(event.relatedTarget as Node | null)) setPreview((current) => (current?.by === "focus" ? null : current));
                    }}
                    onClick={(event) => {
                      pointerDown.current = false;
                      if (trace) return;
                      if ((event.nativeEvent as PointerEvent).pointerType === "mouse") setPreview({ id: node.id, by: "hover" });
                      else setSelected((current) => (current === node.id ? null : node.id));
                    }}
                    onKeyDown={(event) => onKey(event, node.id)}
                  >
                    {stack ? <rect data-back className="flow-back" x={px(box.x + 4.5)} y={px(box.y - 3.5)} width={px(box.w - 1)} height={px(box.h - 1)} rx={8} /> : null}
                    <rect data-block data-box data-mark className="flow-box" x={px(box.x + 0.5)} y={px(box.y + 0.5)} width={px(box.w - 1)} height={px(box.h - 1)} rx={8} />
                    <rect className="fig-focus-ring" x={px(box.x - 4)} y={px(box.y - offset)} width={px(box.w + (stack ? 12 : 8))} height={px(box.h + (stack ? 12 : 8))} rx={10} />
                    <rect className="flow-arrive" x={px(box.x - 4)} y={px(box.y - offset)} width={px(box.w + (stack ? 12 : 8))} height={px(box.h + (stack ? 12 : 8))} rx={10} />
                    {layout.stacked ? (() => {
                      const icon = Glyph ? 20 * k : 0;
                      const cx = box.x + box.w / 2;
                      const top = box.y + (box.h - icon - lineH * box.lines.length) / 2;
                      return (
                        <>
                          {Glyph ? <Glyph data-icon weight="bold" className="flow-icon" x={px(cx - 8 * k)} y={px(top)} width={16 * k} height={16 * k} aria-hidden /> : null}
                          <text data-node-name className="flow-name">
                            {box.lines.map((line, i) => <tspan key={i} x={px(cx - (i === box.lines.length - 1 ? countW / 2 : 0))} y={px(top + icon + 12 * k + i * lineH)} textAnchor="middle">{line}</tspan>)}
                          </text>
                          {stack ? <text data-count className="flow-count" x={px(cx - countW / 2 + diagramTextWidth(box.lines[box.lines.length - 1], sizes.name, 550) / 2 + 6)} y={px(top + icon + 12 * k + (box.lines.length - 1) * lineH)}>{`×${count}`}</text> : null}
                        </>
                      );
                    })() : (() => {
                      const textW = Math.max(...box.lines.map((line) => diagramTextWidth(line, sizes.name, 550)));
                      const content = (Glyph ? 22 * k : 0) + textW + countW;
                      const left = box.x + (box.w - content) / 2;
                      const middle = box.y + box.h / 2;
                      return (
                        <>
                          {Glyph ? <Glyph data-icon weight="bold" className="flow-icon" x={px(left)} y={px(middle - 8 * k)} width={16 * k} height={16 * k} aria-hidden /> : null}
                          <text data-node-name className="flow-name">
                            {box.lines.map((line, i) => <tspan key={i} x={px(left + (Glyph ? 22 * k : 0))} y={px(middle + 4.5 * k + (i - (box.lines.length - 1) / 2) * lineH)}>{line}</tspan>)}
                          </text>
                          {stack ? <text data-count className="flow-count" x={px(left + (Glyph ? 22 * k : 0) + textW + 6)} y={px(middle + 4.5 * k + ((box.lines.length - 1) / 2) * lineH)}>{`×${count}`}</text> : null}
                        </>
                      );
                    })()}
                  </g>
                );
              })}
            </g>
          </svg>
        ) : null}
        <div ref={dotRef} data-trace-dot aria-hidden className="flow-dot" />
      </div>
    </FigureFrame>
  );
}
