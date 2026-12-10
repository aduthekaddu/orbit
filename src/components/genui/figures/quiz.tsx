"use client";

import { ArrowCounterClockwiseIcon, CaretRightIcon, CheckIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { raiseAnswer } from "@/lib/genui/answer";
import { moveQuiz, startQuiz, type QuizMove, type QuizRun } from "@/lib/genui/quiz-run";
import { cn } from "@/lib/utils";
import { FigureFrame } from "../figure-frame";
import { prefersReducedMotion, useClient, useFigureEnter, useMotionStop } from "../use-figure-enter";
import { cssCurve, tokenMs } from "./diagram-draw";
import type { DrawingProps } from "./index";

// Quiz (proto/figures/js/quiz.js): one question at a time, its choices as full-width rows with a key. A pick answers at
// once: the chosen row takes the result, the right row gets the check, the rest drop to 55%, and the explanation grows
// in under the rows. The stage keeps the height of the tallest question, so moving on never moves the page. Keys 1 to 6
// and A to F pick, Enter goes on. The end shows the score, a strip with an icon per question, and the review. Local: a
// reload starts it over, and its answer goes to `onAnswer` only.

type Question = { prompt: string; choices: string[]; answer: number; explain: string };
type QuizProps = { title?: string | null; questions: Question[]; caption?: string | null };
type Result = "right" | "wrong";

const LETTERS = "ABCDEF";
const MARKS = { right: { word: "Correct", Icon: CheckIcon }, wrong: { word: "Not quite", Icon: XIcon }, answer: { word: "Right answer", Icon: CheckIcon } };

/** Where focus goes after a move: the new question's first row, Next once a row is picked, or the score's first action. */
type FocusTarget = "row" | "next" | "end" | null;

export function QuizDrawing({ props, onAnswer }: DrawingProps) {
  const spec = props as unknown as QuizProps;
  const questions = spec.questions;
  const total = questions.length;
  const figureRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const sizerRef = useRef<HTMLDivElement>(null);
  const footRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<(HTMLButtonElement | null)[]>([]);
  const nextRef = useRef<HTMLButtonElement>(null);
  const endRef = useRef<HTMLButtonElement>(null);
  const client = useClient();
  const { entered } = useFigureEnter(figureRef);
  const [run, setRun] = useState<QuizRun>(() => startQuiz(total));
  const runRef = useRef(run);
  runRef.current = run;
  const [row, setRow] = useState(0);
  const want = useRef<FocusTarget>(null);
  const [said, setSaid] = useState("");

  const apply = (move: QuizMove, pressed: number | null = null) => {
    const next = moveQuiz(runRef.current, move, questions);
    if (next.run === runRef.current) return;
    runRef.current = next.run;
    setRun(next.run);
    if (next.answer) raiseAnswer(next.answer, onAnswer);
    if (move.kind === "pick" && next.run.phase === "told") {
      want.current = "next";
      const question = questions[next.run.at];
      setSaid(`${move.choice === question.answer ? "Correct." : `Not quite. The right answer is ${LETTERS[question.answer]}.`} ${question.explain}`);
      // A pick by key gets the same short press a pick by hand does.
      const target = pressed === null ? null : rowsRef.current[pressed];
      if (target && !prefersReducedMotion()) target.animate([{ scale: 1 }, { scale: 0.99 }, { scale: 1 }], { duration: tokenMs("--dur-2", 120), easing: cssCurve("--ease-out") });
    } else if (move.kind === "next" || move.kind === "restart") {
      want.current = next.run.phase === "done" ? "end" : "row";
      setRow(0);
      // Focus lands on a row or an end button, whose name does not carry the new prompt or the score: say it.
      const right = next.run.picks.filter((pick, k) => pick === questions[k].answer).length;
      setSaid(next.run.phase === "done" ? `${right} of ${total} right.` : `Question ${next.run.at + 1} of ${total}. ${questions[next.run.at].prompt}`);
    }
  };

  // Focus moves with the quiz, in the commit that draws the new state, so it never falls to the page.
  useLayoutEffect(() => {
    const target = want.current;
    want.current = null;
    if (target === "next") nextRef.current?.focus({ preventScroll: true });
    else if (target === "row") rowsRef.current[0]?.focus({ preventScroll: true });
    else if (target === "end") endRef.current?.focus({ preventScroll: true });
  });

  // The stage holds the height of the tallest question with its foot, measured before paint and at each resize.
  const done = run.phase === "done";
  const [hold, setHold] = useState(0);
  useLayoutEffect(() => {
    const sizer = sizerRef.current;
    const foot = footRef.current;
    if (!sizer || !foot) return;
    const measure = () => setHold(Math.ceil(sizer.getBoundingClientRect().height + foot.getBoundingClientRect().height));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(sizer);
    observer.observe(foot);
    return () => observer.disconnect();
  }, [done]);

  // The draw-in: the prompt, then the rows one after another. Once, when the figure first enters the viewport.
  const [shown, setShown] = useState(false);
  useMotionStop(figureRef);
  useEffect(() => {
    const body = bodyRef.current;
    if (!client || shown || !entered || !body) return;
    setShown(true);
    if (prefersReducedMotion()) return;
    const d4 = tokenMs("--dur-4", 220);
    const ease = cssCurve("--ease-out");
    body.querySelector("[data-quiz-prompt]")?.animate([{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: d4, easing: ease, fill: "backwards" });
    body.querySelectorAll("[data-quiz-option]").forEach((option, i) => option.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: d4, easing: ease, delay: 60 + i * 30, fill: "backwards" }));
  }, [client, entered, shown]);

  // A new question arrives from the side: its prompt and rows slide 6 px in.
  const at = done ? total - 1 : run.at;
  const shownQuestion = done ? -1 : run.at;
  const lastQuestion = useRef(shownQuestion);
  useLayoutEffect(() => {
    const before = lastQuestion.current;
    lastQuestion.current = shownQuestion;
    const body = bodyRef.current;
    if (!body || before === shownQuestion || shownQuestion <= 0 || prefersReducedMotion()) return;
    const d4 = tokenMs("--dur-4", 220);
    const ease = cssCurve("--ease-out");
    body.querySelector("[data-quiz-prompt]")?.animate([{ opacity: 0, transform: "translateX(6px)" }, { opacity: 1, transform: "none" }], { duration: d4, easing: ease });
    body.querySelectorAll("[data-quiz-option]").forEach((option, i) => option.animate([{ opacity: 0, transform: "translateX(6px)" }, { opacity: 1, transform: "none" }], { duration: d4, easing: ease, delay: 20 + i * 20, fill: "backwards" }));
  }, [shownQuestion]);

  const result = (k: number): Result | null => {
    const pick = run.picks[k];
    return pick === null || pick === undefined ? null : pick === questions[k].answer ? "right" : "wrong";
  };

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    // A held key repeats: without this, held Enter picks, goes on through Next, then picks on the next question.
    if (event.repeat && (event.key === "Enter" || event.key.length === 1)) {
      event.preventDefault();
      return;
    }
    const current = runRef.current;
    const key = event.key.toUpperCase();
    if (current.phase === "ask" && key.length === 1) {
      const index = /^[1-6]$/.test(key) ? Number(key) - 1 : LETTERS.indexOf(key);
      if (index >= 0 && index < questions[current.at].choices.length) {
        event.preventDefault();
        apply({ kind: "pick", choice: index }, index);
        return;
      }
    }
    if (event.key === "Enter" && current.phase === "told" && event.target !== nextRef.current) {
      event.preventDefault();
      apply({ kind: "next" });
    }
  };

  // The rows are one tab stop: arrows move between them.
  const onRowKey = (event: KeyboardEvent<HTMLButtonElement>, index: number, count: number) => {
    const to = ({ ArrowDown: index + 1, ArrowRight: index + 1, ArrowUp: index - 1, ArrowLeft: index - 1, Home: 0, End: count - 1 } as Record<string, number>)[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const clamped = Math.max(0, Math.min(count - 1, to));
    setRow(clamped);
    rowsRef.current[clamped]?.focus();
  };

  const title = spec.title ?? null;
  const pre = client && !shown && !prefersReducedMotion();
  const question = questions[at];
  const picked = done ? null : run.picks[at] ?? null;
  const correct = done ? run.picks.filter((pick, k) => pick === questions[k].answer).length : 0;

  const tools = (
    <div data-quiz-progress className={cn("qz-prog", done && "gone")} aria-hidden={done ? true : undefined}>
      <span data-quiz-count className="qz-count">{`${at + 1} of ${total}`}</span>
      <span data-quiz-strip role="img" aria-label={questions.map((_, k) => `Question ${k + 1}: ${result(k) ?? (k === at && !done ? "now" : "to come")}`).join(", ")} className="qz-bar">
        {questions.map((_, k) => {
          const state = result(k) ?? (k === at && !done ? "now" : "");
          return <span key={k} data-segment data-result={state} className={state || undefined} />;
        })}
      </span>
    </div>
  );

  return (
    <FigureFrame type="Quiz" state="ready" title={title} caption={spec.caption ?? null} tools={tools} figureRef={figureRef}>
      <div ref={bodyRef} className={cn("qz-body", pre && "qz-pre")} onKeyDown={onKey}>
        <div ref={sizerRef} aria-hidden data-fig-skip className="qz-sizer">
          {questions.map((one, k) => (
            <div key={k} className="qz-ask">
              <p className="qz-q">{one.prompt}</p>
              <div className="qz-opts">
                {one.choices.map((choice, i) => <span key={i} className="qz-opt"><span className="kbd">{LETTERS[i]}</span><span className="qz-text">{choice}</span></span>)}
              </div>
            </div>
          ))}
        </div>
        {done ? (
          <QuizEnd questions={questions} picks={run.picks} correct={correct} review={run.review} endRef={endRef} onReview={() => apply({ kind: "review" })} onRestart={() => apply({ kind: "restart" })} />
        ) : (
          <div data-quiz-stage className="qz-stage" style={hold ? { minHeight: hold } : undefined}>
            <p data-quiz-prompt className="qz-q">{question.prompt}</p>
            <div data-quiz-options role="group" aria-label={`Question ${at + 1} of ${total}`} className="qz-opts">
              {question.choices.map((choice, i) => {
                const kind = picked === null ? null : i === picked ? (i === question.answer ? "right" : "wrong") : i === question.answer ? "answer" : null;
                const mark = kind ? MARKS[kind] : null;
                const rest = picked !== null && !kind;
                return (
                  <button
                    key={`${at}-${i}`}
                    ref={(node) => { rowsRef.current[i] = node; }}
                    type="button"
                    data-quiz-option
                    data-mark
                    data-chosen={i === picked ? "" : undefined}
                    data-result={kind === null ? undefined : kind === "wrong" ? "wrong" : "right"}
                    data-rest={rest ? "" : undefined}
                    tabIndex={i === row ? 0 : -1}
                    aria-disabled={picked === null ? undefined : true}
                    aria-label={`${LETTERS[i]}, ${choice}${mark ? `: ${mark.word}` : ""}`}
                    className={cn("qz-opt", kind && (kind === "wrong" ? "wrong" : "right"), i === picked && "chosen", rest && "rest")}
                    onFocus={() => setRow(i)}
                    onKeyDown={(event) => onRowKey(event, i, question.choices.length)}
                    onClick={() => apply({ kind: "pick", choice: i })}
                  >
                    <span data-quiz-key className="kbd">{LETTERS[i]}</span>
                    <span data-quiz-text className="qz-text">{choice}</span>
                    {mark ? (
                      <span data-quiz-mark className="qz-mark">
                        <span className="qz-mark-in"><mark.Icon weight="bold" aria-hidden className="size-3.5" /><span>{mark.word}</span></span>
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
            <div className={cn("qz-why-wrap", picked !== null && "open")}>
              <p data-quiz-why className="qz-why">{picked === null ? "" : question.explain}</p>
            </div>
            <div ref={footRef} className="qz-foot fig-controls">
              <Button ref={nextRef} type="button" variant="outline" data-quiz-next className="fig-btn qz-next pointer-coarse:h-10" tabIndex={picked === null ? -1 : 0} aria-hidden={picked === null ? true : undefined} onClick={() => apply({ kind: "next" })}>
                {at === total - 1 ? "See score" : "Next"}<CaretRightIcon weight="bold" aria-hidden className="size-3.5" />
              </Button>
            </div>
          </div>
        )}
        <p aria-live="polite" className="sr-only">{said}</p>
      </div>
    </FigureFrame>
  );
}

function QuizEnd({ questions, picks, correct, review, endRef, onReview, onRestart }: {
  questions: Question[];
  picks: readonly number[];
  correct: number;
  review: boolean;
  endRef: RefObject<HTMLButtonElement | null>;
  onReview: () => void;
  onRestart: () => void;
}) {
  const total = questions.length;
  const result = (k: number): Result => (picks[k] === questions[k].answer ? "right" : "wrong");
  const endBody = useRef<HTMLDivElement>(null);
  // The score arrives once: the number rises in, each question's segment grows, then the actions.
  useLayoutEffect(() => {
    const end = endBody.current;
    if (!end || prefersReducedMotion()) return;
    const d4 = tokenMs("--dur-4", 220);
    const d3 = tokenMs("--dur-3", 160);
    end.querySelector("[data-quiz-score]")?.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: d4 });
    end.querySelectorAll("[data-quiz-results] li").forEach((item, k) => {
      item.querySelector(".qz-seg")?.animate([{ transform: "scaleX(0)" }, { transform: "none" }], { duration: d4, delay: 80 + k * 30, fill: "backwards" });
      item.querySelector(".qz-seg-l")?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: d3, delay: 160 + k * 30, fill: "backwards" });
    });
    end.querySelector(".qz-end-acts")?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: d4, delay: 160 + total * 30, fill: "backwards" });
  }, [total]);
  return (
    <div ref={endBody} data-quiz-end className="qz-end">
      <p data-quiz-score className="qz-score"><span className="qz-big">{`${correct} of ${total}`}</span>{" "}<span className="qz-right">right</span></p>
      <ol data-quiz-results aria-label={questions.map((_, k) => `Question ${k + 1} ${result(k)}`).join(", ")} className="qz-strip">
        {questions.map((_, k) => {
          const Icon = result(k) === "right" ? CheckIcon : XIcon;
          return (
            <li key={k} data-result={result(k)} className={result(k)}>
              <span className="qz-seg" />
              <span className="qz-seg-l"><Icon weight="bold" aria-hidden className="size-3.5" /><span>{k + 1}</span></span>
            </li>
          );
        })}
      </ol>
      <div className="qz-end-acts fig-controls">
        <Button ref={endRef} type="button" variant="outline" className="fig-btn pointer-coarse:h-10" aria-expanded={review} onClick={onReview}>{review ? "Hide answers" : "Review answers"}</Button>
        <Button type="button" variant="outline" className="fig-btn pointer-coarse:h-10" onClick={onRestart}><ArrowCounterClockwiseIcon weight="bold" aria-hidden className="size-3.5" />Try again</Button>
      </div>
      {review ? (
        <ol data-quiz-review className="qz-review">
          {questions.map((one, k) => (
            <li key={k}>
              <span className="qz-rn">{k + 1}</span>
              <div className="qz-rbody">
                <p className="qz-rq">{one.prompt}</p>
                <p className={cn("qz-ra", result(k))}>
                  {result(k) === "right" ? <CheckIcon weight="bold" aria-hidden className="size-3.5" /> : <XIcon weight="bold" aria-hidden className="size-3.5" />}
                  <span className="qz-rl">Your answer:</span> <span>{one.choices[picks[k]]}</span>
                </p>
                {result(k) === "wrong" ? (
                  <p className="qz-ra right"><CheckIcon weight="bold" aria-hidden className="size-3.5" /><span className="qz-rl">Right answer:</span> <span>{one.choices[one.answer]}</span></p>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
