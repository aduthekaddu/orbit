// The typed events a figure raises (docs/slices/25.md, "Answer events"). Slice 39 owns sending them into the
// conversation; in this slice a figure runs locally, and the registry passes no handler. Browser-safe: no zod.

/** Steps: one event per arrival at the last step, by Next, Autoplay, End or an arrow key. */
export type FigureAnswer = { kind: "steps"; completed: number; total: number };

export type FigureAnswerHandler = (answer: FigureAnswer) => void;
