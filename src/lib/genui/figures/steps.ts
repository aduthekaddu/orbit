import { z } from "zod";
import type { FigureDef } from "./common";

// Steps: a scaffold. Its props, cross-field checks and prompt text come with the figure.

export const stepsProps = z.object({}).passthrough();

export const steps: FigureDef = {
  objects: [stepsProps],
  schema: stepsProps as z.ZodType<Record<string, unknown>>,
  noun: "lesson",
  artifactNouns: [],
  decision: "",
  examples: [],
  actions: () => ["all-steps"],
  PUBLIC_FIELDS: ["title", "cells", "steps", "caption"],
  publicProps: () => ({}),
};
