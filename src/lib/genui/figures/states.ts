import { z } from "zod";
import { caption, type FigureDef, id, label, listed, optional, pick } from "./common";

// StateMachine: the states something moves through and the events that move it (proto/figures/shapes.md 4,
// js/states.js), with the plan's correction: a transition never goes from a state to itself, since the layout draws
// no loop.

const KINDS = ["active", "exit", "done"] as const;
const states = "A state machine needs 2 to 30 states.";
const transitions = "A state machine needs 1 to 60 transitions.";

export const stateMachineProps = z.object({
  title: optional(label()),
  initial: id(),
  states: z.array(z.object({
    id: id(),
    label: label(),
    kind: optional(z.enum(KINDS, { error: "A state's kind is active, exit or done." })),
    final: optional(z.boolean()),
  })).min(2, { error: states }).max(30, { error: states }),
  transitions: z.array(z.object({ from: id(), to: id(), event: label() })).min(1, { error: transitions }).max(60, { error: transitions }),
  caption: caption(),
});

type MachineProps = z.infer<typeof stateMachineProps>;

function check(props: MachineProps, ctx: z.RefinementCtx) {
  const fail = (message: string, path: (string | number)[]) => ctx.addIssue({ code: "custom", message, path });
  const ids = new Set<string>();
  for (const [n, state] of props.states.entries()) {
    if (ids.has(state.id)) fail(`Two states share the id '${state.id}'.`, ["states", n, "id"]);
    ids.add(state.id);
  }
  const known = (value: string, where: string, path: (string | number)[]) => {
    if (!ids.has(value)) fail(`${where} points at '${value}', which is not a state. The states are ${listed(ids)}.`, path);
  };
  known(props.initial, "initial", ["initial"]);
  for (const [n, t] of props.transitions.entries()) {
    known(t.from, `Transition ${n + 1}`, ["transitions", n, "from"]);
    known(t.to, `Transition ${n + 1}`, ["transitions", n, "to"]);
    if (t.from === t.to) fail(`Transition ${n + 1} goes from '${t.from}' to itself.`, ["transitions", n, "to"]);
  }
}

function publicProps(props: Record<string, unknown>) {
  const out = pick(props, ["title", "initial", "caption", "v"]);
  if (Array.isArray(props.states)) out.states = props.states.map((state: Record<string, unknown>) => pick(state, ["id", "label", "kind", "final"]));
  if (Array.isArray(props.transitions)) out.transitions = props.transitions.map((t: Record<string, unknown>) => pick(t, ["from", "to", "event"]));
  return out;
}

export const stateMachine: FigureDef = {
  objects: [stateMachineProps],
  schema: stateMachineProps.superRefine(check) as z.ZodType<Record<string, unknown>>,
  noun: "diagram",
  artifactNouns: ["state machine"],
  decision: "Use StateMachine for states and the events between them, such as an order's life; kind exit is a way out, done a good end.",
  examples: [
    { root: "door", elements: { door: { type: "StateMachine", props: {
      title: "A door", initial: "closed",
      states: [{ id: "closed", label: "Closed" }, { id: "open", label: "Open" }],
      transitions: [{ from: "closed", to: "open", event: "open" }, { from: "open", to: "closed", event: "close" }],
    }, children: [] } } },
  ],
  actions: () => ["outline", "copy-image"],
  PUBLIC_FIELDS: ["title", "initial", "states", "transitions", "caption"],
  publicProps,
};
