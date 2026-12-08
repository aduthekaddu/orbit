import { z } from "zod";
import type { FigureDef } from "./common";

// Flow: a scaffold. Its props, cross-field checks and prompt text come with the figure.

export const flowProps = z.object({}).passthrough();

export const flow: FigureDef = {
  objects: [flowProps],
  schema: flowProps as z.ZodType<Record<string, unknown>>,
  noun: "diagram",
  artifactNouns: [],
  decision: "",
  examples: [],
  actions: () => ["outline", "copy-image"],
  PUBLIC_FIELDS: ["title", "groups", "nodes", "edges", "path", "caption"],
  publicProps: () => ({}),
};
