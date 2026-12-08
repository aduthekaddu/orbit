"use client";

import { CaretLeftIcon, CaretRightIcon, CheckIcon, PauseIcon, PlayIcon } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import type { FigureAnswer } from "@/lib/genui/answer";
import { cellText } from "@/lib/genui/figures/steps-cells";
import { moveSteps, type StepsMove, type StepsRun } from "@/lib/genui/steps-run";
import { cn } from "@/lib/utils";
import { actionsOf, FigureActions, FigureFrame } from "../figure-frame";
import { prefersReducedMotion, useClient, useFigureEnter, useMotionStop } from "../use-figure-enter";
import { stepOf, useElementWidth } from "../use-figure-size";
import { useFigureText } from "../use-figure-text";
import { tokenMs } from "./diagram-draw";
import { diagramTextWidth } from "./diagram-text";
import type { DrawingProps } from "./index";

// Steps (proto/figures/js/steps.js): a lesson over a row of cells, one step at a time. Named pointers glide between
// cells, cells outside the window fade, one sentence a step sits in an area as tall as the longest, and a thin
// segmented bar shows progress. Back, Next, Autoplay, arrow keys, Home and End. Local: a reload starts it over.

type Step = { text: string; pointers?: { name: string; at: number }[] | null; window?: [number, number] | null; compare?: boolean | null; found?: number | null };
type StepsProps = { title?: string | null; cells: (number | string)[]; steps: Step[]; caption?: string | null };

declare global {
  interface Window {
    /** A verify-orbit scenario defines this before the page loads to read the answers a lesson raises. */
    __orbitFigureAnswers?: FigureAnswer[];
  }
}

/** Where a lesson's answer goes in this slice: to `onAnswer` when a host passes one, and to a scenario that listens. */
function raise(answer: FigureAnswer, onAnswer?: (answer: FigureAnswer) => void) {
  onAnswer?.(answer);
  if (typeof window !== "undefined" && Array.isArray(window.__orbitFigureAnswers)) window.__orbitFigureAnswers.push(answer);
}

type PlacedLabel = { text: string; row: number; shift: number };

/** Where one step's pointer labels go: by name, the first pointer on a cell and side with the label they share. */
function placeLabels(step: Step, names: string[], x: (i: number) => number, cw: number, trackWidth: number, width: (label: string) => number) {
  const pointers = step.pointers ?? [];
  const groups = new Map<string, { at: number; side: string; names: string[] }>();
  for (const name of names) {
    const pointer = pointers.find((one) => one.name === name);
    if (!pointer) continue;
    const side = name === "mid" ? "above" : "below";
    const group = groups.get(`${side} ${pointer.at}`) ?? { at: pointer.at, side, names: [] };
    group.names.push(name);
    groups.set(`${side} ${pointer.at}`, group);
  }
  const placed = new Map<string, PlacedLabel>();
  const ends: Record<string, number[]> = {};
  const spans = [...groups.values()].map((group) => {
    const text = group.names.join(", ");
    const center = x(group.at) + cw / 2;
    const half = width(text) / 2;
    const shift = Math.max(0, half - center) - Math.max(0, center + half - trackWidth);
    return { ...group, text, shift, left: center + shift - half, right: center + shift + half };
  }).sort((p, q) => p.left - q.left);
  for (const span of spans) {
    const rows = (ends[span.side] ??= []);
    let row = rows.findIndex((end) => end + 6 <= span.left);
    if (row < 0) row = rows.push(span.right) - 1;
    else rows[row] = span.right;
    placed.set(span.names[0], { text: span.text, row, shift: span.shift });
  }
  return placed;
}

