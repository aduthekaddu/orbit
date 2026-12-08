import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { layoutFlow, layoutMachine, type Box, type FlowInput, type MachineInput, type Measure, type Point } from "./diagram-layout";

// The layout gate (docs/slices/25.md, 25b): on the prototype's state machine and flow at 880 px, every node sits within
// 16 px (half a state's height) of where the prototype puts it, in the same row or lane and the same order. The
// prototype's numbers and the width of each text in its face come from scripts/parity/extract-figures.mjs.
const PROTO = JSON.parse(readFileSync(".agents/skills/verify-orbit/data/prototype-figures.json", "utf8"));
const GATE = PROTO.views["1440-dark"].layout as {
  width: number;
  states: { nodes: (Box & { id: string })[] };
  flow: { nodes: (Box & { id: string })[]; lanes: Box[] };
  widths: { text: string; size: number; weight: number; width: number }[];
};
const TOLERANCE = 16;

const widths = new Map(GATE.widths.map((entry) => [`${entry.weight} ${entry.size} ${entry.text}`, entry.width]));
/** The prototype's widths for its own texts; an even, wide estimate for texts it never drew. */
const measure: Measure = (text, size, weight) => widths.get(`${weight} ${size} ${text}`) ?? text.length * size * 0.6;

const read = (file: string) => JSON.parse(readFileSync(`scripts/qa/fixtures/figures/${file}`, "utf8"));
const propsOf = (file: string) => {
  const spec = read(file);
  return spec.elements[spec.root].props;
};

/** The gallery's fixture of a graph figure, then every stress fixture of the same type. */
function graphFiles(type: "StateMachine" | "Flow") {
  const stress = readdirSync("scripts/qa/fixtures/figures/stress").filter((file) => file.endsWith(".json")).map((file) => `stress/${file}`);
  return [type === "Flow" ? "05-flow.json" : "04-states.json", ...stress.filter((file) => {
    const spec = read(file);
    return spec.elements[spec.root].type === type;
  })];
}

function machineInput(file: string): MachineInput {
  const props = propsOf(file);
  return {
    initial: props.initial,
    states: props.states.map((state: { id: string; label: string; kind?: string; final?: boolean }) => ({ id: state.id, label: state.label, kind: state.kind ?? "active", final: Boolean(state.final) })),
    transitions: props.transitions,
  };
}

function flowInput(file: string): FlowInput {
  const props = propsOf(file);
  return {
    groups: props.groups ?? [],
    nodes: props.nodes.map((node: { id: string; label: string; group?: string; count?: number; kind?: string }) => ({ id: node.id, label: node.label, group: node.group ?? null, count: node.count ?? 1, icon: Boolean(node.kind) })),
    edges: props.edges,
  };
}

// The drawings' sizes at a root text size (16 px is the default, 20 px the xl setting).
const machineOptions = (width: number, root = 16) => ({ width, narrow: width < 480, padX: 0.75 * root, gap: 1.5 * root, labelGap: 0.75 * root, nameSize: Math.max(12, 0.8125 * root), eventSize: Math.max(12, 0.75 * root), measure });
const flowOptions = (width: number, root = 16) => ({ width, narrow: width < 480, padX: 0.75 * root, padY: 0.5 * root, gap: 1.5 * root, nameSize: Math.max(12, 0.78125 * root), countSize: Math.max(12, 0.75 * root), measure });

const center = (box: Box) => [box.x + box.w / 2, box.y + box.h / 2] as const;
const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The nodes grouped into rows by their top, each row ordered left to right. */
function rows(nodes: (Box & { id: string })[]) {
  const byTop = new Map<number, (Box & { id: string })[]>();
  for (const node of nodes) {
    const top = Math.round(node.y);
    byTop.set(top, [...(byTop.get(top) ?? []), node]);
  }
  return [...byTop.entries()].sort((a, b) => a[0] - b[0]).map(([, row]) => row.sort((a, b) => a.x - b.x).map((node) => node.id));
}

