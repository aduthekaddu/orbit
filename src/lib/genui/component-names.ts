/**
 * The names `render_ui` accepts, with no zod, so admission and the browser's lazy figure map can read them without the
 * schemas. `catalog.ts` registers exactly these names (`catalog.test.ts`).
 */
export const FIGURE_TYPES = ["Chart", "Parts", "StateMachine", "Flow", "Steps", "Sequence", "Quiz", "Flashcards", "Compare", "Timeline", "Plot"] as const;
export type FigureType = (typeof FIGURE_TYPES)[number];

/** The original eight. Stored replies hold them, so they stay accepted and drawn, with no version. */
export const OLD_TYPES = ["Card", "Metric", "KeyValue", "Table", "List", "Text", "Callout", "Button"] as const;
export type OldType = (typeof OLD_TYPES)[number];

export const COMPONENT_TYPES: readonly string[] = [...FIGURE_TYPES, ...OLD_TYPES];

export function isFigureType(type: unknown): type is FigureType {
  return typeof type === "string" && (FIGURE_TYPES as readonly string[]).includes(type);
}

/** What the refused line calls a figure: "Could not draw this chart." An old component or an unknown type is a view. */
const NOUNS: Record<FigureType, string> = { Chart: "chart", Parts: "figure", StateMachine: "diagram", Flow: "diagram", Steps: "lesson", Sequence: "diagram", Quiz: "quiz", Flashcards: "deck", Compare: "comparison", Timeline: "timeline", Plot: "plot" };

export function nounFor(type: unknown): string {
  return isFigureType(type) ? NOUNS[type] : "view";
}
