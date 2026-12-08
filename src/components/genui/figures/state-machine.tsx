"use client";

import { ArrowBendDownRightIcon, CheckIcon } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { layoutMachine, type MachineLayout } from "@/lib/genui/diagram-layout";
import { cn } from "@/lib/utils";
import { actionsOf, FigureActions, FigureFrame } from "../figure-frame";
import { useFigureWidths } from "../use-figure-bleed";
import { prefersReducedMotion, useClient, useFigureEnter, useMotionStop } from "../use-figure-enter";
import { stepOf } from "../use-figure-size";
import { useFigureText } from "../use-figure-text";
import { arrowHead, linePath, tokenMs, traceIn } from "./diagram-draw";
import type { DrawingProps } from "./index";
import { diagramTextWidth } from "./diagram-text";

// StateMachine (proto/figures/js/states.js): states as rounded boxes, the main path on one row and the others under
// it, or down the left when the drawing is too narrow; transitions as labelled orthogonal arrows. A picked state keeps
// itself and what it reaches at full strength, the rest drop to 30%, and the status line says what can follow it.

type State = { id: string; label: string; kind?: "active" | "exit" | "done" | null; final?: boolean | null };
type MachineProps = { title?: string | null; initial: string; states: State[]; transitions: { from: string; to: string; event: string }[]; caption?: string | null };

/** Each kind's second cue beyond its hue: a mark and a word. */
export const KIND_MARKS = { active: { mark: "dot", word: "in progress" }, exit: { mark: "exit", word: "an exit" }, done: { mark: "check", word: "done" } } as const;

const px = (value: number) => Number(value.toFixed(2));

