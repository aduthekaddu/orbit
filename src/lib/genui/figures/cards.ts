import { z } from "zod";
import type { FigureDef } from "./common";

// Flashcards: scaffold for slice 25c. The shape, its checks, its prompt line and its public copy come with the figure.

const props = z.looseObject({});

export const flashcards: FigureDef = {
  objects: [props],
  schema: props as z.ZodType<Record<string, unknown>>,
  noun: "deck",
  artifactNouns: [],
  decision: "",
  examples: [],
  actions: () => [],
  PUBLIC_FIELDS: [],
  publicProps: (input) => ({ v: input.v }),
};
