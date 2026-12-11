// The typed events a figure raises (docs/slices/25.md, "Answer events"). Slice 39 owns sending them into the
// conversation; in this slice a figure runs locally, and the registry passes no handler. Browser-safe: no zod.

/**
 * Quiz: once each time the score screen opens. `picks` holds one pick per question, in question order, indices from 0.
 * Flashcards: once each time the deck ends; `known` and `again` are disjoint, ascending card indices, the last mark
 * wins, and a card never graded is in neither. Steps: once per arrival at the last step.
 */
export type FigureAnswer =
  | { kind: "quiz"; picks: { question: number; choice: number; correct: boolean }[]; correct: number; total: number }
  | { kind: "flashcards"; known: number[]; again: number[]; total: number }
  | { kind: "steps"; completed: number; total: number };

export type FigureAnswerHandler = (answer: FigureAnswer) => void;

declare global {
  interface Window {
    /** A verify-orbit scenario defines this before the page loads to read the answers the lessons raise. */
    __orbitFigureAnswers?: FigureAnswer[];
  }
}

/** Delivers a figure's answer: to `onAnswer` when a host passes one, and to a scenario that listens. Nothing is sent. */
export function raiseAnswer(answer: FigureAnswer, onAnswer?: FigureAnswerHandler) {
  onAnswer?.(answer);
  if (typeof window !== "undefined" && Array.isArray(window.__orbitFigureAnswers)) window.__orbitFigureAnswers.push(answer);
}
