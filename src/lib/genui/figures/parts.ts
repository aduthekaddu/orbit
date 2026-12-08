import { z } from "zod";
import { slackCents, toCents } from "../parts-math";
import { caption, type FigureDef, format, id, label, listed, MAX_CELL, optional, pick, publicFormat, quoted } from "./common";

// Parts: one total split into 2 to 12 parts, drawn as one bar, largest first. The shape, limits and messages are the
// prototype's (proto/figures/shapes.md, js/parts.js), with every number finite and bounded.

export const partsProps = z.object({
  title: optional(label()),
  format: format(),
  total: optional(z.number().gt(0, { error: "The total must be a number above 0." }).max(MAX_CELL)),
  groups: optional(z.array(z.object({ id: id(), label: label() })).max(4, { error: "Parts takes at most 4 groups." })),
  items: z.array(z.object({ label: label(), value: z.number().min(0).max(MAX_CELL), group: optional(id()) }))
    .min(2, { error: "Parts needs 2 to 12 items." })
    .max(12, { error: "Parts needs 2 to 12 items." }),
  caption: caption(),
});

export type PartsProps = z.infer<typeof partsProps>;

function check(props: PartsProps, ctx: z.RefinementCtx) {
  const fail = (message: string, path: (string | number)[]) => ctx.addIssue({ code: "custom", message, path });
  const groups = props.groups ?? [];
  const ids = new Set<string>();
  for (const group of groups) {
    if (ids.has(group.id)) fail(`Two groups share the id ${quoted(group.id)}.`, ["groups"]);
    ids.add(group.id);
  }
  for (const [n, item] of props.items.entries()) {
    if (item.group != null && !ids.has(item.group)) fail(`${quoted(item.label)} points at ${quoted(item.group)}, which is not a group. The groups are ${listed(ids)}.`, ["items", n, "group"]);
  }
  const sum = props.items.reduce((total, item) => total + toCents(item.value), 0);
  if (props.total == null) {
    if (sum === 0) fail("The parts add up to 0; the total must be a number above 0.", ["items"]);
    return;
  }
  const total = toCents(props.total);
  if (total < 1) fail("The total must be at least 0.01.", ["total"]);
  else if (sum > total + slackCents(total)) fail(`The parts add up to ${sum / 100}, more than the total of ${props.total}.`, ["total"]);
}

function publicProps(props: Record<string, unknown>) {
  const out = pick(props, ["title", "total", "caption", "v"]);
  if (props.format !== undefined) out.format = publicFormat(props.format);
  if (Array.isArray(props.groups)) out.groups = props.groups.map((group: { id: string; label: string }) => ({ id: group.id, label: group.label }));
  else if (props.groups === null) out.groups = null;
  if (Array.isArray(props.items)) out.items = props.items.map((item: Record<string, unknown>) => pick(item, ["label", "value", "group"]));
  return out;
}

export const parts: FigureDef = {
  objects: [partsProps],
  schema: partsProps.superRefine(check) as z.ZodType<Record<string, unknown>>,
  noun: "figure",
  artifactNouns: ["part-of-whole figure"],
  decision: "Use Parts for how one total splits into 2 to 12 parts, such as a budget.",
  examples: [
    { root: "budget", elements: { budget: { type: "Parts", props: {
      title: "Monthly budget", format: { kind: "currency", currency: "USD" }, total: 2000,
      items: [{ label: "Rent", value: 900 }, { label: "Food", value: 400 }, { label: "Savings", value: 300 }],
    }, children: [] } } },
  ],
  actions: () => ["data", "copy-image"],
  PUBLIC_FIELDS: ["title", "format", "total", "groups", "items", "caption"],
  publicProps,
};