function assertNear(app: Record<string, Box>, prototype: (Box & { id: string })[]) {
  assert.equal(Object.keys(app).length, prototype.length, `expected ${prototype.length} nodes, got ${Object.keys(app).length}`);
  for (const node of prototype) {
    const placed = app[node.id];
    const [px, py] = center(node);
    const [ax, ay] = placed ? center(placed) : [0, 0];
    const distance = Math.hypot(ax - px, ay - py);
    assert.ok(distance <= TOLERANCE, `expected node '${node.id}' at (${Math.round(px)}, ${Math.round(py)}) ±${TOLERANCE}, got (${Math.round(ax)}, ${Math.round(ay)})`);
  }
}

function assertOrthogonal(routes: { points: Point[] }[], count: number, drawing: { width: number; height: number }) {
  assert.equal(routes.length, count, `expected ${count} routes, got ${routes.length}`);
  for (const [n, route] of routes.entries()) {
    assert.ok(route.points.length >= 2, `route ${n + 1} has ${route.points.length} points`);
    for (const [x, y] of route.points) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= drawing.width && y >= 0 && y <= drawing.height, `route ${n + 1} has the point (${x}, ${y}), off the ${drawing.width} x ${drawing.height} drawing`);
    }
    for (let i = 1; i < route.points.length; i++) {
      const [x1, y1] = route.points[i - 1];
      const [x2, y2] = route.points[i];
      assert.ok(Math.abs(x1 - x2) < 0.01 || Math.abs(y1 - y2) < 0.01, `route ${n + 1} runs at a slant from (${x1}, ${y1}) to (${x2}, ${y2})`);
    }
  }
}

function assertApart(nodes: Record<string, Box>, what: string, width: number, count: number) {
  const list = Object.entries(nodes);
  assert.equal(list.length, count, `${what}: ${list.length} of ${count} placed`);
  for (const [id, box] of list) {
    assert.ok(Number.isFinite(box.x) && Number.isFinite(box.y) && box.w > 0 && box.h > 0, `${what}: '${id}' is not placed`);
    assert.ok(box.x >= -0.5 && box.x + box.w <= width + 0.5, `${what}: '${id}' runs off the drawing (${box.x} to ${box.x + box.w} of ${width})`);
  }
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) assert.ok(!overlaps(list[i][1], list[j][1]), `${what}: '${list[i][0]}' and '${list[j][0]}' overlap`);
  }
}

/** How far a point is from the outline of a box grown by `grow` px on every side. */
function offBorder([x, y]: Point, box: Box, grow: number) {
  const x0 = box.x - grow;
  const x1 = box.x + box.w + grow;
  const y0 = box.y - grow;
  const y1 = box.y + box.h + grow;
  if (x >= x0 && x <= x1 && y >= y0 && y <= y1) return Math.min(x - x0, x1 - x, y - y0, y1 - y);
  return Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(y0 - y, 0, y - y1));
}

/** A route ends 1 px short of its target, where its arrowhead's tip meets the border. */
const ARROW_GAP = 1;

/** Every point of every route inside the drawing; each route leaves its source on the border and reaches its target. */
function assertEnds(boxes: Record<string, Box>, routes: { points: Point[] }[], ends: readonly { from: string; to: string }[], drawing: { width: number; height: number }, what: string) {
  for (const [n, route] of routes.entries()) {
    for (const [x, y] of route.points) {
      assert.ok(x >= 0 && x <= drawing.width && y >= 0 && y <= drawing.height, `${what}: route ${n + 1} runs off the ${drawing.width} x ${drawing.height} drawing at (${x}, ${y})`);
    }
    const { from, to } = ends[n];
    const first = route.points[0];
    const last = route.points[route.points.length - 1];
    const leaves = offBorder(first, boxes[from], 0);
    const reaches = offBorder(last, boxes[to], ARROW_GAP);
    assert.ok(leaves <= 0.5, `${what}: route ${n + 1} leaves '${from}' ${leaves.toFixed(1)} px off its border, at (${first.join(", ")})`);
    assert.ok(reaches <= 0.5, `${what}: route ${n + 1} reaches '${to}' ${reaches.toFixed(1)} px off its border, at (${last.join(", ")})`);
  }
}