export function StepsDrawing({ props, shared, onAnswer }: DrawingProps) {
  const spec = props as unknown as StepsProps;
  const figureRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const sayRef = useRef<HTMLParagraphElement>(null);
  const width = useElementWidth(stageRef);
  const text = useFigureText();
  const client = useClient();
  const { entered } = useFigureEnter(figureRef);
  const n = spec.cells.length;
  const total = spec.steps.length;
  const [run, setRun] = useState<StepsRun>({ at: 0, playing: false });
  const runRef = useRef(run);
  runRef.current = run;
  const step = spec.steps[run.at];
  const names = [...new Set(spec.steps.flatMap((one) => (one.pointers ?? []).map((pointer) => pointer.name)))];
  const compares = spec.steps.map((_, k) => spec.steps.slice(0, k + 1).filter((one) => one.compare).length);

  const apply = (move: StepsMove) => {
    const next = moveSteps(runRef.current, move, total);
    if (next.run.at !== runRef.current.at) dirRef.current = Math.sign(next.run.at - runRef.current.at);
    runRef.current = next.run;
    setRun(next.run);
    if (next.answer) raise(next.answer, onAnswer);
  };
  const dirRef = useRef(0);

  // Autoplay: one step each --dur-autoplay-step, and it stops at the last step. The timer belongs to the step on
  // screen, so a resize or any other render leaves it running.
  useEffect(() => {
    if (!run.playing) return;
    const timer = setTimeout(() => apply({ kind: "tick" }), tokenMs("--dur-autoplay-step", 1500));
    return () => clearTimeout(timer);
  }, [run.at, run.playing]); // eslint-disable-line react-hooks/exhaustive-deps

  // The sentence slides in 4 px from the way the lesson moved.
  useEffect(() => {
    const dir = dirRef.current;
    dirRef.current = 0;
    if (!dir || prefersReducedMotion()) return;
    sayRef.current?.animate([{ opacity: 0, transform: `translateX(${4 * dir}px)` }, { opacity: 1, transform: "none" }], { duration: tokenMs("--dur-3", 160), easing: "ease-out" });
  }, [run.at]);

  // The draw-in: the cells settle in, then the pointers and the sentence appear. Once.
  const [shown, setShown] = useState(false);
  // Reduced motion turned on stops Autoplay.
  useMotionStop(figureRef, () => {
    if (runRef.current.playing) apply({ kind: "play" });
  });
  useEffect(() => {
    const body = bodyRef.current;
    if (!client || width <= 0 || shown || !entered || !body) return;
    setShown(true);
    if (prefersReducedMotion()) {
      body.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 80, easing: "linear" });
      return;
    }
    const stagger = tokenMs("--stagger", 30);
    const d4 = tokenMs("--dur-4", 220);
    const ease = getComputedStyle(document.documentElement).getPropertyValue("--ease-out").trim() || "ease-out";
    body.querySelectorAll("[data-cell]").forEach((cell, i) => cell.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: d4, easing: ease, delay: Math.min(i, 6) * stagger, fill: "backwards" }));
    const after = 6 * stagger + d4 * 0.5;
    for (const node of body.querySelectorAll("[data-window], [data-pointer]:not([data-gone]), [data-steps-say]")) node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: d4, easing: ease, delay: after, fill: "backwards" });
  }, [client, width, entered, shown]);

  // The lesson's keys work from its controls and the progress bar. The cell row, once it scrolls, keeps its own arrow,
  // Home and End keys: they are how a reader reaches the cells off screen.
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (scrolls && event.target === stageRef.current) return;
    const to = ({ ArrowRight: run.at + 1, ArrowLeft: run.at - 1, Home: 0, End: total - 1 } as Record<string, number>)[event.key];
    if (to === undefined) return;
    event.preventDefault();
    apply({ kind: "go", to });
  };

  // The row fills the width. A value too wide for its cell takes a smaller size, down to 12 px; past that the cells keep
  // the width their values need and the row scrolls sideways, following the step.
  const narrow = stepOf(width) === "narrow";
  const gap = narrow ? 4 : 6;
  const base = narrow ? 15 : 18;
  const tick = Math.max(12, 0.75 * text.root);
  const widest = Math.max(...spec.cells.map((cell) => diagramTextWidth(cellText(cell), base, 600, true)));
  const even = width > 0 ? (width - gap * (n - 1)) / n : 0;
  const valueSize = widest + 8 <= even ? base : Math.max(12, (base * (even - 8)) / widest);
  const cw = width > 0 ? Math.max(even, (widest * valueSize) / base + 8, diagramTextWidth(String(n - 1), tick, 450, true) + 4) : 0;
  const trackWidth = n * cw + gap * (n - 1);
  const scrolls = width > 0 && trackWidth > width + 0.5;
  const x = (i: number) => i * (cw + gap);
  const [lo, hi] = step.window ?? [0, n - 1];
  const pointerAt = new Map((step.pointers ?? []).map((pointer) => [pointer.name, pointer.at]));
  const mid = pointerAt.get("mid");
  // Each step's pointer labels: pointers on one cell share a label (the prototype's "low, high"), and a label that would
  // touch the one before it takes the next row down. The track holds the lesson's most rows, so its height never moves.
  const labels = spec.steps.map((one) => placeLabels(one, names, x, cw, trackWidth, (label) => diagramTextWidth(label, tick, 600)));
  const rows = Math.max(0, ...labels.flatMap((placed) => [...placed.values()].map((label) => label.row)));
  const placed = labels[run.at];
  // A row wider than the figure keeps the step's pointers in view: all of them when they fit, else the probe. It glides
  // when the lesson steps and jumps when the figure is resized.
  const followed = useRef<number | null>(null);
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const stepped = followed.current !== null && followed.current !== run.at;
    followed.current = run.at;
    if (!stage || !scrolls) return;
    const ats = [...(step.pointers ?? []).map((pointer) => pointer.at), ...(step.found == null ? [] : [step.found])];
    const first = ats.length ? Math.min(...ats) : lo;
    const end = ats.length ? Math.max(...ats) : hi;
    const view = stage.clientWidth - 8;
    const focus = x(end) + cw - x(first) <= view || mid === undefined ? (x(first) + x(end) + cw) / 2 : x(mid) + cw / 2;
    stage.scrollTo({ left: focus + 4 - stage.clientWidth / 2, behavior: stepped && !prefersReducedMotion() ? "smooth" : "auto" });
  }, [run.at, scrolls, cw, width]); // eslint-disable-line react-hooks/exhaustive-deps

  const title = spec.title ?? null;
  const allSteps = () => <ol className="fig-outline-list">{spec.steps.map((one, k) => <li key={k}>{one.text}</li>)}</ol>;
  const pre = client && width > 0 && !shown && !prefersReducedMotion();
  const comparisons = compares[run.at];

  return (
    <FigureFrame type="Steps" state="ready" title={title} caption={spec.caption ?? null} figureRef={figureRef} actions={<FigureActions actions={actionsOf("Steps", null, shared)} title={title} outline={allSteps} figureRef={figureRef} />}>
      <div ref={bodyRef} className={cn("st-body", pre && "st-pre")} onKeyDown={onKey}>
        <div ref={stageRef} data-steps-stage data-scrolls={scrolls ? "" : undefined} className="st-stage" tabIndex={0} role="group" aria-label={`${title ?? "Lesson"}: ${n} cells.`}>
          <div className="st-track" style={{ "--cw": `${cw}px`, "--gap": `${gap}px`, "--rows": rows, width: scrolls ? trackWidth : undefined } as CSSProperties}>
            {cw > 0 ? <div data-window className="st-rule" style={{ translate: `${x(lo) - 3}px 0`, width: `${x(hi) + cw - x(lo) + 6}px` }} /> : null}
            <div className="st-cells">
              {spec.cells.map((cell, i) => {
                const out = i < lo || i > hi;
                const probe = i === mid && step.found == null;
                const found = i === step.found;
                return (
                  <div key={i} data-cell data-mark data-out={out ? "" : undefined} data-probe={probe ? "" : undefined} data-found={found ? "" : undefined} className={cn("st-cell", out && "out", probe && "probe", found && "found")}>
                    <span data-cell-value className="st-v" style={cw > 0 ? { fontSize: valueSize } : undefined}>{cellText(cell)}</span>
                    <span data-check className="st-check" aria-hidden><CheckIcon weight="bold" className="size-3" /></span>
                  </div>
                );
              })}
            </div>
            {spec.cells.map((_, i) => <span key={i} data-cell-index className="st-i" style={{ "--i": i } as CSSProperties}>{i}</span>)}
            {cw > 0 ? names.map((name) => {
              const at = pointerAt.get(name);
              const label = placed.get(name);
              const hiddenMerged = at !== undefined && !label;
              // The caret stays on its cell; a label by either end moves in, so it stays inside the row.
              return (
                <div key={name} data-pointer={name} data-gone={at === undefined || hiddenMerged ? "" : undefined} aria-hidden={at === undefined || hiddenMerged ? true : undefined} className={cn("st-ptr", name === "mid" ? "above" : "below", at === undefined && "gone", hiddenMerged && "hidden-merged")} style={{ translate: `${x(at ?? 0) + cw / 2}px 0` }}>
                  <span className="st-caret" />
                  {label?.row ? <span className="st-stem" style={{ height: label.row * 16 - 2 }} /> : null}
                  <span data-pointer-name className="st-lbl" style={label?.shift ? { translate: `${label.shift}px 0` } : undefined}>{label?.text ?? name}</span>
                </div>
              );
            }) : null}
          </div>
        </div>
        <div className="st-sayw">
          <p ref={sayRef} data-steps-say className="st-say">{step.text}</p>
          {/* One live region: the step number goes with the sentence, so two steps with one sentence are both announced. */}
          <p data-steps-live aria-live="polite" aria-atomic="true" className="sr-only">{`Step ${run.at + 1} of ${total}. ${step.text}`}</p>
          <div aria-hidden data-fig-skip className="st-sizer">{spec.steps.map((one, k) => <p key={k} className="st-say">{one.text}</p>)}</div>
        </div>
        <div data-steps-progress role="group" aria-label="Steps" className="st-prog">
          {spec.steps.map((_, k) => (
            <button key={k} type="button" aria-label={`Step ${k + 1}`} aria-current={k === run.at ? "step" : undefined} className={cn(k < run.at && "done", k === run.at && "now")} onClick={() => apply({ kind: "go", to: k })} />
          ))}
        </div>
        <div data-steps-controls className="fig-controls st-controls">
          <Button type="button" variant="outline" className="fig-btn pointer-coarse:h-10" aria-disabled={run.at === 0 ? true : undefined} onClick={() => run.at > 0 && apply({ kind: "go", to: run.at - 1 })}>
            <CaretLeftIcon weight="bold" aria-hidden className="size-3.5" />Back
          </Button>
          <Button type="button" variant="outline" className="fig-btn pointer-coarse:h-10" aria-disabled={run.at === total - 1 ? true : undefined} onClick={() => run.at < total - 1 && apply({ kind: "go", to: run.at + 1 })}>
            Next<CaretRightIcon weight="bold" aria-hidden className="size-3.5" />
          </Button>
          <Button type="button" variant="outline" className="fig-btn st-play pointer-coarse:h-10" aria-pressed={run.playing} onClick={() => apply({ kind: "play" })}>
            {run.playing ? <><PauseIcon weight="bold" aria-hidden className="size-3.5" />Pause</> : <><PlayIcon weight="bold" aria-hidden className="size-3.5" />Autoplay</>}
          </Button>
          <span data-steps-count className="st-count">
            <span>{`Step ${run.at + 1} of ${total}`}</span>
            <span aria-hidden>·</span>
            <strong>{`${comparisons} comparison${comparisons === 1 ? "" : "s"}`}</strong>
          </span>
        </div>
      </div>
    </FigureFrame>
  );
}
