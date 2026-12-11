"use client";

import { ArrowCounterClockwiseIcon, ArrowsCounterClockwiseIcon, CheckIcon } from "@phosphor-icons/react";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { raiseAnswer } from "@/lib/genui/answer";
import { moveCards, startCards, type CardsMove, type CardsRun, type Grade } from "@/lib/genui/cards-run";
import { cn } from "@/lib/utils";
import { FigureFrame } from "../figure-frame";
import { prefersReducedMotion, useClient, useFigureEnter, useMotionStop } from "../use-figure-enter";
import { stepOf, useElementWidth } from "../use-figure-size";
import { useFigureText } from "../use-figure-text";
import { cssCurve, tokenMs } from "./diagram-draw";
import type { DrawingProps } from "./index";
import { diagramTextWidth } from "./diagram-text";

// Flashcards (proto/figures/js/cards.js): a real stack. The top card and the three behind it are drawn, each keyed by
// its card, and CSS carries a card to the slot it now has. "Know it" sends the top card off to the right with a 6
// degree turn while the next rises into place; "Again" drops it behind the stack, once. A click, a tap, Space or Enter
// flips the top card in 3D (--dur-5, no bounce); arrow keys move between cards without grading. Local: a reload starts
// it over, and its answer goes to `onAnswer` only.

type Card = { front: string; back: string; example?: string | null };
type CardsProps = { title?: string | null; front?: string | null; back?: string | null; cards: Card[]; caption?: string | null };

/** The top card, two behind it, and one out of sight that the next card rises from. */
const SLOTS = 4;
/** A card leaving the top, drawn above the stack while its exit plays. */
type Exit = { key: string; card: number; kind: Grade | "step"; flipped: boolean };

const EXITS: Record<Exit["kind"], Keyframe[]> = {
  // It fades faster than it travels, so the word under it is clear before the card is gone.
  known: [{ transform: "none", opacity: 1 }, { transform: "translateX(29px) rotate(2.4deg)", opacity: 0.3, offset: 0.4 }, { transform: "translateX(72px) rotate(6deg)", opacity: 0 }],
  // Down, then behind the stack, then out of sight at the back.
  again: [{ transform: "none", opacity: 1 }, { transform: "translateY(30px) scale(0.97)", opacity: 1, offset: 0.42 }, { transform: "translateY(18px) scale(0.91)", opacity: 0 }],
  step: [{ transform: "none", opacity: 1 }, { transform: "translateX(-28px)", opacity: 0 }],
};

/** The largest size, from `base` down to `least`, at which `text` fits `lines` lines of `width`: a long face shrinks. */
function fitSize(text: string, width: number, height: number, base: number, least: number) {
  for (let size = base; size > least; size -= 2) {
    if (lineCount(text, width, size, 650) * size * 1.2 <= height) return size;
  }
  return least;
}

/** How many lines `text` takes when it wraps at spaces, and inside a word wider than `room`, as the face name does. */
function lineCount(text: string, room: number, size: number, weight: number) {
  const width = (part: string) => diagramTextWidth(part, size, weight) * 1.04;
  let lines = 1;
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (width(next) <= room) {
      line = next;
      continue;
    }
    if (line) lines++;
    lines += Math.floor(width(word) / Math.max(1, room));
    line = word;
  }
  return lines;
}

