import { z } from "zod";
import { quoted, shortName } from "../quote";

export { quoted };

/** A quiet text action on a figure's caption line. */
export type FigureAction = "expand" | "data" | "outline" | "all-steps" | "list" | "copy-image";

/** One figure component: its strict props, how the prompt offers it, and what a public share may copy of it. */
export type FigureDef = {
  /** The zod objects of each form, before cross-field checks, in the field order the model reads. */
  objects: readonly z.ZodObject[];
  /** The strict parse: the objects with every cross-field check, in the prototype's words. */
  schema: z.ZodType<Record<string, unknown>>;
  noun: string;
  /** What the artifact line tells the model not to draw as an artifact. */
  artifactNouns: readonly string[];
  /** One sentence for the prompt: when this figure helps. */
  decision: string;
  /** Small valid specs, `{ root, elements }`, for the tool's examples. */
  examples: readonly { root: string; elements: Record<string, unknown> }[];
  actions: (props: Record<string, unknown>) => readonly FigureAction[];
  /** The top-level props a public share copies. Equal to the keys of `objects`. */
  PUBLIC_FIELDS: readonly string[];
  /** The public copy of parsed props, built by naming fields, never by spreading. */
  publicProps: (props: Record<string, unknown>) => Record<string, unknown>;
};

/** Data cells, totals and annotation values: finite and at most 1e12 either side, so sums and scales stay exact. */
export const MAX_CELL = 1e12;
/** The smallest value a log axis draws, so its ends stay above 0 and its decades few (a double cannot halve 5e-324). */
export const MIN_LOG = 1e-12;

export const id = () => z.string().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/);
export const label = (max = 80) => z.string().min(1).max(max);
/** A field the shapes mark optional: left out or null, and read as left out. */
export const optional = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
export const amount = () => z.number().min(-MAX_CELL).max(MAX_CELL);
/**
 * A number the figure's own check holds to a whole one. The model reads it as an integer; a fraction still reaches that
 * check, whose message names the node or the step.
 */
export const whole = () => z.number().meta({ type: "integer" });
/** Text whose limit the advertised schema also states, where real models wrote past it in the strict parse (a verdict reason). */
export const told = (max: number) => z.string().min(1).max(max).meta({ advertiseMax: true });
export const cell = () => z.union([z.string().max(80), amount()]);
export const caption = () => optional(z.string().min(1).max(160));

export const format = () =>
  optional(z.object({
    kind: z.enum(["number", "currency", "percent"]),
    currency: optional(z.string().regex(/^[A-Z]{3}$/)),
    digits: optional(z.number().int().min(0).max(4)),
    compact: optional(z.boolean()),
  }));

export type Format = { kind: "number" | "currency" | "percent"; currency?: string | null; digits?: number | null; compact?: boolean | null };

/** The public copy of a format: its four fields, and nothing else. */
export function publicFormat(value: unknown) {
  if (!value || typeof value !== "object") return value === null ? null : undefined;
  const { kind, currency, digits, compact } = value as Format;
  return pick({ kind, currency, digits, compact }, ["kind", "currency", "digits", "compact"]);
}

/** Copies the listed keys of an object that hold a value, in the order listed. */
export function pick(source: Record<string, unknown>, keys: readonly string[]) {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (source[key] !== undefined) out[key] = source[key];
  return out;
}

/** A list of the given ids, as the prototype's messages print it. */
export const listed = (values: Iterable<unknown>) => [...values].map(shortName).join(", ");