/** The first two routes that run along the same line for more than half a pixel, or null. */
function sharedLine(routes: { points: Point[] }[]) {
  const runs = routes.flatMap((route, n) => route.points.slice(1).map((end, i) => ({ n, a: route.points[i], b: end })));
  for (let i = 0; i < runs.length; i++) {
    for (let j = i + 1; j < runs.length; j++) {
      const p = runs[i];
      const q = runs[j];
      if (p.n === q.n) continue;
      const across = Math.abs(p.a[1] - p.b[1]) < 0.5 && Math.abs(q.a[1] - q.b[1]) < 0.5 && Math.abs(p.a[1] - q.a[1]) < 0.5;
      const down = Math.abs(p.a[0] - p.b[0]) < 0.5 && Math.abs(q.a[0] - q.b[0]) < 0.5 && Math.abs(p.a[0] - q.a[0]) < 0.5;
      if (!across && !down) continue;
      const along = (point: Point) => (across ? point[0] : point[1]);
      const overlap = Math.min(Math.max(along(p.a), along(p.b)), Math.max(along(q.a), along(q.b))) - Math.max(Math.min(along(p.a), along(p.b)), Math.min(along(q.a), along(q.b)));
      if (overlap > 0.5) return `routes ${p.n + 1} and ${q.n + 1} both run along ${across ? `y = ${p.a[1]}` : `x = ${p.a[0]}`} for ${overlap.toFixed(1)} px`;
    }
  }
  return null;
}

test("layout gate: the prototype's state machine at 880 px, every state within 16 px of the prototype", () => {
  const layout = layoutMachine(machineInput("04-states.json"), machineOptions(GATE.width));
  assertNear(layout.states, GATE.states.nodes);
});

test("layout gate: the main path runs on one row in order, the exits in the row under it, each row in the prototype's order", () => {
  const layout = layoutMachine(machineInput("04-states.json"), machineOptions(GATE.width));
  assert.equal(layout.mode, "row");
  assert.deepEqual(layout.main, ["cart", "awaiting", "paid", "fulfilling", "shipped", "delivered", "completed"]);
  const placed = Object.entries(layout.states).map(([id, box]) => ({ id, ...box }));
  assert.deepEqual(rows(placed), rows(GATE.states.nodes));
});

test("layout gate: the prototype's flow at 880 px, every node within 16 px of the prototype, in its lane and order", () => {
  const layout = layoutFlow(flowInput("05-flow.json"), flowOptions(GATE.width));
  assertNear(layout.nodes, GATE.flow.nodes);
  const placed = Object.entries(layout.nodes).map(([id, box]) => ({ id, ...box }));
  assert.deepEqual(rows(placed), rows(GATE.flow.nodes));
  assert.equal(layout.lanes.length, GATE.flow.lanes.length, `expected ${GATE.flow.lanes.length} lanes`);
  for (const [k, lane] of GATE.flow.lanes.entries()) {
    assert.ok(Math.abs(layout.lanes[k].y - lane.y) <= TOLERANCE && Math.abs(layout.lanes[k].h - lane.h) <= TOLERANCE, `lane ${k + 1} at ${layout.lanes[k].y}, height ${layout.lanes[k].h}; the prototype's at ${lane.y}, height ${lane.h}`);
  }
});

test("every arrow runs across or down inside the drawing, never at a slant", () => {
  for (const [file, width, count] of [["04-states.json", 880, 11], ["04-states.json", 360, 11], ["stress/states-30.json", 480, 60]] as const) {
    const layout = layoutMachine(machineInput(file), machineOptions(width));
    assertOrthogonal(layout.transitions, count, layout);
  }
  for (const width of [880, 360]) {
    const layout = layoutFlow(flowInput("05-flow.json"), flowOptions(width));
    assertOrthogonal(layout.edges, 7, layout);
  }
});

test("the same input lays out the same way", () => {
  for (const width of [880, 560, 300]) {
    assert.equal(Object.keys(layoutMachine(machineInput("04-states.json"), machineOptions(width)).states).length, 11, `no layout at ${width}`);
    assert.deepEqual(layoutMachine(machineInput("04-states.json"), machineOptions(width)), layoutMachine(machineInput("04-states.json"), machineOptions(width)));
    assert.deepEqual(layoutFlow(flowInput("05-flow.json"), flowOptions(width)), layoutFlow(flowInput("05-flow.json"), flowOptions(width)));
  }
});

