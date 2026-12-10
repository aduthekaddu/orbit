import { z } from "zod";
import { amount, caption, type FigureDef, id, label, listed, optional, pick, quoted } from "./common";

// Compare: options as columns and criteria as rows, a winner per row and a verdict (proto/figures/shapes.md 9,
// js/compare.js), with the plan's correction: a text cell is 1 to 80 characters.

const optionCount = "Compare takes 2 to 5 options.";
const criteriaCount = "Compare takes 1 to 12 criteria.";

export const compareProps = z.object({
  title: optional(label()),
  options: z.array(z.object({ id: id(), name: label(40) })).min(2, { error: optionCount }).max(5, { error: optionCount }),
  criteria: z.array(z.object({
    label: label(40),
    values: z.array(z.union([z.string().min(1).max(80), amount()])).max(5),
    best: optional(id()),
  })).min(1, { error: criteriaCount }).max(12, { error: criteriaCount }),
  verdict: optional(z.object({ option: id(), reason: z.string().min(1).max(200) })),
  caption: caption(),
});

type CompareProps = z.infer<typeof compareProps>;

function check(props: CompareProps, ctx: z.RefinementCtx) {
  const fail = (message: string, path: (string | number)[]) => ctx.addIssue({ code: "custom", message, path });
  const ids = new Set<string>();
  for (const [n, option] of props.options.entries()) {
    if (ids.has(option.id)) fail(`Two options share the id ${quoted(option.id)}.`, ["options", n, "id"]);
    ids.add(option.id);
  }
  const known = (value: string, where: string, path: (string | number)[]) => {
    if (!ids.has(value)) fail(`${where} points at ${quoted(value)}, which is not an option. The options are ${listed(ids)}.`, path);
  };
  for (const [n, criterion] of props.criteria.entries()) {
    if (Array.isArray(criterion.values) && criterion.values.length !== props.options.length) {
      fail(`${quoted(criterion.label)} has ${criterion.values.length} values; it needs one per option (${props.options.length}).`, ["criteria", n, "values"]);
    }
    if (criterion.best != null) known(criterion.best, quoted(criterion.label), ["criteria", n, "best"]);
  }
  if (props.verdict) known(props.verdict.option, "The verdict", ["verdict", "option"]);
}

function publicProps(props: Record<string, unknown>) {
  const out = pick(props, ["title", "caption", "v"]);
  if (Array.isArray(props.options)) out.options = props.options.map((option: Record<string, unknown>) => pick(option, ["id", "name"]));
  if (Array.isArray(props.criteria)) {
    out.criteria = props.criteria.map((criterion: Record<string, unknown>) => ({
      ...pick(criterion, ["label", "best"]),
      values: Array.isArray(criterion.values) ? criterion.values.map((value) => (typeof value === "number" || typeof value === "string" ? value : null)) : [],
    }));
  }
  if (props.verdict && typeof props.verdict === "object") out.verdict = pick(props.verdict as Record<string, unknown>, ["option", "reason"]);
  else if (props.verdict === null) out.verdict = null;
  return out;
}

export const compare: FigureDef = {
  objects: [compareProps],
  schema: compareProps.superRefine(check) as z.ZodType<Record<string, unknown>>,
  noun: "comparison",
  artifactNouns: ["comparison"],
  decision: "Use Compare for 2 to 5 options on up to 12 criteria; values hold one value per option, in option order; a verdict reason up to 200 characters.",
  examples: [
    { root: "m", elements: { m: { type: "Compare", props: { options: [{ id: "a", name: "A" }, { id: "b", name: "B" }], criteria: [{ label: "Price", values: ["$10", "$12"], best: "a" }], verdict: { option: "a", reason: "Cheaper." } }, children: [] } } },
  ],
  actions: () => [],
  PUBLIC_FIELDS: ["title", "options", "criteria", "verdict", "caption"],
  publicProps,
};
