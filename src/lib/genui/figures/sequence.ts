import { z } from "zod";
import type { FigureDef } from "./common";

// Sequence: a scaffold. Its props, cross-field checks and prompt text come with the figure.

export const sequenceProps = z.object({}).passthrough();

export const sequence: FigureDef = {
  objects: [sequenceProps],
  schema: sequenceProps as z.ZodType<Record<string, unknown>>,
  noun: "diagram",
  artifactNouns: [],
  decision: "",
  examples: [],
  actions: () => ["outline", "copy-image"],
  PUBLIC_FIELDS: ["title", "actors", "intro", "messages", "caption"],
  publicProps: () => ({}),
};
