import type { FigureAnswer } from "./answer";

export type Grade = "known" | "again";

/**
 * Where a deck stands (proto/figures/js/cards.js): studying, with the order of this pass, the card on top and whether it
 * shows its back; or at the end. Grades are per card and the last one wins. "Again" sends a card to the back of the
 * pass once, so a pass always ends. Scaffold for slice 25c.
 */
export type CardsRun =
  | { phase: "study"; order: readonly number[]; pos: number; flipped: boolean; grades: readonly (Grade | null)[]; requeued: readonly number[] }
  | { phase: "end"; order: readonly number[]; grades: readonly (Grade | null)[] };

export type CardsMove = { kind: "flip" } | { kind: "grade"; grade: Grade } | { kind: "step"; by: 1 | -1 } | { kind: "restart"; cards: "all" | "again" };

export function startCards(total: number): CardsRun {
  return { phase: "study", order: Array.from({ length: total }, (_, k) => k), pos: 0, flipped: false, grades: Array.from({ length: total }, () => null), requeued: [] };
}

export function moveCards(run: CardsRun, _move: CardsMove, _total: number): { run: CardsRun; answer: FigureAnswer | null } {
  return { run, answer: null };
}
