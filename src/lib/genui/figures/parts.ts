import { z } from "zod";
import type { FigureDef } from "./common";

/** Scaffold: Parts accepts any props. */
export const parts: FigureDef = {
  objects: [],
  schema: z.object({}).passthrough(),
  noun: "figure",
  artifactNouns: [],
  decision: "",
  example: { root: "parts", elements: {} },
  actions: [],
  PUBLIC_FIELDS: [],
  publicProps: (props) => props,
};