export function CardsDrawing({ props, onAnswer }: DrawingProps) {
  const spec = props as unknown as CardsProps;
  const cards = spec.cards;
  const total = cards.length;
  const figureRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const deckRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLButtonElement>(null);
  const client = useClient();
  const { entered } = useFigureEnter(figureRef);
  // The body is always drawn, the deck not at the end, so the body is what follows the figure's width.
  const bodyWidth = useElementWidth(bodyRef);
  const width = Math.min(bodyWidth, 460);
  const text = useFigureText();
  const [run, setRun] = useState<CardsRun>(() => startCards(total));
  const runRef = useRef(run);
  runRef.current = run;
  const [exits, setExits] = useState<Exit[]>([]);
  const exitCount = useRef(0);
  const back = useRef(false);
  const [said, setSaid] = useState("");
  const refocus = useRef(false);

  const apply = (move: CardsMove) => {
    const before = runRef.current;
    const next = moveCards(before, move, total);
    if (next.run === before) return;
    runRef.current = next.run;
    setRun(next.run);
    if (next.answer) raiseAnswer(next.answer, onAnswer);
    back.current = move.kind === "step" && move.by === -1;
    // A key can change the card while focus stays on a button whose name does not change: say the card.
    const after = next.run;
    if (after.phase === "study") setSaid(`${move.kind === "grade" ? (move.grade === "known" ? "Known. " : "Again. ") : ""}${cards[after.order[after.pos]].front}, ${after.pos + 1} of ${after.order.length}.`);
    else setSaid(`${after.grades.filter((mark) => mark === "known").length} of ${total} known.`);
    // Review and Start over leave the end, and the button that had focus goes with it: focus the deck.
    if (move.kind === "restart" && figureRef.current?.contains(document.activeElement)) refocus.current = true;
    if (before.phase !== "study" || !(move.kind === "grade" || (move.kind === "step" && move.by === 1))) return;
    // The card that leaves the top plays its exit above the stack, unless the new pass still holds it in view, where CSS
    // carries it to its new slot.
    const leaving = before.order[before.pos];
    const held = next.run.phase === "study" && next.run.order.slice(next.run.pos, next.run.pos + SLOTS).includes(leaving);
    if (!held) setExits((list) => [...list, { key: `exit-${exitCount.current++}`, card: leaving, kind: move.kind === "grade" ? move.grade : "step", flipped: before.flipped }]);
  };
  const finish = (key: string) => setExits((list) => list.filter((exit) => exit.key !== key));

  // The end shows once every exit has played, and takes focus when the deck had it.
  const ended = run.phase === "end" && exits.length === 0;
  useLayoutEffect(() => {
    if (!ended) return;
    if (figureRef.current?.contains(document.activeElement) || document.activeElement === document.body) endRef.current?.focus({ preventScroll: true });
  }, [ended]);

  useLayoutEffect(() => {
    if (!refocus.current || run.phase !== "study") return;
    refocus.current = false;
    deckRef.current?.focus({ preventScroll: true });
  }, [run]);

  // A card coming back by the left arrow slides in from the left, turned 3 degrees.
  const top = run.phase === "study" ? run.order[run.pos] : null;
  useLayoutEffect(() => {
    if (!back.current) return;
    back.current = false;
    if (prefersReducedMotion()) return;
    deckRef.current?.querySelector('[data-card][data-slot="0"]')?.animate([{ transform: "translateX(-28px) rotate(-3deg)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: tokenMs("--dur-4", 220), easing: cssCurve("--ease-out") });
  }, [top]);

  // The draw-in: the stack deals itself, the back cards first and the top card last. Once.
  const [shown, setShown] = useState(false);
  useMotionStop(figureRef);
  useEffect(() => {
    const deck = deckRef.current;
    if (!client || shown || !entered || !deck) return;
    setShown(true);
    if (prefersReducedMotion()) return;
    const stagger = tokenMs("--stagger", 30) * 2;
    const order = [...deck.querySelectorAll<HTMLElement>("[data-card]")].sort((a, b) => Number(b.dataset.slot) - Number(a.dataset.slot));
    order.forEach((card, i) => card.animate([{ opacity: 0, translate: "0 10px" }, { opacity: getComputedStyle(card).opacity, translate: "0 0" }], { duration: tokenMs("--dur-5", 320), easing: cssCurve("--ease-out"), delay: i * stagger, fill: "backwards" }));
  }, [client, entered, shown]);

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      apply({ kind: "step", by: event.key === "ArrowRight" ? 1 : -1 });
    }
  };

  const narrow = stepOf(bodyWidth || 480) === "narrow";
  const scale = text.root / 16;
  // A face's word and meaning shrink to fit the card; the example under the meaning keeps its size.
  const inner = Math.max(0, width - (narrow ? 40 : 56));
  const deckHeight = narrow ? 232 : 252;
  const wordBase = (narrow ? 36 : 44) * scale;
  const faceRoom = deckHeight - (narrow ? 64 : 72);
  const exampleSize = (narrow ? 14 : 15) * scale;
  const labelExtra = (side: "front" | "back") => {
    const name = (side === "front" ? spec.front : spec.back) ?? (side === "front" ? "Front" : "Back");
    return width ? (lineCount(name, width - 36, 12 * scale, 500) - 1) * 16 * scale : 0;
  };
  const sizeOf = (card: Card, side: "front" | "back") => {
    if (!width) return wordBase;
    const exampleLines = side === "back" && card.example ? Math.ceil((diagramTextWidth(card.example, exampleSize, 450) * 1.08) / Math.max(1, Math.min(inner, 380))) : 0;
    const room = faceRoom - labelExtra(side) - (exampleLines ? exampleLines * exampleSize * 1.47 + 10 : 0);
    return fitSize(side === "front" ? card.front : card.back, inner, room, wordBase, Math.max(16, 18 * scale));
  };
  const name = (card: Card, flipped: boolean) => (flipped ? `${card.front}: ${card.back}.${card.example ? ` ${card.example}` : ""}` : card.front);
  const graded = (grade: Grade) => run.grades.filter((mark) => mark === grade).length;
  const stack = run.phase === "study" ? run.order.slice(run.pos, run.pos + SLOTS) : [];
  const title = spec.title ?? null;
  const pre = client && !shown && !prefersReducedMotion();

  const face = (card: Card, flipped: boolean) => (
    <div data-card-inner className="fc-inner">
      <div data-card-front className="fc-face fc-front" style={{ "--fc-label-extra": `${labelExtra("front")}px` } as CSSProperties} aria-hidden={flipped ? true : undefined} data-fig-skip={flipped ? "" : undefined}>
        <span data-card-label className="fc-label">{spec.front ?? "Front"}</span>
        <span data-card-word className="fc-word" style={{ fontSize: sizeOf(card, "front") }}>{card.front}</span>
        <span className="fc-hint"><ArrowsCounterClockwiseIcon weight="bold" aria-hidden className="size-3.5" /></span>
      </div>
      <div data-card-back className="fc-face fc-back" style={{ "--fc-label-extra": `${labelExtra("back")}px` } as CSSProperties} aria-hidden={flipped ? undefined : true} data-fig-skip={flipped ? undefined : ""}>
        <span data-card-label className="fc-label">{spec.back ?? "Back"}</span>
        <span data-card-meaning className="fc-meaning" style={{ fontSize: sizeOf(card, "back") }}>{card.back}</span>
        {card.example ? <span data-card-example className="fc-example">{card.example}</span> : null}
      </div>
    </div>
  );

  const strip = (
    <div data-cards-strip role="img" aria-label={`Known ${graded("known")}, again ${graded("again")}, ${total - graded("known") - graded("again")} not graded`} className="fc-bar">
      {cards.map((_, k) => {
        const grade = run.grades[k] ?? (k === top ? "now" : "");
        return <span key={k} data-segment data-grade={grade} className={grade || undefined} />;
      })}
    </div>
  );

  return (
    <FigureFrame type="Flashcards" state="ready" title={title} caption={spec.caption ?? null} figureRef={figureRef}>
      <div ref={bodyRef} className={cn("fc-body", pre && "fc-pre")} onKeyDown={onKey}>
        {ended ? (
          <CardsEnd cards={cards} run={run} strip={strip} endRef={endRef} onReview={() => apply({ kind: "restart", cards: "again" })} onRestart={() => apply({ kind: "restart", cards: "all" })} />
        ) : (
          <>
            <div
              ref={deckRef}
              data-cards-deck
              role="button"
              tabIndex={0}
              aria-pressed={run.phase === "study" ? run.flipped : undefined}
              aria-label={run.phase === "study" && top !== null ? name(cards[top], run.flipped) : undefined}
              className="fc-deck"
              style={{ height: deckHeight } as CSSProperties}
              onClick={() => apply({ kind: "flip" })}
              onKeyDown={(event) => {
                if (event.key === " " || event.key === "Enter") {
                  event.preventDefault();
                  apply({ kind: "flip" });
                }
              }}
            >
              {Array.from({ length: SLOTS }, (_, slot) => {
                const card = stack[slot];
                if (card === undefined) return null;
                const flipped = slot === 0 && run.phase === "study" && run.flipped;
                return (
                  <div key={`card-${card}`} data-card data-slot={slot} data-flipped={flipped ? "" : undefined} data-mark={slot === 0 ? "" : undefined} data-fig-skip={slot === 0 ? undefined : ""} aria-hidden className={cn("fc-card", flipped && "flipped")}>
                    {face(cards[card], flipped)}
                  </div>
                );
              })}
              {exits.map((exit) => <Leaving key={exit.key} exit={exit} onDone={finish}>{face(cards[exit.card], exit.flipped)}</Leaving>)}
            </div>
            <div data-cards-controls className="fc-ctrl fig-controls">
              <Button type="button" variant="outline" className="fig-btn fc-again pointer-coarse:h-10" onClick={() => apply({ kind: "grade", grade: "again" })}><ArrowCounterClockwiseIcon weight="bold" aria-hidden className="size-3.5" />Again</Button>
              <Button type="button" variant="outline" className="fig-btn fc-know pointer-coarse:h-10" onClick={() => apply({ kind: "grade", grade: "known" })}><CheckIcon weight="bold" aria-hidden className="size-3.5" />Know it</Button>
            </div>
            <div className="fc-meta">
              <span data-cards-count className="fc-count">{`Card ${run.phase === "study" ? Math.min(run.pos + 1, run.order.length) : run.order.length} of ${run.order.length}`}</span>
              <span className="fc-piles">
                <span data-cards-pile="known" className="fc-pile known"><i aria-hidden />{`Known ${graded("known")}`}</span>
                <span data-cards-pile="again" className="fc-pile again"><i aria-hidden />{`Again ${graded("again")}`}</span>
              </span>
            </div>
            {strip}
          </>
        )}
        <p aria-live="polite" className="sr-only">{said}</p>
      </div>
    </FigureFrame>
  );
}

/** A card leaving the top: its exit plays once, then it is gone. Under reduced motion it only fades. */
function Leaving({ exit, onDone, children }: { exit: Exit; onDone: (key: string) => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const reduced = prefersReducedMotion();
    const animation = node.animate(reduced ? [{ opacity: 1 }, { opacity: 0 }] : EXITS[exit.kind], {
      duration: reduced ? tokenMs("--dur-3", 80) : tokenMs(exit.kind === "again" ? "--dur-5" : exit.kind === "known" ? "--dur-4" : "--dur-3", 220),
      easing: cssCurve("--ease-move"),
      fill: "forwards",
    });
    const end = () => done.current(exit.key);
    animation.finished.then(end, end);
    return () => animation.cancel();
  }, [exit.key, exit.kind]);
  return <div ref={ref} data-card-leaving aria-hidden data-fig-skip className={cn("fc-card leaving", exit.flipped && "flipped")}>{children}</div>;
}

