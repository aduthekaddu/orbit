import type { FigureAnswer } from "./answer";

/**
 * Where a quiz stands (proto/figures/js/quiz.js): a question waiting for its pick, a question picked and explained, or
 * the score screen, with the review open or shut. One pick per question, locked once made. Scaffold for slice 25c.
 */
export type QuizRun =
  | { phase: "ask"; at: number; picks: readonly (number | null)[] }
  | { phase: "told"; at: number; picks: readonly (number | null)[] }
  | { phase: "done"; picks: readonly number[]; review: boolean };

export type QuizMove = { kind: "pick"; choice: number } | { kind: "next" } | { kind: "review" } | { kind: "restart" };

export type QuizQuestion = { choices: readonly unknown[]; answer: number };

export function startQuiz(total: number): QuizRun {
  return { phase: "ask", at: 0, picks: Array.from({ length: total }, () => null) };
}

export function moveQuiz(run: QuizRun, _move: QuizMove, _questions: readonly QuizQuestion[]): { run: QuizRun; answer: FigureAnswer | null } {
  return { run, answer: null };
}
