import type { FigureAnswer } from "./answer";

/**
 * Where a quiz stands (proto/figures/js/quiz.js): a question waiting for its pick, a question picked and explained, or
 * the score screen, with the review open or shut. One pick per question, locked once made.
 */
export type QuizRun =
  | { phase: "ask"; at: number; picks: readonly (number | null)[] }
  | { phase: "told"; at: number; picks: readonly (number | null)[] }
  | { phase: "done"; picks: readonly number[]; review: boolean };

/** A pick (a click, a tap, a number or a letter), Next (Enter), the review's toggle, and Try again. */
export type QuizMove = { kind: "pick"; choice: number } | { kind: "next" } | { kind: "review" } | { kind: "restart" };

export type QuizQuestion = { choices: readonly unknown[]; answer: number };

export function startQuiz(total: number): QuizRun {
  return { phase: "ask", at: 0, picks: Array.from({ length: total }, () => null) };
}

/** The answer the score screen raises: every pick in question order, and how many were right. */
function scored(picks: readonly number[], questions: readonly QuizQuestion[]): FigureAnswer {
  const marked = picks.map((choice, question) => ({ question, choice, correct: choice === questions[question].answer }));
  return { kind: "quiz", picks: marked, correct: marked.filter((pick) => pick.correct).length, total: questions.length };
}

/** One move of a quiz. Opening the score screen raises one `quiz` answer; nothing else does. */
export function moveQuiz(run: QuizRun, move: QuizMove, questions: readonly QuizQuestion[]): { run: QuizRun; answer: FigureAnswer | null } {
  const still = { run, answer: null };
  switch (move.kind) {
    case "pick": {
      if (run.phase !== "ask") return still;
      const choices = questions[run.at].choices.length;
      if (!Number.isInteger(move.choice) || move.choice < 0 || move.choice >= choices) return still;
      return { run: { phase: "told", at: run.at, picks: run.picks.map((pick, question) => (question === run.at ? move.choice : pick)) }, answer: null };
    }
    case "next": {
      if (run.phase !== "told") return still;
      if (run.at < questions.length - 1) return { run: { phase: "ask", at: run.at + 1, picks: run.picks }, answer: null };
      const picks = run.picks.map((pick) => pick ?? 0);
      return { run: { phase: "done", picks, review: false }, answer: scored(picks, questions) };
    }
    case "review":
      return run.phase === "done" ? { run: { ...run, review: !run.review }, answer: null } : still;
    case "restart":
      return { run: startQuiz(questions.length), answer: null };
  }
}
