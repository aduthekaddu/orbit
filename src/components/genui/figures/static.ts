"use client";

import { ChartDrawing } from "./chart";
import type { DrawingMap } from "./index";
import { PartsDrawing } from "./parts";

/** The drawings in the page's own code, for a share page: it is not the chat route, and it renders on the server. */
export const STATIC_DRAWINGS: DrawingMap = { Chart: ChartDrawing, Parts: PartsDrawing };
