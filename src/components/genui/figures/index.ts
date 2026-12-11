"use client";

import type { ComponentType } from "react";
import { lazyFeature } from "@/components/lazy-feature";
import type { FigureAnswerHandler } from "@/lib/genui/answer";
import { isFigureType, type FigureType } from "@/lib/genui/component-names";

/** What a figure's drawing takes: its parsed props, and whether it draws in a public share. */
export type DrawingProps = { props: Record<string, unknown>; shared: boolean; expanded?: boolean; onAnswer?: FigureAnswerHandler };

// Each figure's drawing is its own chunk, so a chat with no figure loads none of it. A chunk starts loading the moment
// a streamed call's head names its type, or when a saved chat holds that type.
export const FIGURE_DRAWINGS = {
  Chart: lazyFeature<DrawingProps>(() => import("./chart").then((module) => module.ChartDrawing)),
  Parts: lazyFeature<DrawingProps>(() => import("./parts").then((module) => module.PartsDrawing)),
  StateMachine: lazyFeature<DrawingProps>(() => import("./state-machine").then((module) => module.StateMachineDrawing)),
  Flow: lazyFeature<DrawingProps>(() => import("./flow").then((module) => module.FlowDrawing)),
  Steps: lazyFeature<DrawingProps>(() => import("./steps").then((module) => module.StepsDrawing)),
  Sequence: lazyFeature<DrawingProps>(() => import("./sequence").then((module) => module.SequenceDrawing)),
  Quiz: lazyFeature<DrawingProps>(() => import("./quiz").then((module) => module.QuizDrawing)),
  Flashcards: lazyFeature<DrawingProps>(() => import("./cards").then((module) => module.CardsDrawing)),
  Compare: lazyFeature<DrawingProps>(() => import("./compare").then((module) => module.CompareDrawing)),
  Timeline: lazyFeature<DrawingProps>(() => import("./timeline").then((module) => module.TimelineDrawing)),
  Plot: lazyFeature<DrawingProps>(() => import("./plot").then((module) => module.PlotDrawing)),
} satisfies Record<FigureType, ReturnType<typeof lazyFeature<DrawingProps>>>;

export type DrawingMap = Record<FigureType, ComponentType<DrawingProps>>;

export const LAZY_DRAWINGS: DrawingMap = {
  Chart: FIGURE_DRAWINGS.Chart.Feature,
  Parts: FIGURE_DRAWINGS.Parts.Feature,
  StateMachine: FIGURE_DRAWINGS.StateMachine.Feature,
  Flow: FIGURE_DRAWINGS.Flow.Feature,
  Steps: FIGURE_DRAWINGS.Steps.Feature,
  Sequence: FIGURE_DRAWINGS.Sequence.Feature,
  Quiz: FIGURE_DRAWINGS.Quiz.Feature,
  Flashcards: FIGURE_DRAWINGS.Flashcards.Feature,
  Compare: FIGURE_DRAWINGS.Compare.Feature,
  Timeline: FIGURE_DRAWINGS.Timeline.Feature,
  Plot: FIGURE_DRAWINGS.Plot.Feature,
};

/** Starts the download of a figure type's drawing, once. A failed download waits for Retry. */
export function preloadFigure(type: unknown) {
  if (isFigureType(type)) FIGURE_DRAWINGS[type].ensure();
}
