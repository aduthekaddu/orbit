import type { FigureAnswer } from "./answer";

/** Where a Steps lesson stands: the step on screen, from 0, and whether Autoplay is running. */
export type StepsRun = { at: number; playing: boolean };

/** What moves a lesson: Back, Next, the progress bar, arrow keys, Home and End go to a step; Autoplay plays or pauses; a tick is one Autoplay step. */
export type StepsMove = { kind: "go"; to: number } | { kind: "play" } | { kind: "tick" };

/**
 * One move of a lesson of `total` steps (proto/figures/js/steps.js). A step taken by hand stops Autoplay. Autoplay at
 * the last step starts again from the first. Each arrival at the last step raises one `steps` answer; staying there
 * raises none.
 */
export function moveSteps(run: StepsRun, move: StepsMove, total: number): { run: StepsRun; answer: FigureAnswer | null } {
  const last = total - 1;
  const arrive = (at: number, playing: boolean) => ({
    run: { at, playing },
    answer: at === last && run.at !== last ? { kind: "steps" as const, completed: total, total } : null,
  });
  switch (move.kind) {
    case "go":
      return arrive(Math.max(0, Math.min(last, move.to)), false);
    case "play":
      if (run.playing) return { run: { ...run, playing: false }, answer: null };
      return { run: { at: run.at === last ? 0 : run.at, playing: true }, answer: null };
    case "tick": {
      if (!run.playing) return { run, answer: null };
      const at = Math.min(last, run.at + 1);
      return arrive(at, at < last);
    }
  }
}
