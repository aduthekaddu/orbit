import { FIGURE_TYPES, type FigureType } from "./component-names";
import { chart } from "./figures/chart";
import type { FigureDef } from "./figures/common";
import { parts } from "./figures/parts";

/** The version newly accepted figures store in `props.v`. */
export const FIGURE_VERSION = 1;

export const FIGURES: Record<FigureType, FigureDef> = { Chart: chart, Parts: parts };

/** What the model is offered: the built figures, then the three old types that stay advertised. */
export const ADVERTISED_COMPONENTS = [...FIGURE_TYPES, "Table", "Metric", "Callout"] as const;

export type FigureRead = { ok: true; props: Record<string, unknown> } | { ok: false; error: string };

/** The only door from stored props to a figure. Scaffold: reads any version. */
export function readFigure(_type: FigureType, props: Record<string, unknown>): FigureRead {
  return { ok: true, props };
}
