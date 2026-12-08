import { z } from "zod";
import { caption, type FigureDef, id, label, listed, optional, pick } from "./common";

// Sequence: messages between 2 or 3 actors, in order, with each side's state after a message (proto/figures/shapes.md
// 11, js/sequence.js), with the plan's corrections: a message's states are a list of {actor, state}, not an object,
// and every text has a cap.

const actors = "This sequence draws 2 or 3 actors.";
const messages = "A sequence has 1 to 12 messages.";

const stateList = z.array(z.object({ actor: id(), state: label(24) }), {
  error: (issue) => (issue.code === "invalid_type" && issue.input !== null && typeof issue.input === "object" && !Array.isArray(issue.input)
    ? 'states is a list such as [{"actor": "client", "state": "SYN-SENT"}], not an object.'
    : undefined),
}).max(3, { error: "A message gives at most 3 states." });

export const sequenceProps = z.object({
  title: optional(label()),
  actors: z.array(z.object({ id: id(), label: label(24), state: optional(label(24)) })).min(2, { error: actors }).max(3, { error: actors }),
  intro: optional(z.string().min(1).max(240)),
  messages: z.array(z.object({
    from: id(),
    to: id(),
    label: label(24),
    values: optional(z.string().min(1).max(60)),
    states: optional(stateList),
    say: optional(z.string().min(1).max(240)),
  })).min(1, { error: messages }).max(12, { error: messages }),
  caption: caption(),
});

type SequenceProps = z.infer<typeof sequenceProps>;

function check(props: SequenceProps, ctx: z.RefinementCtx) {
  const fail = (message: string, path: (string | number)[]) => ctx.addIssue({ code: "custom", message, path });
  const ids = new Set<string>();
  for (const [n, actor] of props.actors.entries()) {
    if (ids.has(actor.id)) fail(`Two actors share the id '${actor.id}'.`, ["actors", n, "id"]);
    ids.add(actor.id);
  }
  const known = (value: string, where: string, path: (string | number)[]) => {
    if (!ids.has(value)) fail(`${where} points at '${value}', which is not an actor. The actors are ${listed(ids)}.`, path);
  };
  for (const [n, message] of props.messages.entries()) {
    known(message.from, `Message ${n + 1}`, ["messages", n, "from"]);
    known(message.to, `Message ${n + 1}`, ["messages", n, "to"]);
    if (message.from === message.to) fail(`Message ${n + 1} goes from '${message.from}' to itself.`, ["messages", n, "to"]);
    const given = new Set<string>();
    for (const [s, state] of (message.states ?? []).entries()) {
      known(state.actor, `Message ${n + 1} states`, ["messages", n, "states", s, "actor"]);
      if (given.has(state.actor)) fail(`Message ${n + 1} gives '${state.actor}' two states.`, ["messages", n, "states", s, "actor"]);
      given.add(state.actor);
    }
  }
}

function publicProps(props: Record<string, unknown>) {
  const out = pick(props, ["title", "intro", "caption", "v"]);
  if (Array.isArray(props.actors)) out.actors = props.actors.map((actor: Record<string, unknown>) => pick(actor, ["id", "label", "state"]));
  if (Array.isArray(props.messages)) {
    out.messages = props.messages.map((message: Record<string, unknown>) => {
      const copy = pick(message, ["from", "to", "label", "values", "say"]);
      if (Array.isArray(message.states)) copy.states = message.states.map((state: Record<string, unknown>) => pick(state, ["actor", "state"]));
      else if (message.states === null) copy.states = null;
      return copy;
    });
  }
  return out;
}

export const sequence: FigureDef = {
  objects: [sequenceProps],
  schema: sequenceProps.superRefine(check) as z.ZodType<Record<string, unknown>>,
  noun: "diagram",
  artifactNouns: ["sequence diagram"],
  decision: "Use Sequence for messages between 2 or 3 actors in order, such as a handshake, with each side's state after a message.",
  examples: [
    { root: "ping", elements: { ping: { type: "Sequence", props: {
      title: "Ping", actors: [{ id: "a", label: "Client" }, { id: "b", label: "Server" }],
      messages: [{ from: "a", to: "b", label: "PING", say: "The client asks." }, { from: "b", to: "a", label: "PONG", say: "The server answers." }],
    }, children: [] } } },
  ],
  actions: () => ["outline", "copy-image"],
  PUBLIC_FIELDS: ["title", "actors", "intro", "messages", "caption"],
  publicProps,
};
