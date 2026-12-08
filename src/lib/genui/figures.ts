import { FIGURE_TYPES, type FigureType } from "./component-names";
import { flashcards } from "./figures/cards";
import { chart } from "./figures/chart";
import { compare } from "./figures/compare";
import type { FigureDef } from "./figures/common";
import { flow } from "./figures/flow";
import { parts } from "./figures/parts";
import { plot } from "./figures/plot";
import { quiz } from "./figures/quiz";
import { sequence } from "./figures/sequence";
import { stateMachine } from "./figures/states";
import { steps } from "./figures/steps";
import { timeline } from "./figures/timeline";

/** The version newly accepted figures store in `props.v`. Stored figures are read through `readFigure`. */
export const FIGURE_VERSION = 1;

export const FIGURES: Record<FigureType, FigureDef> = {
  Chart: chart, Parts: parts, StateMachine: stateMachine, Flow: flow, Steps: steps, Sequence: sequence,
  Quiz: quiz, Flashcards: flashcards, Compare: compare, Timeline: timeline, Plot: plot,
};

/** What the model is offered: the built figures, then the three old types that stay advertised. */
export const ADVERTISED_COMPONENTS = [...FIGURE_TYPES, "Table", "Metric", "Callout"] as const;

export type FigureRead = { ok: true; props: Record<string, unknown> } | { ok: false; error: string };

/**
 * Normalizers from each stored version to the next. Version 1 is the first figure shape, so the chain is empty; a new
 * figure shape ships as a new version with its normalizer here, never as an edit of a version in place.
 */
const NORMALIZERS: ((props: Record<string, unknown>) => Record<string, unknown>)[] = [];

/**
 * The only door from stored props to a figure. A figure without `v` is version 1, since no earlier figure shape exists.
 * A version this build does not know is refused, never guessed.
 */
export function readFigure(_type: FigureType, props: Record<string, unknown>): FigureRead {
  const version = props.v ?? 1;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1 || version > FIGURE_VERSION) {
    return { ok: false, error: "Saved by a newer version of Orbit." };
  }
  let read = props;
  for (let at = version; at < FIGURE_VERSION; at++) read = NORMALIZERS[at - 1](read);
  return { ok: true, props: read };
}
