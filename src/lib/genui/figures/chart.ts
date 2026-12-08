import { z } from "zod";
import type { FigureDef } from "./common";

/** Scaffold: Chart accepts any props. */
export const chart: FigureDef = {
  objects: [],
  schema: z.object({}).passthrough(),
  noun: "chart",
  artifactNouns: [],
  decision: "",
  example: { root: "chart", elements: {} },
  actions: [],
  PUBLIC_FIELDS: [],
  publicProps: (props) => props,
};
