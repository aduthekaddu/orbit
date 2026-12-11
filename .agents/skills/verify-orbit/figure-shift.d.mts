export type SizeSample = { state: string; height: number; top: number };
export type DrawnFacts = {
  kind: "line" | "bar" | "parts" | "states" | "flow" | "steps" | "sequence" | "quiz" | "cards" | "compare" | "timeline" | "plot";
  /** Lines the drawn caption wraps to. */
  captionLines: number;
  captionLineHeight: number;
  /** The drawn note's height; 0 without one. */
  noteHeight: number;
  /** The parts list's height and top margin when it is shown, else 0 for both. */
  listHeight: number;
  listMargin: number;
};
export function shiftProblems(input: { samples: SizeSample[]; facts: DrawnFacts }): {
  extra: number;
  least: number;
  most: number;
  top: string[];
  once: string[];
  amount: string[];
};
