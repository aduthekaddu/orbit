type FigureSpec = { root: string; elements: Record<string, { type: string; props: Record<string, unknown>; children: string[] }> };
export const FIGURE_FIXTURES: Record<"line" | "bar" | "parts" | "states" | "flow" | "steps" | "sequence" | "invalid", FigureSpec>;
export const STRESS_FIXTURES: Record<string, FigureSpec>;
export function figureArgs(scenario: string): string | null;
export function headEnd(args: string): number;
export function figurePacing(scenario: string, args: string): { step: number; every: number; pauses: { at: number; ms: number }[]; cutAt?: number };
export const BELOW_TEXT: string;
export const HOSTILE: string[];
export const BELOW_SECOND: FigureSpec;
