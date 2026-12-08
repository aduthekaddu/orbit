import { z } from "zod";
import { caption, type FigureDef, id, label, listed, optional, pick } from "./common";

// Flow: the parts of a system in lanes and the edges between them, with a path a request takes (proto/figures/shapes.md
// 5, js/flow.js), with the plan's corrections: an edge never joins a node to itself, and a detail has a cap.

const KINDS = ["client", "cdn", "balancer", "server", "worker", "cache", "database", "queue"] as const;
const nodes = "A flow needs 2 to 24 nodes.";

export const flowProps = z.object({
  title: optional(label()),
  groups: optional(z.array(z.object({ id: id(), label: label() })).max(4, { error: "A flow takes at most 4 lanes." })),
  nodes: z.array(z.object({
    id: id(),
    label: label(40),
    kind: optional(z.enum(KINDS, { error: "A node's kind is client, cdn, balancer, server, worker, cache, database or queue." })),
    group: optional(id()),
    count: optional(z.number()),
    detail: optional(z.string().min(1).max(200)),
  })).min(2, { error: nodes }).max(24, { error: nodes }),
  edges: z.array(z.object({ from: id(), to: id() })).max(60, { error: "A flow takes at most 60 edges." }),
  path: optional(z.object({
    label: optional(label()),
    nodes: z.array(id()).min(2, { error: "A path needs 2 or more nodes." }).max(24, { error: "A path has at most 24 stops." }),
    back: optional(z.boolean()),
  })),
  caption: caption(),
});

type FlowProps = z.infer<typeof flowProps>;

function check(props: FlowProps, ctx: z.RefinementCtx) {
  const fail = (message: string, path: (string | number)[]) => ctx.addIssue({ code: "custom", message, path });
  const lanes = new Set<string>();
  for (const [n, group] of (props.groups ?? []).entries()) {
    if (lanes.has(group.id)) fail(`Two lanes share the id '${group.id}'.`, ["groups", n, "id"]);
    lanes.add(group.id);
  }
  const ids = new Set<string>();
  for (const [n, node] of props.nodes.entries()) {
    if (ids.has(node.id)) fail(`Two nodes share the id '${node.id}'.`, ["nodes", n, "id"]);
    ids.add(node.id);
    if (node.group != null && !lanes.has(node.group)) fail(lanes.size ? `Node '${node.id}' points at '${node.group}', which is not a lane. The lanes are ${listed(lanes)}.` : `Node '${node.id}' points at lane '${node.group}', but the flow has no lanes.`, ["nodes", n, "group"]);
    if (node.count != null && !(Number.isInteger(node.count) && node.count >= 1 && node.count <= 9)) fail(`Node '${node.id}': count is 1 to 9.`, ["nodes", n, "count"]);
  }
  const known = (value: string, where: string, path: (string | number)[]) => {
    if (!ids.has(value)) fail(`${where} points at '${value}', which is not a node. The nodes are ${listed(ids)}.`, path);
    return ids.has(value);
  };
  for (const [n, edge] of props.edges.entries()) {
    known(edge.from, `Edge ${n + 1}`, ["edges", n, "from"]);
    known(edge.to, `Edge ${n + 1}`, ["edges", n, "to"]);
    if (edge.from === edge.to) fail(`Edge ${n + 1} goes from '${edge.from}' to itself.`, ["edges", n, "to"]);
  }
  const stops = props.path?.nodes ?? [];
  for (const [n, stop] of stops.entries()) {
    if (!known(stop, `Path stop ${n + 1}`, ["path", "nodes", n]) || n === 0) continue;
    const before = stops[n - 1];
    if (!props.edges.some((edge) => edge.from === before && edge.to === stop)) fail(`The path goes from '${before}' to '${stop}', but no edge joins them.`, ["path", "nodes", n]);
  }
}

function publicProps(props: Record<string, unknown>) {
  const out = pick(props, ["title", "caption", "v"]);
  if (Array.isArray(props.groups)) out.groups = props.groups.map((group: Record<string, unknown>) => pick(group, ["id", "label"]));
  else if (props.groups === null) out.groups = null;
  if (Array.isArray(props.nodes)) out.nodes = props.nodes.map((node: Record<string, unknown>) => pick(node, ["id", "label", "kind", "group", "count", "detail"]));
  if (Array.isArray(props.edges)) out.edges = props.edges.map((edge: Record<string, unknown>) => pick(edge, ["from", "to"]));
  if (props.path && typeof props.path === "object") {
    const path = props.path as Record<string, unknown>;
    out.path = { ...pick(path, ["label", "back"]), nodes: Array.isArray(path.nodes) ? path.nodes.map(String) : [] };
  } else if (props.path === null) out.path = null;
  return out;
}

export const flow: FigureDef = {
  objects: [flowProps],
  schema: flowProps.superRefine(check) as z.ZodType<Record<string, unknown>>,
  noun: "diagram",
  artifactNouns: ["flow diagram"],
  decision: "Use Flow for the parts of a system in up to 4 lanes, edges by node id, and a path whose every hop is an edge.",
  examples: [
    { root: "site", elements: { site: { type: "Flow", props: {
      title: "A site", groups: [{ id: "web", label: "Web" }],
      nodes: [{ id: "user", label: "Browser", kind: "client" }, { id: "app", label: "App server", kind: "server", group: "web" }, { id: "db", label: "Database", kind: "database", group: "web" }],
      edges: [{ from: "user", to: "app" }, { from: "app", to: "db" }], path: { nodes: ["user", "app", "db"], back: true },
    }, children: [] } } },
  ],
  actions: () => ["outline", "copy-image"],
  PUBLIC_FIELDS: ["title", "groups", "nodes", "edges", "path", "caption"],
  publicProps,
};
