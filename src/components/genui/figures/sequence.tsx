"use client";

import { ArrowCounterClockwiseIcon, CaretLeftIcon, CaretRightIcon } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { fitLine } from "@/lib/genui/diagram-layout";
import { cn } from "@/lib/utils";
import { actionsOf, FigureActions, FigureFrame } from "../figure-frame";
import { prefersReducedMotion, useClient, useFigureEnter, useMotionStop } from "../use-figure-enter";
import { stepOf, useElementWidth } from "../use-figure-size";
import { useFigureText } from "../use-figure-text";
import { tokenMs, traceIn } from "./diagram-draw";
import type { DrawingProps } from "./index";
import { diagramTextWidth } from "./diagram-text";

// Sequence (proto/figures/js/sequence.js): two or three lifelines, each message an arrow in its sender's hue with a
// step number and its values, and each side's state as a chip on its lifeline. At rest the whole exchange shows; Back,
// Next, Replay and the arrow keys step through it, each arrow drawing in as it is reached.

type SequenceProps = {
  title?: string | null;
  actors: { id: string; label: string; state?: string | null }[];
  intro?: string | null;
  messages: { from: string; to: string; label: string; values?: string | null; states?: { actor: string; state: string }[] | null; say?: string | null }[];
  caption?: string | null;
};

const px = (value: number) => Number(value.toFixed(2));
/** The least room between two lifelines: a head or a chip keeps a box at least 64 px wide, so no actor's box collapses. */
const MIN_LIFELINE_GAP = 72;

