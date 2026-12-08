import { z } from "zod";
import type { FigureDef } from "./common";

// StateMachine: a scaffold. Its props, cross-field checks and prompt text come with the figure.

export const stateMachineProps = z.object({}).passthrough();

export const stateMachine: FigureDef = {
  objects: [stateMachineProps],
  schema: stateMachineProps as z.ZodType<Record<string, unknown>>,
  noun: "diagram",
  artifactNouns: [],
  decision: "",
  examples: [],
  actions: () => ["outline", "copy-image"],
  PUBLIC_FIELDS: ["title", "initial", "states", "transitions", "caption"],
  publicProps: () => ({}),
};