export function StateMachineDrawing({ props, shared }: DrawingProps) {
  const spec = props as unknown as MachineProps;
  const figureRef = useRef<HTMLElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef(new Map<string, SVGGElement>());
  const { boxWidth } = useFigureWidths(figureRef, boxRef);
  const client = useClient();
  const { entered } = useFigureEnter(figureRef);
  const text = useFigureText();
  const states = useMemo(() => spec.states.map((state) => ({ id: state.id, label: state.label, kind: state.kind ?? "active", final: Boolean(state.final) })), [spec.states]);
  const byId = useMemo(() => new Map(states.map((state) => [state.id, state])), [states]);
  const outs = useMemo(() => new Map(states.map((state) => [state.id, spec.transitions.filter((t) => t.from === state.id)])), [states, spec.transitions]);
  const sizes = { name: Math.max(12, 0.8125 * text.root), event: Math.max(12, 0.75 * text.root), padX: 0.75 * text.root, gap: 1.5 * text.root, labelGap: 0.75 * text.root };

  const layout: MachineLayout | null = useMemo(() => {
    if (!client || boxWidth <= 0) return null;
    return layoutMachine({ initial: spec.initial, states, transitions: spec.transitions }, {
      width: boxWidth, narrow: stepOf(boxWidth) === "narrow", padX: sizes.padX, gap: sizes.gap, labelGap: sizes.labelGap, nameSize: sizes.name, eventSize: sizes.event, measure: diagramTextWidth,
    });
  }, [client, boxWidth, spec.initial, states, spec.transitions, text.root, text.version]); // eslint-disable-line react-hooks/exhaustive-deps

  // What is picked changes only on Enter, Space, a click or Escape. The state that has focus is only previewed: its
  // transitions take the status line, and the pick stays where it was.
  const [picked, setPicked] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [focus, setFocus] = useState(spec.initial);
  const pointerDown = useRef(false);
  const reach = useMemo(() => {
    if (!picked) return null;
    const seen = new Set([picked]);
    for (const queue = [picked]; queue.length > 0;) {
      for (const t of outs.get(queue.shift() as string) ?? []) {
        if (!seen.has(t.to)) {
          seen.add(t.to);
          queue.push(t.to);
        }
      }
    }
    return seen;
  }, [picked, outs]);

  // What can follow a state: the status line, in the caption's place while a state is picked.
  const nextOf = (id: string): ReactNode => {
    const state = byId.get(id);
    const next = outs.get(id) ?? [];
    if (!state) return null;
    if (next.length === 0) return <><strong>{state.label}</strong> is final. Nothing follows it.</>;
    return (
      <>
        <strong>{state.label}</strong>{next.length === 1 ? " can only go to " : " can go to "}
        {next.map((t, k) => (
          <span key={k}>{k ? (k === next.length - 1 ? ", or " : ", ") : ""}<strong>{byId.get(t.to)?.label}</strong>{` (${t.event})`}</span>
        ))}.
      </>
    );
  };

  // The draw-in: states by their distance from the start, then each transition draws between them. Once.
  const [shown, setShown] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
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
    const depth = new Map<string, number>();
    for (const queue = [spec.initial], seen = new Set([spec.initial]); queue.length > 0;) {
      const id = queue.shift() as string;
      depth.set(id, depth.get(id) ?? 0);
      for (const t of outs.get(id) ?? []) {
        if (seen.has(t.to)) continue;
        seen.add(t.to);
        depth.set(t.to, (depth.get(id) as number) + 1);
        queue.push(t.to);
      }
    }
    const delayOf = (id: string) => Math.min(depth.get(id) ?? 7, 6) * stagger * 1.5;
    for (const node of svg.querySelectorAll<SVGGElement>("[data-state]")) {
      node.animate([{ opacity: 0, transform: "translateY(3px)" }, { opacity: 1, transform: "none" }], { duration: d4, easing: ease, delay: delayOf(node.dataset.id ?? ""), fill: "backwards" });
    }
    for (const edge of svg.querySelectorAll<SVGGElement>("[data-transition]")) {
      const at = Math.max(delayOf(edge.dataset.from ?? ""), delayOf(edge.dataset.to ?? "")) + d4 * 0.6;
      traceIn(edge.querySelector("[data-edge]"), { duration: d4, easing: ease, delay: at });
      edge.querySelector("[data-head]")?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: tokenMs("--dur-2", 120), delay: at + d4 * 0.8, fill: "backwards" });
      edge.querySelector("[data-event]")?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: tokenMs("--dur-3", 160), delay: at + d4 * 0.5, fill: "backwards" });
    }
  }, [layout, entered, shown, outs, spec.initial]);

  const order = () => {
    if (!layout) return states.map((state) => state.id);
    const box = (id: string) => layout.states[id];
    return [...states.map((state) => state.id)].sort((a, b) => (layout.mode === "row" ? box(a).y - box(b).y || box(a).x - box(b).x : box(a).x - box(b).x || box(a).y - box(b).y));
  };
  const focusOn = (id: string) => {
    setFocus(id);
    nodeRefs.current.get(id)?.focus({ preventScroll: true });
  };
  const onKey = (event: KeyboardEvent<SVGGElement>, id: string) => {
    if (!layout) return;
    const ids = order();
    const i = ids.indexOf(id);
    const from = layout.states[id];
    const nearest = (pass: (box: { x: number; y: number; w: number }) => boolean) => {
      const near = ids.filter((other) => other !== id && pass(layout.states[other]));
      const cx = from.x + from.w / 2;
      near.sort((a, b) => Math.hypot(layout.states[a].x + layout.states[a].w / 2 - cx, layout.states[a].y - from.y) - Math.hypot(layout.states[b].x + layout.states[b].w / 2 - cx, layout.states[b].y - from.y));
      return near[0] ?? null;
    };
    const row = layout.mode === "row";
    let to: string | null = null;
    if (event.key === "ArrowRight") to = row ? ids[i + 1] ?? null : nearest((box) => box.x > from.x);
    else if (event.key === "ArrowLeft") to = row ? ids[i - 1] ?? null : nearest((box) => box.x < from.x);
    else if (event.key === "ArrowDown") to = row ? nearest((box) => box.y > from.y) : ids[i + 1] ?? null;
    else if (event.key === "ArrowUp") to = row ? nearest((box) => box.y < from.y) : ids[i - 1] ?? null;
    else if (event.key === "Home") to = ids[0];
    else if (event.key === "End") to = ids[ids.length - 1];
    else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setPicked((current) => (current === id ? null : id));
      return;
    } else if (event.key === "Escape") {
      setPicked(null);
      setPreview(null);
      return;
    }
    if (!to) return;
    event.preventDefault();
    focusOn(to);
  };

  const title = spec.title ?? null;
  const initialLabel = byId.get(spec.initial)?.label ?? spec.initial;
  const outline = () => (
    <ul className="fig-outline-list">
      {[...(layout?.main ?? [spec.initial]), ...states.map((state) => state.id).filter((id) => !(layout?.main ?? [spec.initial]).includes(id))].map((id) => {
        const state = byId.get(id);
        if (!state) return null;
        const next = outs.get(id) ?? [];
        return (
          <li key={id}>
            <strong>{state.label}</strong>
            <span className="fig-outline-kind">{` · ${KIND_MARKS[state.kind].word}${state.final ? ", final" : ""}`}</span>
            {next.length ? <ul>{next.map((t, k) => <li key={k}>{`${t.event} → ${byId.get(t.to)?.label ?? t.to}`}</li>)}</ul> : null}
          </li>
        );
      })}
    </ul>
  );

  const height = layout ? layout.height : 160;
  // A drawing wider than its box (the layouts keep at least MIN_DIAGRAM_WIDTH) keeps its width and scrolls sideways.
  const scrolls = layout !== null && layout.width > boxWidth + 0.5;
  const pre = Boolean(layout) && !shown && !prefersReducedMotion();
  return (
    <FigureFrame
      type="StateMachine"
      state="ready"
      title={title}
      caption={spec.caption ?? null}
      figureRef={figureRef}
      status={{ current: preview ? nextOf(preview) : picked ? nextOf(picked) : null, every: states.map((state) => nextOf(state.id)) }}
      actions={<FigureActions actions={actionsOf("StateMachine", null, shared)} title={title} outline={outline} figureRef={figureRef} />}
    >
      <div
        ref={boxRef}
        data-fig-wide
        data-fig-copy
        className={cn("fig-wide", scrolls && "fig-hscroll")}
        style={{ height: scrolls ? undefined : height }}
        {...(scrolls ? { tabIndex: 0, role: "region", "aria-label": `State diagram, ${states.length} states. Scrolls sideways.` } : {})}
      >
        {layout ? (
          <svg
            ref={svgRef}
            data-fig-drawing
            data-mode={layout.mode}
            className={cn("fig-svg sm-svg", picked && "has-sel", pre && "pre")}
            viewBox={`0 0 ${px(layout.width)} ${px(layout.height)}`}
            style={{ height: layout.height, ...(scrolls ? { width: layout.width, maxWidth: "none" } : {}) }}
            role="group"
            onPointerDown={() => {
              pointerDown.current = true;
            }}
            aria-label={`State diagram with ${states.length} states, starting at ${initialLabel}.`}
          >
            <g className="sm-edges">
              {spec.transitions.map((t, n) => {
                const route = layout.transitions[n];
                const faded = reach !== null && !(reach.has(t.from) && reach.has(t.to));
                return (
                  <g key={n} data-transition data-from={t.from} data-to={t.to} data-kind={route.kind} data-faded={faded ? "" : undefined} data-lit={picked === t.from ? "" : undefined} className={cn("sm-edge", route.kind, faded && "faded", picked === t.from && "lit")}>
                    <path data-edge className="sm-line" d={linePath(route.points)} />
                    <path data-head className="sm-head" d={arrowHead(route.points)} />
                    {route.label ? <text data-event className="sm-event" x={px(route.label.x)} y={px(route.label.y)} textAnchor={route.label.anchor}>{t.event}</text> : null}
                  </g>
                );
              })}
            </g>
            <g className="sm-nodes">
              {states.map((state) => {
                const box = layout.states[state.id];
                const mark = KIND_MARKS[state.kind].mark;
                const faded = reach !== null && !reach.has(state.id);
                const ring = state.final ? 6 : 4;
                const k = Math.max(1, sizes.name / 13);
                const lineH = Math.round(16 * k);
                return (
                  <g
                    key={state.id}
                    ref={(node) => {
                      if (node) nodeRefs.current.set(state.id, node);
                      else nodeRefs.current.delete(state.id);
                    }}
                    data-state
                    data-id={state.id}
                    data-kind={state.kind}
                    data-main={layout.main.includes(state.id) ? "" : undefined}
                    data-picked={picked === state.id ? "" : undefined}
                    data-faded={faded ? "" : undefined}
                    role="button"
                    tabIndex={focus === state.id ? 0 : -1}
                    aria-label={`${state.label}, ${KIND_MARKS[state.kind].word}${state.final ? ", final" : ""}`}
                    aria-pressed={picked === state.id}
                    className={cn("sm-node", `k-${state.kind}`, state.final && "final", picked === state.id && "sel", faded && "faded")}
                    onFocus={() => {
                      setFocus(state.id);
                      // A click focuses the state before it picks: the click decides, so the pointer shows no preview.
                      setPreview(pointerDown.current ? null : state.id);
                      pointerDown.current = false;
                    }}
                    onBlur={(event) => {
                      if (!svgRef.current?.contains(event.relatedTarget as Node | null)) setPreview(null);
                    }}
                    onClick={() => {
                      pointerDown.current = false;
                      setFocus(state.id);
                      setPicked((current) => (current === state.id ? null : state.id));
                    }}
                    onKeyDown={(event) => onKey(event, state.id)}
                  >
                    {state.final ? <rect data-outer className="sm-outer" x={px(box.x - 2.5)} y={px(box.y - 2.5)} width={px(box.w + 5)} height={px(box.h + 5)} rx={11} /> : null}
                    <rect data-block data-box data-mark className="sm-box" x={px(box.x + 0.5)} y={px(box.y + 0.5)} width={px(box.w - 1)} height={px(box.h - 1)} rx={8} />
                    <rect className="fig-focus-ring" x={px(box.x - ring)} y={px(box.y - ring)} width={px(box.w + 2 * ring)} height={px(box.h + 2 * ring)} rx={state.final ? 13 : 10} />
                    {mark === "dot" ? (
                      <circle data-kind-mark="dot" className="sm-mark" cx={px(box.x + sizes.padX + 4)} cy={px(box.y + box.h / 2)} r={3.5} />
                    ) : (
                      <g data-kind-mark={mark} className="sm-mark">
                        {mark === "check"
                          ? <CheckIcon weight="bold" x={px(box.x + sizes.padX - 1)} y={px(box.y + box.h / 2 - 6)} width={12} height={12} aria-hidden />
                          : <ArrowBendDownRightIcon weight="bold" x={px(box.x + sizes.padX - 1)} y={px(box.y + box.h / 2 - 6)} width={12} height={12} aria-hidden />}
                      </g>
                    )}
                    <text data-state-name className="sm-name" x={px(box.x + sizes.padX + 18 * k)} y={px(box.y + box.h / 2 + 4.5 * k - ((box.lines.length - 1) / 2) * lineH)}>
                      {box.lines.length === 1 ? box.lines[0] : box.lines.map((line, i) => <tspan key={i} x={px(box.x + sizes.padX + 18 * k)} dy={i ? lineH : 0}>{line}</tspan>)}
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>
        ) : null}
      </div>
    </FigureFrame>
  );
}