export function SequenceDrawing({ props, shared }: DrawingProps) {
  const spec = props as unknown as SequenceProps;
  const figureRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const width = useElementWidth(bodyRef);
  const client = useClient();
  const { entered } = useFigureEnter(figureRef);
  const text = useFigureText();
  const actors = spec.actors;
  const messages = spec.messages;
  const last = messages.length;
  const [k, setK] = useState(last);
  const forward = useRef(false);
  const index = useMemo(() => new Map(actors.map((actor, i) => [actor.id, i])), [actors]);
  // Each actor's state after each step; step 0 is before any message.
  const states = useMemo(() => {
    const out: Record<string, string>[] = [Object.fromEntries(actors.map((actor) => [actor.id, actor.state ?? ""]))];
    messages.forEach((message, i) => out.push({ ...out[i], ...Object.fromEntries((message.states ?? []).map((entry) => [entry.actor, entry.state])) }));
    return out;
  }, [actors, messages]);

  // The vertical rhythm grows with the text size, so a larger label never meets the state under the message before.
  const tick = Math.max(12, 0.75 * text.root);
  const labelSize = Math.max(13, 0.8125 * text.root);
  const scale = tick / 12;
  const geometry = useMemo(() => {
    if (!client || width <= 0) return null;
    const phone = stepOf(width) === "narrow";
    const side = phone ? 56 : 120;
    // Narrower than its lifelines need, the drawing keeps this width and its box scrolls sideways.
    const drawn = Math.max(width, 2 * side + (actors.length - 1) * MIN_LIFELINE_GAP);
    const xs = actors.map((_, i) => side + (i * (drawn - 2 * side)) / (actors.length - 1));
    const headH = 32;
    const top = 2;
    // What sits on a lifeline (its head, a state) keeps to half way to the next one and inside the drawing.
    const room = (i: number) => 2 * Math.min(i === 0 ? xs[0] : (xs[i] - xs[i - 1]) / 2, i === xs.length - 1 ? drawn - xs[i] : (xs[i + 1] - xs[i]) / 2) - 8;
    const heads = actors.map((actor, i) => {
      const w = Math.min(room(i), Math.max(96, diagramTextWidth(actor.label, labelSize, 600) + 28));
      return { w, name: fitLine(actor.label, w - 16, (line) => diagramTextWidth(line, tick, 600)) };
    });
    const chipWidth = (line: string) => diagramTextWidth(line, tick, 600) + 0.02 * tick * [...line].length;
    const chips = states.map((row, j) => actors.map((actor, i) => {
      const value = row[actor.id];
      if (!value || (j > 0 && states[j - 1][actor.id] === value)) return null;
      const shown = fitLine(value, room(i) - 16, chipWidth);
      return { value: shown, w: chipWidth(shown) + 16 };
    }));
    // A long label or its values keep inside the drawing: each ends in an ellipsis and moves in from a side, the label
    // with its step number before it.
    const rows = messages.map((message) => {
      const from = index.get(message.from) ?? 0;
      const to = index.get(message.to) ?? 1;
      const dir = Math.sign(xs[to] - xs[from]);
      const x1 = xs[from] + dir * 6;
      const x2 = xs[to] - dir * 6;
      const label = fitLine(message.label, drawn - 38, (line) => diagramTextWidth(line, labelSize, 650));
      const bw = diagramTextWidth(label, labelSize, 650);
      const values = message.values ? fitLine(message.values, drawn - 8, (line) => diagramTextWidth(line, tick, 450)) : null;
      const vw = values ? diagramTextWidth(values, tick, 450) : 0;
      const center = (x1 + x2) / 2;
      const lx = Math.min(drawn - bw / 2 - 2, Math.max(bw / 2 + 27, center));
      const vx = Math.min(drawn - vw / 2 - 2, Math.max(vw / 2 + 2, center));
      return { from, dir, x1, x2, label, bw, lx, values, vx };
    });
    // The prototype's rhythm, and more room above a label that a state chip over it would touch.
    const under = (j: number) => {
      const row = rows[j];
      const left = row.lx - row.bw / 2 - 25;
      const right = row.lx + row.bw / 2;
      return chips[j].some((chip, i) => chip !== null && Math.min(right, xs[i] + chip.w / 2) - Math.max(left, xs[i] - chip.w / 2) > 0);
    };
    const gapY = (phone ? 86 : 78) * scale;
    const ys: number[] = [];
    for (let j = 0; j < messages.length; j++) {
      if (j === 0) ys.push(top + headH + 48 * scale + (under(0) ? Math.max(0, labelSize + 3 - 7 * scale) : 0));
      else ys.push(ys[j - 1] + gapY + (under(j) ? Math.max(0, 2 * (3 + 29 * scale + labelSize) - gapY) : 0));
    }
    const chipY = (j: number) => (j === 0 ? top + headH + 18 * scale : j < messages.length ? (ys[j - 1] + ys[j]) / 2 + 6 * scale : ys[j - 1] + 38 * scale);
    return { drawn, phone, xs, headH, top, heads, chips, rows, ys, chipY, height: ys[messages.length - 1] + 58 * scale };
  }, [client, width, actors, messages, states, index, tick, labelSize, scale]);

  const go = (to: number) => {
    const next = Math.max(0, Math.min(last, to));
    if (next === k) return;
    forward.current = next === k + 1;
    setK(next);
  };

  // A step forward draws its arrow in over --dur-5, then its head, its label and the states it changed.
  useEffect(() => {
    if (!forward.current) return;
    forward.current = false;
    const svg = svgRef.current;
    if (!svg || k === 0 || prefersReducedMotion()) return;
    const message = svg.querySelector(`[data-message="${k - 1}"]`);
    const move = getComputedStyle(document.documentElement).getPropertyValue("--ease-move").trim() || "ease-in-out";
    const d5 = tokenMs("--dur-5", 320);
    traceIn(message?.querySelector("[data-edge]") ?? null, { duration: d5, easing: move });
    message?.querySelector("[data-head]")?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: tokenMs("--dur-2", 120), delay: d5 * 0.85, fill: "backwards" });
    for (const node of message?.querySelectorAll("[data-message-label], [data-message-values], [data-badge], [data-number]") ?? []) node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: tokenMs("--dur-3", 160), delay: 60, fill: "backwards" });
    for (const chip of svg.querySelectorAll(`[data-chip][data-step="${k}"][data-changed]`)) chip.animate([{ opacity: 0, transform: "scale(0.9)" }, { opacity: 1, transform: "none" }], { duration: tokenMs("--dur-3", 160), delay: d5 * 0.8, fill: "backwards" });
  }, [k]);

  // Replay: back to the start, then each message in turn, one arrow at a time.
  const replay = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopReplay = () => {
    if (replay.current) clearTimeout(replay.current);
    replay.current = null;
  };
  useEffect(() => stopReplay, []);
  const startReplay = () => {
    stopReplay();
    forward.current = false;
    setK(0);
    let at = 0;
    const stepIn = () => {
      if (at >= last) {
        replay.current = null;
        return;
      }
      at += 1;
      forward.current = true;
      setK(at);
      replay.current = setTimeout(stepIn, tokenMs("--dur-5", 320) + 700);
    };
    replay.current = setTimeout(stepIn, 300);
  };

  // The draw-in: the heads drop in, the lifelines grow, the chips fade in, then each message draws in turn. Once.
  const [shown, setShown] = useState(false);
  useMotionStop(figureRef);
  useEffect(() => {
    const svg = svgRef.current;
    if (!geometry || shown || !entered || !svg) return;
    setShown(true);
    if (prefersReducedMotion()) return;
    const stagger = tokenMs("--stagger", 30);
    const d5 = tokenMs("--dur-5", 320);
    const ease = getComputedStyle(document.documentElement).getPropertyValue("--ease-out").trim() || "ease-out";
    const move = getComputedStyle(document.documentElement).getPropertyValue("--ease-move").trim() || "ease-in-out";
    svg.querySelectorAll("[data-actor]").forEach((head, i) => head.animate([{ opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "none" }], { duration: tokenMs("--dur-4", 220), easing: ease, delay: i * stagger, fill: "backwards" }));
    svg.querySelectorAll<SVGLineElement>("[data-lifeline]").forEach((line, i) => {
      line.style.transformOrigin = `0px ${geometry.top + geometry.headH}px`;
      line.animate([{ transform: "scaleY(0)" }, { transform: "none" }], { duration: tokenMs("--dur-6", 520), easing: ease, delay: 120 + i * stagger, fill: "backwards" });
    });
    svg.querySelector("[data-chips]")?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: tokenMs("--dur-4", 220), delay: 260, fill: "backwards" });
    svg.querySelectorAll("[data-message]").forEach((message, i) => {
      const at = 320 + i * d5 * 0.75;
      traceIn(message.querySelector("[data-edge]"), { duration: d5, easing: move, delay: at });
      message.querySelector("[data-head]")?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: tokenMs("--dur-2", 120), delay: at + d5 * 0.85, fill: "backwards" });
      for (const node of message.querySelectorAll("[data-message-label], [data-message-values], [data-badge], [data-number]")) node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: tokenMs("--dur-3", 160), delay: at, fill: "backwards" });
    });
  }, [geometry, entered, shown]);

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const to = ({ ArrowRight: k + 1, ArrowLeft: k - 1, Home: 0, End: last } as Record<string, number>)[event.key];
    if (to === undefined) return;
    event.preventDefault();
    stopReplay();
    go(to);
  };

  const name = (id: string) => actors[index.get(id) ?? 0]?.label ?? id;
  const title = spec.title ?? null;
  const outline = () => {
    const first = actors.filter((actor) => actor.state);
    return (
      <>
        {first.length ? <p>{`At the start: ${first.map((actor) => `${actor.label} is ${actor.state}`).join("; ")}.`}</p> : null}
        <ol className="fig-outline-list">
          {messages.map((message, i) => (
            <li key={i}>
              <strong>{`${name(message.from)} → ${name(message.to)}: ${message.label}`}</strong>
              {message.values ? ` (${message.values})` : ""}
              {message.say ? <div>{message.say}</div> : null}
              {(message.states ?? []).map((entry, m) => <div key={m}>{`${name(entry.actor)} becomes ${entry.state}`}</div>)}
            </li>
          ))}
        </ol>
      </>
    );
  };
  const say = k === 0 ? spec.intro ?? "" : messages[k - 1].say ?? "";
  const pre = Boolean(geometry) && !shown && !prefersReducedMotion();
  const scrolls = geometry !== null && geometry.drawn > width + 0.5;
  return (
    <FigureFrame type="Sequence" state="ready" title={title} caption={spec.caption ?? null} figureRef={figureRef} actions={<FigureActions actions={actionsOf("Sequence", null, shared)} title={title} outline={outline} figureRef={figureRef} />}>
      <div ref={bodyRef} onKeyDown={onKey}>
        <div
          data-fig-copy
          className={cn(scrolls && "fig-hscroll")}
          style={{ height: scrolls ? undefined : geometry ? geometry.height : 160 }}
          {...(scrolls ? { tabIndex: 0, role: "region", "aria-label": `Sequence of ${actors.length} actors. Scrolls sideways.` } : {})}
        >
          {geometry ? (
            <svg
              ref={svgRef}
              data-fig-drawing
              className={cn("fig-svg sq-svg", pre && "pre")}
              viewBox={`0 0 ${px(geometry.drawn)} ${px(geometry.height)}`}
              style={{ height: geometry.height, ...(scrolls ? { width: geometry.drawn, maxWidth: "none" } : {}) }}
              role="img"
              aria-label={`Sequence: ${messages.map((message, i) => `${i + 1}. ${name(message.from)} sends ${message.label}${message.values ? ` (${message.values})` : ""} to ${name(message.to)}`).join("; ")}.`}
            >
              <g>
                {actors.map((actor, i) => <line key={actor.id} data-lifeline className="sq-life" x1={px(geometry.xs[i] + 0.5)} x2={px(geometry.xs[i] + 0.5)} y1={geometry.top + geometry.headH} y2={px(geometry.height - 4)} />)}
              </g>
              <g>
                {geometry.rows.map((row, i) => {
                  const { x1, x2, dir, lx, bw } = row;
                  const y1 = geometry.ys[i] - 10;
                  const y2 = geometry.ys[i] + 10;
                  const angle = Math.atan2(y2 - y1, x2 - x1);
                  const bx = x2 - Math.cos(angle) * 9;
                  const by = y2 - Math.sin(angle) * 9;
                  const nx = -Math.sin(angle) * 4.5;
                  const ny = Math.cos(angle) * 4.5;
                  const my = (y1 + y2) / 2;
                  const now = i === k - 1 || k === last;
                  return (
                    <g key={i} data-message={i} data-sender={row.from} data-shown={i < k ? "" : undefined} data-now={i < k && now ? "" : undefined} className={cn("sq-msg", i < k && "shown", now && "now")}>
                      <line data-edge data-mark className="sq-arrow" x1={px(x1)} y1={px(y1)} x2={px(x2 - dir * 6)} y2={px(y2 - 0.6)} />
                      <path data-head className="sq-ahead" d={`M${px(x2)},${px(y2)}L${px(bx + nx)},${px(by + ny)}L${px(bx - nx)},${px(by - ny)}Z`} />
                      <circle data-badge className="sq-badge" cx={px(lx - bw / 2 - 16)} cy={px(my - 12 * scale - 4.5)} r={9} />
                      <text data-number className="sq-num" x={px(lx - bw / 2 - 16)} y={px(my - 12 * scale - 0.5)} textAnchor="middle">{i + 1}</text>
                      <text data-message-label className="sq-label" x={px(lx)} y={px(my - 12 * scale)} textAnchor="middle">{row.label}</text>
                      {row.values ? <text data-message-values className="sq-vals" x={px(row.vx)} y={px(my + 22 * scale)} textAnchor="middle">{row.values}</text> : null}
                    </g>
                  );
                })}
              </g>
              <g data-chips>
                {geometry.chips.map((row, j) => row.map((chip, i) => {
                  if (!chip) return null;
                  const actor = actors[i].id;
                  // A chip shows from its step on; the current one is the last change at or before the step on screen.
                  const current = j <= k && states.slice(j + 1, k + 1).every((later, m) => later[actor] === states[j + m][actor]);
                  const y = geometry.chipY(j);
                  return (
                    <g key={`${j}-${actor}`} data-chip data-step={j} data-index={i} data-changed="" data-shown={j <= k ? "" : undefined} data-now={current ? "" : undefined} className={cn("sq-chip", j <= k && "shown", current && "now")}>
                      <rect x={px(geometry.xs[i] - chip.w / 2)} y={px(y - 11 * scale)} width={px(chip.w)} height={px(22 * scale)} rx={6} />
                      <text x={px(geometry.xs[i])} y={px(y + 4 * scale)} textAnchor="middle">{chip.value}</text>
                    </g>
                  );
                }))}
              </g>
              <g>
                {actors.map((actor, i) => {
                  const { w, name: shownName } = geometry.heads[i];
                  return (
                    <g key={actor.id} data-actor data-index={i} className="sq-actor">
                      <rect data-actor-head className="sq-head" x={px(geometry.xs[i] - w / 2)} y={geometry.top} width={px(w)} height={geometry.headH} rx={8} />
                      <text className="sq-name" x={px(geometry.xs[i])} y={px(geometry.top + geometry.headH / 2 + 4.5)} textAnchor="middle">{shownName}</text>
                    </g>
                  );
                })}
              </g>
            </svg>
          ) : null}
        </div>
        <div className="sq-sayw">
          <p data-sequence-say className="sq-say">{say}</p>
          {/* One live region: the step number goes with the sentence, so a step with no sentence is still announced. */}
          <p data-sequence-live aria-live="polite" aria-atomic="true" className="sr-only">{`Step ${k} of ${last}. ${say}`.trim()}</p>
          <div aria-hidden data-fig-skip className="st-sizer">{[spec.intro ?? "", ...messages.map((message) => message.say ?? "")].map((line, i) => <p key={i} className="sq-say">{line}</p>)}</div>
        </div>
        <div data-sequence-controls className="fig-controls sq-controls">
          <Button type="button" variant="outline" className="fig-btn pointer-coarse:h-10" aria-disabled={k === 0 ? true : undefined} onClick={() => { stopReplay(); go(k - 1); }}>
            <CaretLeftIcon weight="bold" aria-hidden className="size-3.5" />Back
          </Button>
          <Button type="button" variant="outline" className="fig-btn pointer-coarse:h-10" aria-disabled={k === last ? true : undefined} onClick={() => { stopReplay(); go(k + 1); }}>
            Next<CaretRightIcon weight="bold" aria-hidden className="size-3.5" />
          </Button>
          <Button type="button" variant="outline" className="fig-btn pointer-coarse:h-10" onClick={startReplay}>
            <ArrowCounterClockwiseIcon weight="bold" aria-hidden className="size-3.5" />Replay
          </Button>
          <span data-sequence-count className="st-count">{`Step ${k} of ${last}`}</span>
        </div>
      </div>
    </FigureFrame>
  );
}
