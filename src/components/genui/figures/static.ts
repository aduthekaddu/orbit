"use client";

import { CardsDrawing } from "./cards";
import { ChartDrawing } from "./chart";
import { CompareDrawing } from "./compare";
import { FlowDrawing } from "./flow";
import type { DrawingMap } from "./index";
import { PartsDrawing } from "./parts";
import { PlotDrawing } from "./plot";
import { QuizDrawing } from "./quiz";
import { SequenceDrawing } from "./sequence";
import { StateMachineDrawing } from "./state-machine";
import { StepsDrawing } from "./steps";
import { TimelineDrawing } from "./timeline";

/** The drawings in the page's own code, for a share page: it is not the chat route, and it renders on the server. */
export const STATIC_DRAWINGS: DrawingMap = {
  Chart: ChartDrawing, Parts: PartsDrawing, StateMachine: StateMachineDrawing, Flow: FlowDrawing, Steps: StepsDrawing, Sequence: SequenceDrawing,
  Quiz: QuizDrawing, Flashcards: CardsDrawing, Compare: CompareDrawing, Timeline: TimelineDrawing, Plot: PlotDrawing,
};