test("too narrow for the main path's row, the main path runs down the left", () => {
  const layout = layoutMachine(machineInput("04-states.json"), machineOptions(840));
  assert.equal(layout.mode, "column");
  const xs = layout.main.map((id) => layout.states[id].x);
  assert.equal(new Set(xs).size, 1, `the main path's left edges: ${xs.join(", ")}`);
  const ys = layout.main.map((id) => layout.states[id].y);
  assert.deepEqual(ys, [...ys].sort((a, b) => a - b), "the main path runs down in order");
});

test("thirty states and sixty transitions lay out in under 50 ms, every state placed and none overlapping", () => {
  const input = machineInput("stress/states-30.json");
  let fastest = Infinity;
  for (let run = 0; run < 5; run++) {
    const started = performance.now();
    layoutMachine(input, machineOptions(880));
    fastest = Math.min(fastest, performance.now() - started);
  }
  assert.ok(fastest < 50, `took ${fastest.toFixed(1)} ms`);
  for (const width of [880, 480, 280]) assertApart(layoutMachine(input, machineOptions(width)).states, `30 states at ${width}`, width, 30);
});

test("a flow of twenty-four nodes in four lanes lays out in under 50 ms, every node placed and none overlapping", () => {
  const input = flowInput("stress/flow-24.json");
  let fastest = Infinity;
  for (let run = 0; run < 5; run++) {
    const started = performance.now();
    layoutFlow(input, flowOptions(880));
    fastest = Math.min(fastest, performance.now() - started);
  }
  assert.ok(fastest < 50, `took ${fastest.toFixed(1)} ms`);
  for (const width of [880, 480, 280]) assertApart(layoutFlow(input, flowOptions(width)).nodes, `24 nodes at ${width}`, width, 24);
});

test("cyclic, unreachable and disconnected graphs lay out with every node placed, inside the drawing and none overlapping", () => {
  for (const root of [16, 20]) {
    for (const width of [880, 640, 520, 480, 360, 280]) {
      const where = `${width} with a ${root} px root`;
      for (const file of ["stress/states-cycle.json", "stress/states-unreachable.json", "stress/states-long-labels.json", "04-states.json"]) {
        const input = machineInput(file);
        const layout = layoutMachine(input, machineOptions(width, root));
        assert.equal(Object.keys(layout.states).length, input.states.length, `${file} at ${where}: ${Object.keys(layout.states).length} of ${input.states.length} states placed`);
        assertApart(layout.states, `${file} at ${where}`, width, input.states.length);
        assert.equal(layout.transitions.length, input.transitions.length, `${file} at ${where}: a route for each transition`);
      }
      for (const file of ["stress/flow-disconnected.json", "stress/flow-long-labels.json", "05-flow.json"]) {
        const input = flowInput(file);
        const layout = layoutFlow(input, flowOptions(width, root));
        assert.equal(Object.keys(layout.nodes).length, input.nodes.length, `${file} at ${where}: ${Object.keys(layout.nodes).length} of ${input.nodes.length} nodes placed`);
        assertApart(layout.nodes, `${file} at ${where}`, width, input.nodes.length);
        assert.equal(layout.edges.length, input.edges.length, `${file} at ${where}: a route for each edge`);
      }
    }
  }
});

test("a transition's label sits clear of every state and of every other label", () => {
  for (const width of [880, 560, 360, 280]) {
    for (const file of ["04-states.json", "stress/states-cycle.json", "stress/states-30.json"]) {
      const input = machineInput(file);
      const layout = layoutMachine(input, machineOptions(width));
      const boxes = layout.transitions.flatMap((route, n) => {
        if (!route.label) return [];
        const w = measure(input.transitions[n].event, 12, 450);
        const x = route.label.anchor === "end" ? route.label.x - w : route.label.anchor === "middle" ? route.label.x - w / 2 : route.label.x;
        return [{ n, box: { x, y: route.label.y - 10, w, h: 13 } }];
      });
      assert.ok(boxes.length > 0 || input.transitions.length === 0, `${file} at ${width}: no label placed`);
      for (const { n, box } of boxes) {
        for (const [id, state] of Object.entries(layout.states)) assert.ok(!overlaps(box, state), `${file} at ${width}: '${input.transitions[n].event}' sits on '${id}'`);
        for (const other of boxes) if (other.n > n) assert.ok(!overlaps(box, other.box), `${file} at ${width}: '${input.transitions[n].event}' sits on '${input.transitions[other.n].event}'`);
      }
    }
  }
});

