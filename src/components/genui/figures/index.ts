"use client";

import type { ComponentType } from "react";
import { lazyFeature } from "@/components/lazy-feature";
import { isFigureType, type FigureType } from "@/lib/genui/component-names";

/** What a figure's drawing takes: its parsed props, and whether it draws in a public share. */
export type DrawingProps = { props: Record<string, unknown>; shared: boolean; expanded?: boolean };

// Each figure's drawing is its own chunk, so a chat with no figure loads none of it. A chunk starts loading the moment
// a streamed call's head names its type, or when a saved chat holds that type.
export const FIGURE_DRAWINGS = {
  Chart: lazyFeature<DrawingProps>(() => import("./chart").then((module) => module.ChartDrawing)),
  Parts: lazyFeature<DrawingProps>(() => import("./parts").then((module) => module.PartsDrawing)),
} satisfies Record<FigureType, ReturnType<typeof lazyFeature<DrawingProps>>>;

export type DrawingMap = Record<FigureType, ComponentType<DrawingProps>>;

export const LAZY_DRAWINGS: DrawingMap = { Chart: FIGURE_DRAWINGS.Chart.Feature, Parts: FIGURE_DRAWINGS.Parts.Feature };

/** Starts the download of a figure type's drawing, once. A failed download waits for Retry. */
export function preloadFigure(type: unknown) {
  if (isFigureType(type)) FIGURE_DRAWINGS[type].ensure();
}