function CardsEnd({ cards, run, strip, endRef, onReview, onRestart }: {
  cards: Card[];
  run: CardsRun;
  strip: React.ReactNode;
  endRef: React.RefObject<HTMLButtonElement | null>;
  onReview: () => void;
  onRestart: () => void;
}) {
  const known = run.order.filter((card) => run.grades[card] === "known").length;
  const later = run.order.filter((card) => run.grades[card] === "again");
  const endBody = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (prefersReducedMotion()) return;
    endBody.current?.animate([{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: tokenMs("--dur-4", 220) });
  }, []);
  return (
    <div ref={endBody} data-cards-end className="fc-end">
      <p data-cards-score className="fc-score"><span className="fc-big">{`${known} of ${run.order.length}`}</span>{" "}<span className="fc-known">known</span></p>
      {strip}
      {later.length ? (
        <p data-cards-later className="fc-later">
          {later.map((card, i) => <Fragment key={card}>{i ? ", " : ""}<strong>{cards[card].front}</strong></Fragment>)}
          {later.length === 1 ? " needs another look." : " need another look."}
        </p>
      ) : null}
      <div className="fc-end-acts fig-controls">
        {later.length ? <Button ref={endRef} type="button" variant="outline" className="fig-btn pointer-coarse:h-10" onClick={onReview}>{`Review the ${later.length}`}</Button> : null}
        <Button ref={later.length ? undefined : endRef} type="button" variant="outline" className="fig-btn pointer-coarse:h-10" onClick={onRestart}><ArrowCounterClockwiseIcon weight="bold" aria-hidden className="size-3.5" />Start over</Button>
      </div>
    </div>
  );
}
