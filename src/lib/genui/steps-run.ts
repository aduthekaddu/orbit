import type { FigureAnswer } from "./answer";

/** Where a Steps lesson stands: the step on screen, from 0, and whether Autoplay is running. */
export type StepsRun = { at: number; playing: boolean };

/** What moves a lesson: Back, Next, the progress bar, arrow keys, Home and End go to a step; Autoplay plays or pauses; a tick is one Autoplay step. */
export type StepsMove = { kind: "go"; to: number } | { kind: "play" } | { kind: "tick" };

/** A scaffold: the lesson stays where it is and raises nothing. */
export function moveSteps(run: StepsRun, _move: StepsMove, _total: number): { run: StepsRun; answer: FigureAnswer | null } {
  return { run, answer: null };
}
