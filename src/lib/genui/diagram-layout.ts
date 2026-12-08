// Layout for the two graph diagrams, StateMachine and Flow: where each node sits, how each arrow runs, and where each
// transition's label goes. Pure: the caller measures text in the browser and passes the widths in through `measure`.
// A scaffold: the layout comes with the figures.

export type Point = readonly [number, number];
export type Box = { x: number; y: number; w: number; h: number };
export type Anchor = "start" | "middle" | "end";
export type LabelSpot = { x: number; y: number; anchor: Anchor };

/** The width of a text as drawn, in px, at a size and weight of the interface face. */
export type Measure = (text: string, size: number, weight: number) => number;

/** Which layout drew a figure: dagre's ranks and order under the prototype's rules, or the in-repo layered layout. */
export type LayoutEngine = "dagre" | "layered";

export type MachineInput = {
  initial: string;
  states: readonly { id: string; label: string; kind: "active" | "exit" | "done"; final: boolean }[];
  transitions: readonly { from: string; to: string; event: string }[];
};

export type MachineOptions = {
  /** The drawing's width. */
  width: number;
  /** Under 480 px: each lane state keeps to the right edge. */
  narrow: boolean;
  /** --fig-node-pad-x, --fig-node-gap and --fig-label-gap, in px. */
  padX: number;
  gap: number;
  labelGap: number;
  /** The drawn size of a state's name and of a transition's event, in px: 13 and 12 at the default text size. */
  nameSize: number;
  eventSize: number;
  measure: Measure;
};

export type MachineLayout = {
  engine: LayoutEngine;
  /** `row`: the main path across, the other states in a row under it. `column`: the main path down the left. */
  mode: "row" | "column";
  width: number;
  height: number;
  /** The main path from the initial state, in order. */
  main: string[];
  states: Record<string, Box>;
  /** One per transition, in the spec's order. A label with no free place is `null`: it is said on a pick instead. */
  transitions: { kind: "main" | "side"; points: Point[]; label: LabelSpot | null }[];
};

export function layoutMachine(_input: MachineInput, options: MachineOptions): MachineLayout {
  return { engine: "layered", mode: "row", width: options.width, height: 0, main: [], states: {}, transitions: [] };
}

export type FlowInput = {
  groups: readonly { id: string; label: string }[];
  nodes: readonly { id: string; label: string; group: string | null; count: number; icon: boolean }[];
  edges: readonly { from: string; to: string }[];
};

export type FlowOptions = {
  width: number;
  narrow: boolean;
  /** --fig-node-pad-x, --fig-node-pad-y and --fig-node-gap, in px. */
  padX: number;
  padY: number;
  gap: number;
  /** The drawn size of a node's name and of its count, in px: 12.5 and 12 at the default text size. */
  nameSize: number;
  countSize: number;
  measure: Measure;
};

export type FlowLayout = {
  engine: LayoutEngine;
  width: number;
  height: number;
  /** Every icon sits over its label: some label cannot sit beside its icon even on two lines. */
  stacked: boolean;
  /** The lane names sit above their bands (a narrow figure), not at their left. */
  namesAbove: boolean;
  lanes: (Box & { id: string })[];
  nodes: Record<string, Box & { row: number; lines: string[] }>;
  /** One per edge, in the spec's order. */
  edges: { points: Point[] }[];
};

export function layoutFlow(_input: FlowInput, options: FlowOptions): FlowLayout {
  return { engine: "layered", width: options.width, height: 0, stacked: false, namesAbove: options.narrow, lanes: [], nodes: {}, edges: [] };
}
