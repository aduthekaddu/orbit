import type { FigureAnswer } from "./answer";

export type Grade = "known" | "again";

/**
 * Where a deck stands (proto/figures/js/cards.js): studying, with the order of this pass, the card on top and whether it
 * shows its back; or at the end. Grades are per card and the last one wins. "Again" sends a card to the back of the
 * pass once, so a pass always ends.
 */
export type CardsRun =
  | { phase: "study"; order: readonly number[]; pos: number; flipped: boolean; grades: readonly (Grade | null)[]; requeued: readonly number[] }
  | { phase: "end"; order: readonly number[]; grades: readonly (Grade | null)[] };

/** A flip (a click, a tap, Space or Enter), a grade (Again, Know it), an arrow, and a new pass of all or the Again cards. */
export type CardsMove = { kind: "flip" } | { kind: "grade"; grade: Grade } | { kind: "step"; by: 1 | -1 } | { kind: "restart"; cards: "all" | "again" };

export function startCards(total: number): CardsRun {
  return { phase: "study", order: Array.from({ length: total }, (_, k) => k), pos: 0, flipped: false, grades: Array.from({ length: total }, () => null), requeued: [] };
}

/** The answer the end raises: the cards known and the cards to see again, each ascending, and the deck's size. */
function piles(grades: readonly (Grade | null)[]): FigureAnswer {
  const which = (grade: Grade) => grades.flatMap((mark, card) => (mark === grade ? [card] : []));
  return { kind: "flashcards", known: which("known"), again: which("again"), total: grades.length };
}

/** One move of a deck. Reaching the end raises one `flashcards` answer; nothing else does. */
export function moveCards(run: CardsRun, move: CardsMove, total: number): { run: CardsRun; answer: FigureAnswer | null } {
  const still = { run, answer: null };
  if (move.kind === "restart") {
    const order = move.cards === "all" ? Array.from({ length: total }, (_, k) => k) : run.order.filter((card) => run.grades[card] === "again");
    if (order.length === 0) return still;
    const grades = move.cards === "all" ? Array.from({ length: total }, () => null) : run.grades.map((mark, card) => (order.includes(card) ? null : mark));
    return { run: { phase: "study", order, pos: 0, flipped: false, grades, requeued: [] }, answer: null };
  }
  if (run.phase !== "study") return still;
  switch (move.kind) {
    case "flip":
      return { run: { ...run, flipped: !run.flipped }, answer: null };
    case "step": {
      const pos = run.pos + move.by;
      // An arrow never ends the deck: only a grade on the last card does.
      if (pos < 0 || pos > run.order.length - 1) return still;
      return { run: { ...run, pos, flipped: false }, answer: null };
    }
    case "grade": {
      const card = run.order[run.pos];
      const grades = run.grades.map((mark, k) => (k === card ? move.grade : mark));
      if (move.grade === "again" && !run.requeued.includes(card) && run.pos < run.order.length - 1) {
        const order = [...run.order.slice(0, run.pos), ...run.order.slice(run.pos + 1), card];
        return { run: { ...run, order, flipped: false, grades, requeued: [...run.requeued, card] }, answer: null };
      }
      const pos = run.pos + 1;
      if (pos < run.order.length) return { run: { ...run, pos, flipped: false, grades }, answer: null };
      return { run: { phase: "end", order: run.order, grades }, answer: piles(grades) };
    }
  }
}