test("twenty transitions from one state to the next each leave and reach a state on its border, inside the drawing", () => {
  const input = machineInput("stress/states-fan-20.json");
  for (const root of [16, 20]) {
    for (const width of [880, 1440, 640, 480, 360, 280]) {
      const layout = layoutMachine(input, machineOptions(width, root));
      assertEnds(layout.states, layout.transitions, input.transitions, layout, `${layout.mode} at ${width} with a ${root} px root`);
    }
  }
});

test("forty-six edges on one side of a node each leave and reach a node on its border, inside the drawing", () => {
  const input = flowInput("stress/flow-fan-23.json");
  for (const root of [16, 20]) {
    for (const width of [880, 1440, 640, 480, 360, 280]) {
      const layout = layoutFlow(input, flowOptions(width, root));
      assertEnds(layout.nodes, layout.edges, input.edges, layout, `${width} with a ${root} px root`);
    }
  }
});

test("laid out in rows, twenty transitions from one state to the next never run along the same line", () => {
  const input = machineInput("stress/states-fan-20.json");
  for (const root of [16, 20]) {
    for (const width of [880, 1440, 640, 480]) {
      const layout = layoutMachine(input, machineOptions(width, root));
      assert.equal(layout.mode, "row", `${width} with a ${root} px root`);
      const shared = sharedLine(layout.transitions);
      assert.equal(shared, null, `at ${width} with a ${root} px root, ${shared}`);
    }
  }
});

test("every Flow edge runs at least 1 px inside the drawing, under its last row and along its sides", () => {
  const files = ["stress/flow-detour.json", ...graphFiles("Flow").filter((file) => file !== "stress/flow-detour.json")];
  for (const file of files) {
    const input = flowInput(file);
    for (const root of [16, 20]) {
      for (const width of [880, 1440, 640, 480, 360, 320, 280]) {
        const layout = layoutFlow(input, flowOptions(width, root));
        for (const [n, edge] of layout.edges.entries()) {
          for (const [x, y] of edge.points) {
            assert.ok(x >= 1 && x <= layout.width - 1 && y >= 1 && y <= layout.height - 1, `${file} at ${width} with a ${root} px root: edge ${n + 1} runs to (${x}, ${y}), less than 1 px inside the ${layout.width} x ${layout.height} drawing`);
          }
        }
      }
    }
  }
});

test("no Flow edge runs through a node other than its own two", () => {
  // Whether an upright or level run passes through the inside of a box.
  const through = ([x1, y1]: Point, [x2, y2]: Point, box: Box) => Math.min(x1, x2) < box.x + box.w && Math.max(x1, x2) > box.x && Math.min(y1, y2) < box.y + box.h && Math.max(y1, y2) > box.y;
  const files = ["stress/flow-tall-rows.json", ...graphFiles("Flow").filter((file) => file !== "stress/flow-tall-rows.json")];
  for (const file of files) {
    const input = flowInput(file);
    for (const root of [16, 20]) {
      for (const width of [280, 320, 360, 400, 480, 640, 880, 1440]) {
        const layout = layoutFlow(input, flowOptions(width, root));
        for (const [n, edge] of layout.edges.entries()) {
          const { from, to } = input.edges[n];
          for (const [id, box] of Object.entries(layout.nodes)) {
            if (id === from || id === to) continue;
            for (let i = 1; i < edge.points.length; i++) {
              assert.ok(!through(edge.points[i - 1], edge.points[i], box), `${file} at ${width} with a ${root} px root: the edge from '${from}' to '${to}' runs through '${id}' from (${edge.points[i - 1].join(", ")}) to (${edge.points[i].join(", ")})`);
            }
          }
        }
      }
    }
  }
});

