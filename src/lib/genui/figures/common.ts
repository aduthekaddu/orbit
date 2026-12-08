import { z } from "zod";

/** A quiet text action on a figure's caption line. */
export type FigureAction = "expand" | "data" | "copy-image";

/** One figure component: its strict props, how the prompt offers it, and what a public share may copy of it. */
export type FigureDef = {
  /** The zod objects of each form, before cross-field checks, in the field order the model reads. */
  objects: readonly z.ZodObject[];
  /** The strict parse: the objects with every cross-field check. */
  schema: z.ZodType;
  noun: string;
  /** What the artifact line tells the model not to draw as an artifact. */
  artifactNouns: readonly string[];
  /** One sentence for the prompt: when this figure helps. */
  decision: string;
  /** A small valid spec, `{ root, elements }`, for the tool's examples. */
  example: { root: string; elements: Record<string, unknown> };
  actions: readonly FigureAction[];
  /** The top-level props a public share copies. Equal to the keys of `objects`. */
  PUBLIC_FIELDS: readonly string[];
  /** The public copy of parsed props, built by naming fields, never by spreading. */
  publicProps: (props: Record<string, unknown>) => Record<string, unknown>;
};
