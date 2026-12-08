import { z } from "zod";
import { caption, type FigureDef, label, optional, pick } from "./common";
import { cellText } from "./steps-cells";

// Steps: a lesson over a row of cells, one step at a time (proto/figures/shapes.md 6, js/steps.js), with the plan's
// correction: pointers are a list of {name, at}, not an object, so the schema the model reads can bound them. A number
// cell is held to 6 characters as a string cell is, so it fits its cell.

const cellCount = "A lesson array has 2 to 16 cells.";
const stepCount = "A lesson has 2 to 12 steps.";

/** The prototype's `{ "low": 0 }` names the list form in its refusal, so a retry can use it. */
const pointerList = z.array(z.object({ name: z.string().min(1).max(8), at: z.number() }), {
  error: (issue) => (issue.code === "invalid_type" && issue.input !== null && typeof issue.input === "object" && !Array.isArray(issue.input)
    ? 'pointers is a list such as [{"name": "low", "at": 0}], not an object.'
    : undefined),
}).max(4, { error: "A step has at most 4 pointers." });

export const stepsProps = z.object({
  title: optional(label()),
  cells: z.array(z.union([z.number(), z.string()])).min(2, { error: cellCount }).max(16, { error: cellCount }),
  steps: z.array(z.object({
    text: z.string().min(1).max(240),
    pointers: optional(pointerList),
    window: optional(z.tuple([z.number(), z.number()])),
    compare: optional(z.boolean()),
    found: optional(z.number()),
  })).min(2, { error: stepCount }).max(12, { error: stepCount }),
  caption: caption(),
});

type StepsProps = z.infer<typeof stepsProps>;


function check(props: StepsProps, ctx: z.RefinementCtx) {
  const fail = (message: string, path: (string | number)[]) => ctx.addIssue({ code: "custom", message, path });
  for (const [i, cell] of props.cells.entries()) {
    const text = cellText(cell);
    if (text.length < 1 || text.length > 6) fail("Each cell is a number or up to 6 characters.", ["cells", i]);
  }
  const n = props.cells.length;
  const inRange = (value: number) => Number.isInteger(value) && value >= 0 && value < n;
  for (const [k, step] of props.steps.entries()) {
    const names = new Set<string>();
    for (const [p, pointer] of (step.pointers ?? []).entries()) {
      if (!inRange(pointer.at)) fail(`Step ${k + 1}: pointer '${pointer.name}' must point at a cell from 0 to ${n - 1}.`, ["steps", k, "pointers", p, "at"]);
      if (names.has(pointer.name)) fail(`Step ${k + 1}: two pointers are named '${pointer.name}'.`, ["steps", k, "pointers", p, "name"]);
      names.add(pointer.name);
    }
    if (step.window && !(inRange(step.window[0]) && inRange(step.window[1]) && step.window[0] <= step.window[1])) fail(`Step ${k + 1}: the window must be two cell indexes, low first.`, ["steps", k, "window"]);
    if (step.found != null && !inRange(step.found)) fail(`Step ${k + 1}: found must be a cell index.`, ["steps", k, "found"]);
  }
}

function publicProps(props: Record<string, unknown>) {
  const out = pick(props, ["title", "caption", "v"]);
  if (Array.isArray(props.cells)) out.cells = props.cells.map((cell) => (typeof cell === "number" || typeof cell === "string" ? cell : null));
  if (Array.isArray(props.steps)) {
    out.steps = props.steps.map((step: Record<string, unknown>) => {
      const copy = pick(step, ["text", "compare", "found"]);
      if (Array.isArray(step.pointers)) copy.pointers = step.pointers.map((pointer: Record<string, unknown>) => pick(pointer, ["name", "at"]));
      else if (step.pointers === null) copy.pointers = null;
      if (Array.isArray(step.window)) copy.window = step.window.map(Number);
      else if (step.window === null) copy.window = null;
      return copy;
    });
  }
  return out;
}

export const steps: FigureDef = {
  objects: [stepsProps],
  schema: stepsProps.superRefine(check) as z.ZodType<Record<string, unknown>>,
  noun: "lesson",
  artifactNouns: ["step-by-step lesson"],
  decision: "Use Steps to show an algorithm on up to 16 values step by step; pointers name cell indexes from 0.",
  examples: [
    { root: "search", elements: { search: { type: "Steps", props: {
      title: "Find 7", cells: [3, 7, 9],
      steps: [{ text: "Index 0 holds 3, not 7.", pointers: [{ name: "i", at: 0 }], compare: true }, { text: "Index 1 holds 7: found.", pointers: [{ name: "i", at: 1 }], compare: true, found: 1 }],
    }, children: [] } } },
  ],
  actions: () => ["all-steps"],
  PUBLIC_FIELDS: ["title", "cells", "steps", "caption"],
  publicProps,
};