test("transitions between two states of the lower row never run along the same line", () => {
  const input = machineInput("stress/states-parallel.json");
  for (const root of [16, 20]) {
    for (const width of [880, 1440, 640, 480, 360]) {
      const layout = layoutMachine(input, machineOptions(width, root));
      assert.equal(layout.mode, "row", `${width} with a ${root} px root`);
      const shared = sharedLine(layout.transitions);
      assert.equal(shared, null, `at ${width} with a ${root} px root, ${shared}`);
    }
  }
});

// Every width a figure can be given, the extremes too.
const WIDTHS = [0, 1, 120, 200, 280, 320, 360, 479, 480, 640, 720, 880, 1440];
/** Rounding error in a sum of floats, far under a pixel. */
const FLOAT = 1e-6;

/** Every box placed, inside the drawing and apart from the others; every route inside it and on its ends' borders. */
function assertDrawing(boxes: Record<string, Box>, routes: { points: Point[] }[], ends: readonly { from: string; to: string }[], drawing: { width: number; height: number }, asked: number, where: string) {
  const { width, height } = drawing;
  assert.ok(Number.isFinite(width) && Number.isFinite(height) && width >= asked && height > 0, `${where}: a ${width} x ${height} drawing`);
  const list = Object.entries(boxes);
  for (const [id, box] of list) {
    assert.ok([box.x, box.y, box.w, box.h].every(Number.isFinite) && box.w > 0 && box.h > 0, `${where}: '${id}' is ${box.w} x ${box.h} at (${box.x}, ${box.y})`);
    assert.ok(box.x >= -FLOAT && box.y >= -FLOAT && box.x + box.w <= width + FLOAT && box.y + box.h <= height + FLOAT, `${where}: '${id}' runs off the ${width} x ${height} drawing, ${box.w} x ${box.h} at (${box.x}, ${box.y})`);
  }
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) assert.ok(!overlaps(list[i][1], list[j][1]), `${where}: '${list[i][0]}' and '${list[j][0]}' overlap`);
  }
  assertEnds(boxes, routes, ends, drawing, where);
}

test("every graph lays out inside its drawing at any width from 0 px, at least as wide as asked", () => {
  const flows = graphFiles("Flow").map((file) => ({ file, input: flowInput(file) }));
  const machines = graphFiles("StateMachine").map((file) => ({ file, input: machineInput(file) }));
  for (const root of [16, 20]) {
    for (const width of WIDTHS) {
      for (const { file, input } of flows) {
        const layout = layoutFlow(input, flowOptions(width, root));
        const where = `${file} at ${width} with a ${root} px root`;
        assertDrawing(layout.nodes, layout.edges, input.edges, layout, width, where);
        for (const lane of layout.lanes) {
          assert.ok(lane.w > 0 && lane.h > 0 && lane.x >= -FLOAT && lane.y >= -FLOAT && lane.x + lane.w <= layout.width + FLOAT && lane.y + lane.h <= layout.height + FLOAT, `${where}: lane '${lane.id}' is ${lane.w} x ${lane.h} at (${lane.x}, ${lane.y})`);
        }
        // Asked for less than it can be drawn in, a graph is laid out as at the width it returns.
        if (layout.width > width) assert.deepEqual(layout, layoutFlow(input, flowOptions(layout.width, root)), `${where}: not the layout at ${layout.width}`);
      }
      for (const { file, input } of machines) {
        const layout = layoutMachine(input, machineOptions(width, root));
        const where = `${file} at ${width} with a ${root} px root`;
        assertDrawing(layout.states, layout.transitions, input.transitions, layout, width, where);
        for (const [n, { label }] of layout.transitions.entries()) {
          if (label) assert.ok(label.x >= -FLOAT && label.x <= layout.width + FLOAT && label.y >= -FLOAT && label.y <= layout.height + FLOAT, `${where}: label ${n + 1} at (${label.x}, ${label.y})`);
        }
        if (layout.width > width) assert.deepEqual(layout, layoutMachine(input, machineOptions(layout.width, root)), `${where}: not the layout at ${layout.width}`);
      }
    }
  }
});
