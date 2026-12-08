// Layout for the two graph diagrams, StateMachine and Flow: where each node sits, how each arrow runs, and where each
// transition's label goes. Pure: the caller measures text in the browser and passes the widths in through `measure`.
//
// The rules are the prototype's (proto/figures/js/states.js and flow.js); they place its gallery to the pixel, where
// dagre put no node within 16 px of it (the 25b layout gate, in the pull request). A state machine's main path runs
// across one row with the other states in a row under it or, too narrow for that, down the left with the others in a
// lane to its right; a flow draws one row per lane, each node in the slot its neighbours pull it to. On top of them,
// what a model's arbitrary graph needs: long names wrap, a lane with too many nodes for its width wraps into more rows,
// arrows that would cross a node run in a track between rows or columns, and a label with no free place is left out
// (the figure says it when its state is picked). Every loop is bounded by the counts the schemas cap.

/**
 * The narrowest drawing a state machine or a flow is laid out in, in px. Asked for less, the layout is this wide and
 * its `width` says so, for the caller to scroll it sideways. A state is at most 120 px wide in a narrow drawing, and
 * the states keep 16 px from both sides when arrows need tracks outside them, so 152 px holds any state machine; a
 * flow's nodes need less.
 */
export const MIN_DIAGRAM_WIDTH = 160;

export type Point = readonly [number, number];
export type Box = { x: number; y: number; w: number; h: number };
export type Anchor = "start" | "middle" | "end";
export type LabelSpot = { x: number; y: number; anchor: Anchor };

/** The width of a text as drawn, in px, at a size and weight of the interface face. */
export type Measure = (text: string, size: number, weight: number) => number;

type Rect = { x0: number; x1: number; y0: number; y1: number };
const rectOf = (box: Box): Rect => ({ x0: box.x, x1: box.x + box.w, y0: box.y, y1: box.y + box.h });
const hits = (a: Rect, b: Rect, pad = 0) => a.x0 < b.x1 + pad && b.x0 < a.x1 + pad && a.y0 < b.y1 + pad && b.y0 < a.y1 + pad;

/** Whether a polyline runs through a box, `pad` px around it. */
function crosses(points: readonly Point[], box: Rect, pad = 2) {
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i - 1];
    const [x2, y2] = points[i];
    if (hits({ x0: Math.min(x1, x2), x1: Math.max(x1, x2), y0: Math.min(y1, y2), y1: Math.max(y1, y2) }, box, pad)) return true;
  }
  return false;
}

/** A label's box at its baseline, as drawn. */
function textBox(text: string, spot: LabelSpot, size: number, measure: Measure): Rect {
  const w = measure(text, size, 450);
  const x0 = spot.anchor === "end" ? spot.x - w : spot.anchor === "middle" ? spot.x - w / 2 : spot.x;
  return { x0, x1: x0 + w, y0: spot.y - size * (10 / 12), y1: spot.y + size * (3 / 12) };
}

/** One line of at most `max` px: the text, or as much of it as fits before an ellipsis. */
export function fitLine(line: string, max: number, width: (text: string) => number): string {
  if (width(line) <= max) return line;
  let low = 0;
  let high = line.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (width(`${line.slice(0, mid).trimEnd()}…`) <= max) low = mid;
    else high = mid - 1;
  }
  return `${line.slice(0, Math.max(1, low)).trimEnd()}…`;
}

/** A name in lines of at most `max` px, by words, at most `most` lines; a word or a last line too long ends in "…". */
export function wrapText(text: string, max: number, most: number, width: (text: string) => number): string[] {
  const fit = (line: string) => fitLine(line, max, width);
  if (width(text) <= max) return [text];
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (let i = 0; i < words.length; i++) {
    const next = line ? `${line} ${words[i]}` : words[i];
    if (width(next) <= max || !line) {
      line = next;
      continue;
    }
    lines.push(line);
    line = words[i];
    if (lines.length === most - 1) {
      line = words.slice(i).join(" ");
      break;
    }
  }
  lines.push(line);
  return lines.slice(0, most).map(fit);
}

// ------------------------------------------------------------------------------------------------ the state machine

export type MachineInput = {
  initial: string;
  states: readonly { id: string; label: string; kind: "active" | "exit" | "done"; final: boolean }[];
  transitions: readonly { from: string; to: string; event: string }[];
};

export type MachineOptions = {
  /** The drawing's width: laid out at MIN_DIAGRAM_WIDTH when it is less. */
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

export type StateBox = Box & { lines: string[] };

export type MachineLayout = {
  /** `row`: the main path across, the other states in a row under it. `column`: the main path down the left. */
  mode: "row" | "column";
  /** The width laid out: the width asked for, or MIN_DIAGRAM_WIDTH when that is more. */
  width: number;
  height: number;
  /** The main path from the initial state, in order. */
  main: string[];
  states: Record<string, StateBox>;
  /** One per transition, in the spec's order. A label with no free place is `null`: it is said on a pick instead. */
  transitions: { kind: "main" | "side"; points: Point[]; label: LabelSpot | null }[];
};

/** The states each state reaches in one step, in the spec's order. */
function outsOf(input: MachineInput) {
  const outs = new Map<string, number[]>(input.states.map((state) => [state.id, []]));
  input.transitions.forEach((t, n) => outs.get(t.from)?.push(n));
  return outs;
}

/** The main path: from the initial state, the first transition that is not into an exit and not back onto the path. */
export function mainPath(input: MachineInput) {
  const kinds = new Map(input.states.map((state) => [state.id, state.kind]));
  const outs = outsOf(input);
  const main = [input.initial];
  const on = new Set(main);
  for (;;) {
    const next = (outs.get(main[main.length - 1]) ?? []).map((n) => input.transitions[n].to).find((to) => kinds.get(to) !== "exit" && !on.has(to));
    if (next === undefined) break;
    main.push(next);
    on.add(next);
  }
  return main;
}

export function layoutMachine(input: MachineInput, asked: MachineOptions): MachineLayout {
  const o = { ...asked, width: Math.max(asked.width, MIN_DIAGRAM_WIDTH) };
  const W = o.width;
  const k = Math.max(1, o.nameSize / 13);
  const lineH = Math.round(16 * k);
  const pad = Math.round(8 * k);
  const mark = Math.round(18 * k);
  const lg = o.labelGap;
  const eventWidth = (text: string) => o.measure(text, o.eventSize, 450);
  const nameWidth = (text: string) => o.measure(text, o.nameSize, 550);
  const main = mainPath(input);
  const onMain = new Set(main);
  const outs = outsOf(input);
  // Distance from the initial state: the order the other states take, and the draw-in's order.
  const depth = new Map<string, number>([[input.initial, 0]]);
  for (const queue = [input.initial]; queue.length > 0;) {
    const id = queue.shift() as string;
    for (const n of outs.get(id) ?? []) {
      const to = input.transitions[n].to;
      if (!depth.has(to)) {
        depth.set(to, (depth.get(id) as number) + 1);
        queue.push(to);
      }
    }
  }
  const order = new Map(input.states.map((state, i) => [state.id, i]));
  const off = input.states.filter((state) => !onMain.has(state.id)).map((state) => state.id)
    .sort((a, b) => (depth.get(a) ?? 7) - (depth.get(b) ?? 7) || (order.get(a) as number) - (order.get(b) as number));

  const natural = (label: string) => Math.ceil(o.padX + mark + nameWidth(label) + o.padX);
  const sized = (label: string, max: number) => {
    const lines = wrapText(label, Math.max(24, max - 2 * o.padX - mark), 3, nameWidth);
    const w = Math.min(max, Math.ceil(o.padX + mark + Math.max(...lines.map(nameWidth)) + o.padX));
    return { lines, w, h: 2 * pad + lines.length * lineH };
  };
  const boxes: Record<string, StateBox> = {};
  const labelOf = new Map(input.states.map((state) => [state.id, state.label]));

  // Row: the main path across with at least 28 px between states, every name on one line, and the other states in
  // one row under it. Otherwise the column.
  const mainNatural = main.reduce((sum, id) => sum + natural(labelOf.get(id) as string), 0);
  // Two states of the lower row joined by an arrow sit far enough apart for its label.
  const joinedGap = (a: string, b: string) => Math.max(o.gap, ...input.transitions.filter((t) => (t.from === a && t.to === b) || (t.from === b && t.to === a)).map((t) => eventWidth(t.event) + 2 * lg + 4));
  const offNatural = off.reduce((sum, id) => sum + natural(labelOf.get(id) as string), 0) + Math.max(0, off.length - 1) * o.gap;
  const rowFits = main.length > 1 && (W - mainNatural) / (main.length - 1) >= 28 && offNatural <= W;
  const h1 = 2 * pad + lineH;

  if (rowFits) {
    const top0 = 26;
    const top1 = top0 + h1 + 72;
    const gap = (W - mainNatural) / (main.length - 1);
    let x = 0;
    for (const id of main) {
      const w = natural(labelOf.get(id) as string);
      boxes[id] = { x, y: top0, w, h: h1, lines: [labelOf.get(id) as string] };
      x += w + gap;
    }
    // States off the main path sit under their first placed predecessor; siblings of one parent centre as a group.
    const want = new Map<string, number>();
    for (const id of off) {
      const pred = input.transitions.find((t) => t.to === id && (onMain.has(t.from) || want.has(t.from)));
      const p = pred ? boxes[pred.from] : null;
      want.set(id, pred ? (p ? p.x + p.w / 2 : (want.get(pred.from) as number)) : W / 2);
    }
    const groups: { cx: number; ids: string[] }[] = [];
    for (const id of off) {
      const group = groups.find((g) => Math.abs(g.cx - (want.get(id) as number)) < 1);
      if (group) group.ids.push(id);
      else groups.push({ cx: want.get(id) as number, ids: [id] });
    }
    groups.sort((a, b) => a.cx - b.cx);
    const items: { id: string; x: number; w: number }[] = [];
    for (const group of groups) {
      const widths = group.ids.map((id) => natural(labelOf.get(id) as string));
      let gx = group.cx - (widths.reduce((a, b) => a + b, 0) + o.gap * (group.ids.length - 1)) / 2;
      group.ids.forEach((id, i) => {
        items.push({ id, x: gx, w: widths[i] });
        gx += widths[i] + o.gap;
      });
    }
    for (let i = 0; i < items.length; i++) items[i].x = Math.max(items[i].x, i ? items[i - 1].x + items[i - 1].w + joinedGap(items[i - 1].id, items[i].id) : 0);
    for (let i = items.length - 1; i >= 0; i--) {
      const limit = i < items.length - 1 ? items[i + 1].x - joinedGap(items[i].id, items[i + 1].id) : W;
      items[i].x = Math.min(items[i].x, limit - items[i].w);
    }
    // A lower row that the labels between its states make wider than the drawing takes the column instead.
    if (items.every((item) => item.x >= -0.5)) {
      // A corridor whose arrows need more levels than it holds is laid out again, as much deeper as they need.
      const row = (deeper: number) => {
        for (const item of items) boxes[item.id] = { x: item.x, y: top1 + deeper, w: item.w, h: h1, lines: [labelOf.get(item.id) as string] };
        return finishMachine(input, o, { mode: "row", main, boxes, top0, top1: top1 + deeper, h1, lineH, depth, margin: 0 });
      };
      const first = row(0);
      return first.deeper === 0 ? first.layout : row(first.deeper).layout;
    }
  }

  // Column: the main path down the left, the others in a lane to its right, as close as the side labels allow. A graph
  // with an arrow that cannot pass the states is laid out again 16 px in from both sides, where a track outside the
  // states carries every arrow that has no clean way between them.
  const column = (margin: number) => {
  for (const id of Object.keys(boxes)) delete boxes[id];
  const maxW = Math.max(120, o.narrow ? Math.floor((W - 2 * margin) * 0.6) : Math.min(Math.floor((W - 2 * margin) * 0.45), Math.round(260 * k)));
  let y = 4;
  for (const id of main) {
    const s = sized(labelOf.get(id) as string, maxW);
    boxes[id] = { x: margin, y, w: s.w, h: s.h, lines: s.lines };
    y += s.h + 44;
  }
  const sideEvents = input.transitions.filter((t) => !(onMain.has(t.from) && onMain.has(t.to) && main.indexOf(t.to) === main.indexOf(t.from) + 1));
  const sideLabelW = Math.max(0, ...sideEvents.map((t) => eventWidth(t.event)));
  const laneSized = new Map(off.map((id) => [id, sized(labelOf.get(id) as string, maxW)]));
  const laneW = Math.max(0, ...[...laneSized.values()].map((s) => s.w));
  const mainR = margin + Math.max(...main.map((id) => boxes[id].w));
  const right = W - margin;
  const laneX = Math.max(margin, Math.min(right - laneW, mainR + Math.min(sideLabelW, W * 0.35) + 2 * lg + 16));
  const placed: string[] = [];
  const lane = new Map<string, "beside" | "below">();
  const free = (x: number, top: number, w: number, h: number) => main.every((id) => {
    const b = boxes[id];
    return x >= b.x + b.w + 12 || x + w <= b.x - 12 || top >= b.y + b.h + 12 || top + h <= b.y - 12;
  }) && placed.every((id) => {
    const b = boxes[id];
    return x >= b.x + b.w + 12 || x + w <= b.x - 12 || top >= b.y + b.h + o.gap || top + h <= b.y - o.gap;
  });
  for (const id of off) {
    const s = laneSized.get(id) as { lines: string[]; w: number; h: number };
    const pred = input.transitions.find((t) => t.to === id && (onMain.has(t.from) || placed.includes(t.from)));
    const p = pred ? boxes[pred.from] : null;
    const x = o.narrow ? right - s.w : Math.min(laneX, right - s.w);
    const room = pred && p && onMain.has(pred.from) ? x - (p.x + p.w) - 2 * lg >= eventWidth(pred.event) : true;
    let top = !p ? 4 : room ? p.y : p.y + p.h + 26;
    // Moves down until clear: bounded, since the states are at most 30 and each step passes one of them.
    while (!free(x, top, s.w, s.h)) top += 2;
    boxes[id] = { x, y: top, w: s.w, h: s.h, lines: s.lines };
    lane.set(id, room ? "beside" : "below");
    placed.push(id);
  }
  return finishMachine(input, o, { mode: "column", main, boxes, top0: 4, top1: 0, h1, lineH, depth, lane, margin });
  };
  const close = column(0);
  return close.crossed === 0 ? close.layout : column(16).layout;
}

type MachinePlan = {
  mode: "row" | "column";
  main: string[];
  boxes: Record<string, StateBox>;
  top0: number;
  top1: number;
  h1: number;
  lineH: number;
  depth: Map<string, number>;
  lane?: Map<string, "beside" | "below">;
  /** Room left outside the states on both sides, for tracks that pass them all. */
  margin: number;
};

/** Positions from `from` (or the nearest inside `lo` to `hi`), 8 px apart in one direction, kept inside; at most 80. */
function scan(from: number, dir: 1 | -1, lo: number, hi: number) {
  const out: number[] = [];
  for (let x = Math.round(Math.min(hi, Math.max(lo, from))); x >= lo && x <= hi && out.length < 80; x += 8 * dir) out.push(x);
  return out;
}

/**
 * Chooses each arrow's route from candidates, in order: the first that runs through no box but its own ends' and along
 * no track an earlier arrow took, or else the one with the fewest such crossings. Each upright run it takes becomes a
 * track the later arrows keep 6 px from.
 */
function routePicker(boxes: Record<string, Box>, width: number) {
  const tracks: { x: number; y0: number; y1: number }[] = [];
  const rects = Object.entries(boxes).map(([id, box]) => ({ id, rect: rectOf(box) }));
  const inset = (rect: Rect): Rect => ({ x0: rect.x0 + 3, x1: rect.x1 - 3, y0: rect.y0 + 3, y1: rect.y1 - 3 });
  // A route through a box, or off the drawing, is worse than any number of shared tracks: two arrows on one track merge,
  // an arrow through a state runs through its name.
  const cost = (points: Point[], a: string, b: string) => {
    let boxesCrossed = 0;
    let shared = 0;
    // Another box at all; its own ends' boxes deeper than their edges, as a run that goes on through its target does.
    for (const { id, rect } of rects) if (id === a || id === b ? crosses(points, inset(rect), 0) : crosses(points, rect, 3)) boxesCrossed += 1;
    for (let i = 1; i < points.length; i++) {
      const [x1, y1] = points[i - 1];
      const [x2, y2] = points[i];
      if (x1 < 0 || x1 > width || x2 < 0 || x2 > width) boxesCrossed += 1;
      if (Math.abs(x1 - x2) >= 0.5) continue;
      const lo = Math.min(y1, y2);
      const hi = Math.max(y1, y2);
      if (tracks.some((track) => Math.abs(track.x - x1) < 6 && track.y0 < hi && lo < track.y1)) shared += 1;
    }
    return { boxesCrossed, score: boxesCrossed * 100 + shared };
  };
  let crossed = 0;
  return {
    /** How many of the routes taken run through a box or off the drawing. */
    crossed: () => crossed,
    take(candidates: Point[][], a: string, b: string): Point[] {
      let best = candidates[0];
      let least = { boxesCrossed: Infinity, score: Infinity };
      for (const candidate of candidates) {
        const found = cost(candidate, a, b);
        if (found.score < least.score) {
          best = candidate;
          least = found;
        }
        if (found.score === 0) break;
      }
      if (least.boxesCrossed > 0) crossed += 1;
      for (let i = 1; i < best.length; i++) {
        const [x1, y1] = best[i - 1];
        const [x2, y2] = best[i];
        if (Math.abs(x1 - x2) < 0.5 && Math.abs(y1 - y2) >= 0.5) tracks.push({ x: x1, y0: Math.min(y1, y2), y1: Math.max(y1, y2) });
      }
      return best;
    },
  };
}

/** A box's corner radius as drawn: the ends that share a side keep to its straight part. */
const CORNER = 8;

/**
 * Spreads the ends that share one side of a box, `side` px long: centred, `step` px apart, ordered by where their other
 * end is, or closer together where the side is too short for that, so every end stays on the side.
 */
function spread(count: number, index: number, step: number, side: number) {
  if (count < 2) return 0;
  return (index - (count - 1) / 2) * Math.min(step, Math.max(0, side - 2 * CORNER) / (count - 1));
}

function finishMachine(input: MachineInput, o: MachineOptions, plan: MachinePlan): { layout: MachineLayout; crossed: number; deeper: number } {
  const { mode, main, boxes, h1 } = plan;
  const W = o.width;
  const lg = o.labelGap;
  const onMain = new Set(main);
  const at = (id: string) => main.indexOf(id);
  const cy = (b: Box) => b.y + b.h / 2;
  const others = (a: string, b: string) => Object.entries(boxes).filter(([id]) => id !== a && id !== b).map(([, box]) => rectOf(box));
  const blocked = (points: Point[], a: string, b: string) => others(a, b).some((box) => crosses(points, box, 2));
  // A pair joined twice is drawn apart: the second runs in a track, not over the first.
  const seenPairs = new Set<string>();
  const kindOf = input.transitions.map((t) => {
    const pair = `${t.from}\u0000${t.to}`;
    const first = !seenPairs.has(pair);
    seenPairs.add(pair);
    return onMain.has(t.from) && onMain.has(t.to) && at(t.to) === at(t.from) + 1 && first ? "main" : "side";
  });
  const routes: { points: Point[]; at: LabelSpot[] }[] = new Array(input.transitions.length);
  let height = 0;
  let crossed = 0;
  // How much deeper the corridor between the rows must be for every run in it to have its own level, in px.
  let deeper = 0;

  if (mode === "row") {
    const top0 = plan.top0;
    const top1 = plan.top1;
    const mid = top0 + h1 + 46;
    // Levels in the corridor between the rows, the prototype's first, then 6 px either side, then 6 px apart further
    // down; a run takes the first level no overlapping run holds, so no two runs share one.
    const levels = [mid, mid - 6, mid + 6, mid - 12, mid + 12, mid - 18, mid + 18];
    const levelAt = (k: number) => (k < levels.length ? levels[k] : mid + 18 + 6 * (k - levels.length + 1));
    const runs: { level: number; x0: number; x1: number }[] = [];
    const level = (x0: number, x1: number) => {
      const lo = Math.min(x0, x1) - 6;
      const hi = Math.max(x0, x1) + 6;
      let k = 0;
      // Bounded: each level passed is held by a run, and the runs are at most the transitions.
      while (runs.some((run) => run.level === levelAt(k) && run.x0 < hi && lo < run.x1)) k += 1;
      const y = levelAt(k);
      runs.push({ level: y, x0: lo, x1: hi });
      deeper = Math.max(deeper, y - (mid + 18));
      return y;
    };
    // Below the second row, a track for each state-to-state arrow that would cross a state in that row.
    let below = top1 + h1 + 14;
    const bottomTrack = () => {
      const y = below;
      below += 8;
      return y;
    };
    // The ends on each state's bottom side, spread 18 px apart in the order of their other ends.
    const bottom = new Map<string, number[]>();
    const top = new Map<string, number[]>();
    const add = (side: Map<string, number[]>, id: string, n: number) => side.set(id, [...(side.get(id) ?? []), n]);
    // Two states of the lower row are joined straight across, side to side, once. A state between them, or an earlier
    // transition between the same two, sends a transition under the row, each on its own track and its own ends on
    // the bottoms of the two states.
    const across = (t: { from: string; to: string }): Point[] => {
      const a = boxes[t.from];
      const b = boxes[t.to];
      const leftward = b.x < a.x;
      return [[leftward ? a.x : a.x + a.w, cy(a)], [leftward ? b.x + b.w + 1 : b.x - 1, cy(a)]];
    };
    const joined = new Set<string>();
    const straightAcross = new Set<number>();
    const under = new Map<string, number[]>();
    input.transitions.forEach((t, n) => {
      if (kindOf[n] === "main") return;
      const fromMain = onMain.has(t.from);
      const toMain = onMain.has(t.to);
      if (fromMain && !toMain) add(bottom, t.from, n);
      else if (fromMain && toMain) {
        add(bottom, t.from, n);
        add(bottom, t.to, n);
      } else if (!fromMain && toMain) {
        add(top, t.from, n);
        add(bottom, t.to, n);
      } else {
        const pair = [t.from, t.to].sort().join("\u0000");
        if (!joined.has(pair) && !blocked(across(t), t.from, t.to)) {
          joined.add(pair);
          straightAcross.add(n);
        } else {
          add(under, t.from, n);
          add(under, t.to, n);
        }
      }
    });
    const otherX = (id: string, n: number) => {
      const t = input.transitions[n];
      const other = boxes[t.from === id ? t.to : t.from];
      return other.x + other.w / 2;
    };
    const port = (side: Map<string, number[]>, id: string, n: number) => {
      const list = [...(side.get(id) ?? [])].sort((p, q) => otherX(id, p) - otherX(id, q) || p - q);
      const b = boxes[id];
      return b.x + b.w / 2 + spread(list.length, list.indexOf(n), 18, b.w);
    };
    input.transitions.forEach((t, n) => {
      const a = boxes[t.from];
      const b = boxes[t.to];
      const fromMain = onMain.has(t.from);
      const toMain = onMain.has(t.to);
      if (kindOf[n] === "main") {
        const y = cy(a);
        routes[n] = { points: [[a.x + a.w, y], [b.x - 1, y]], at: [{ x: (a.x + a.w + b.x) / 2, y: a.y - 10, anchor: "middle" }] };
        return;
      }
      if (fromMain && !toMain) {
        const sx = port(bottom, t.from, n);
        const siblings = bottom.get(t.from) ?? [];
        const tx = Math.min(b.x + b.w - 16, Math.max(b.x + 16, sx));
        const y = Math.abs(sx - tx) < 2 ? 0 : level(sx, tx);
        const points: Point[] = Math.abs(sx - tx) < 2 ? [[sx, a.y + a.h], [sx, b.y - 1]] : [[sx, a.y + a.h], [sx, y], [tx, y], [tx, b.y - 1]];
        const m = siblings.length;
        const i = [...siblings].sort((p, q) => otherX(t.from, p) - otherX(t.from, q) || p - q).indexOf(n);
        const left = m > 1 ? i < (m - 1) / 2 : tx < sx - 1;
        const ly = a.y + a.h + 22;
        routes[n] = { points, at: [{ x: sx + (left ? -lg : lg), y: ly, anchor: left ? "end" : "start" }, { x: sx + (left ? lg : -lg), y: ly, anchor: left ? "start" : "end" }] };
        return;
      }
      if (!fromMain && !toMain) {
        if (straightAcross.has(n)) {
          const points = across(t);
          const [[sx, y], [tx]] = points;
          routes[n] = { points, at: [{ x: (sx + tx) / 2, y: y - lg, anchor: "middle" }, { x: (sx + tx) / 2, y: y + lg + 10, anchor: "middle" }] };
          return;
        }
        const ty = bottomTrack();
        const s = port(under, t.from, n);
        const e = port(under, t.to, n);
        routes[n] = { points: [[s, a.y + a.h], [s, ty], [e, ty], [e, b.y + b.h + 1]], at: [{ x: (s + e) / 2, y: ty + lg + 10, anchor: "middle" }] };
        return;
      }
      // Up to the main path from the row under it, or along the main path between states that are not neighbours:
      // through the corridor, into the bottom of the target.
      const sx = fromMain ? port(bottom, t.from, n) : port(top, t.from, n);
      const tx = port(bottom, t.to, n);
      const y = level(sx, tx);
      const sy = fromMain ? a.y + a.h : a.y;
      routes[n] = { points: [[sx, sy], [sx, y], [tx, y], [tx, b.y + b.h + 1]], at: [{ x: sx + lg, y: fromMain ? y - 8 : y - 8, anchor: "start" }] };
    });
    height = Math.max(top1 + h1 + 4, below > top1 + h1 + 14 ? below + 4 : 0);
  } else {
    const lane = plan.lane ?? new Map();
    const picker = routePicker(boxes, W);
    const mainRight = (y0: number, y1: number) => Math.max(0, ...main.map((id) => boxes[id]).filter((b) => b.y < Math.max(y0, y1) + 4 && Math.min(y0, y1) - 4 < b.y + b.h).map((b) => b.x + b.w));
    const fromSide = new Map<string, number[]>();
    input.transitions.forEach((t, n) => {
      if (kindOf[n] === "side" && onMain.has(t.from) && !onMain.has(t.to)) fromSide.set(t.from, [...(fromSide.get(t.from) ?? []), n]);
    });
    // With a margin, routes outside every state, tried last: out of a state's outer side (the main path's left, the
    // lane's right), along a track in the margin, and, when the two ends are on opposite sides, through a corridor
    // under all the states. None of them can cross a state.
    const outer = (side: "left" | "right") => (side === "left" ? [plan.margin - 6, plan.margin - 12] : [W - plan.margin + 6, W - plan.margin + 12]).filter((x) => x >= 2 && x <= W - 2);
    const under = Math.max(...Object.values(boxes).map((b) => b.y + b.h)) + 14;
    const outside = (from: string, to: string): Point[][] => {
      if (plan.margin === 0) return [];
      const a = boxes[from];
      const b = boxes[to];
      const sa = onMain.has(from) ? "left" : "right";
      const sb = onMain.has(to) ? "left" : "right";
      const ax = sa === "left" ? a.x : a.x + a.w;
      const bx = sb === "left" ? b.x - 1 : b.x + b.w + 1;
      const out: Point[][] = [];
      for (const xa of outer(sa)) {
        if (sa === sb) {
          out.push([[ax, cy(a)], [xa, cy(a)], [xa, cy(b)], [bx, cy(b)]]);
          continue;
        }
        for (const xb of outer(sb)) for (let j = 0; j < 8; j++) out.push([[ax, cy(a)], [xa, cy(a)], [xa, under + 6 * j], [xb, under + 6 * j], [xb, cy(b)], [bx, cy(b)]]);
      }
      return out;
    };
    input.transitions.forEach((t, n) => {
      const a = boxes[t.from];
      const b = boxes[t.to];
      const fromMain = onMain.has(t.from);
      const toMain = onMain.has(t.to);
      if (kindOf[n] === "main") {
        const x = a.x + 16;
        routes[n] = { points: picker.take([[[x, a.y + a.h], [x, b.y - 1]]], t.from, t.to), at: [{ x: x + lg, y: (a.y + a.h + b.y) / 2 + 4, anchor: "start" }] };
        return;
      }
      if (fromMain && !toMain) {
        const siblings = [...(fromSide.get(t.from) ?? [])].sort((p, q) => boxes[input.transitions[p].to].y - boxes[input.transitions[q].to].y || p - q);
        const m = siblings.length;
        const sy = cy(a) + spread(m, siblings.indexOf(n), 10, a.h);
        const sx = a.x + a.w;
        const tx = Math.round(b.x + Math.min(b.w / 2, 40));
        const candidates: Point[][] = [];
        if (lane.get(t.to) === "beside" && Math.abs(cy(b) - sy) < 6) candidates.push([[sx, sy], [b.x - 1, sy]]);
        candidates.push(b.y > sy ? [[sx, sy], [tx, sy], [tx, b.y - 1]] : [[sx, sy], [tx, sy], [tx, b.y + b.h + 1]]);
        // Else down a track in the gutter, into the target's left side.
        for (const x of scan(b.x - 14, -1, mainRight(sy, cy(b)) + 8, b.x - 8)) candidates.push([[sx, sy], [x, sy], [x, cy(b)], [b.x - 1, cy(b)]]);
        candidates.push(...outside(t.from, t.to));
        const points = picker.take(candidates, t.from, t.to);
        const tracked = points.length === 4;
        routes[n] = { points, at: tracked
          ? [{ x: sx + lg, y: sy - lg, anchor: "start" }, { x: sx + lg, y: sy + lg + 10, anchor: "start" }, { x: points[1][0] - lg, y: (sy + cy(b)) / 2 + 4, anchor: "end" }]
          : [{ x: sx + lg, y: sy - lg, anchor: "start" }, { x: sx + lg, y: sy + lg + 10, anchor: "start" }, ...(points.length === 3 ? [{ x: tx + lg, y: (sy + (b.y > sy ? b.y : b.y + b.h)) / 2 + 4, anchor: "start" as const }] : [])] };
        return;
      }
      if (!fromMain && !toMain) {
        const x = Math.round(Math.max(a.x, b.x) + Math.min(a.w, b.w) / 2);
        const up = b.y < a.y;
        const candidates: Point[][] = [];
        if (x > a.x + 4 && x < a.x + a.w - 4 && x > b.x + 4 && x < b.x + b.w - 4) candidates.push(up ? [[x, a.y], [x, b.y + b.h + 1]] : [[x, a.y + a.h], [x, b.y - 1]]);
        // Another lane state is in the way: out of one side, along a track beside the lane, into the same side of the other.
        const left = Math.min(a.x, b.x);
        for (const cx of scan(left - 14, -1, mainRight(cy(a), cy(b)) + 8, left - 8)) candidates.push([[a.x, cy(a)], [cx, cy(a)], [cx, cy(b)], [b.x - 1, cy(b)]]);
        const right = Math.max(a.x + a.w, b.x + b.w);
        for (const cx of scan(right + 14, 1, right + 8, W - 2)) candidates.push([[a.x + a.w, cy(a)], [cx, cy(a)], [cx, cy(b)], [b.x + b.w + 1, cy(b)]]);
        candidates.push(...outside(t.from, t.to));
        const points = picker.take(candidates, t.from, t.to);
        const my = points.length === 2 ? (points[0][1] + points[1][1]) / 2 + 4 : (cy(a) + cy(b)) / 2 + 4;
        const cx = points.length === 2 ? x : points[1][0];
        routes[n] = { points, at: [{ x: cx - lg, y: my, anchor: "end" }, { x: cx + lg, y: my, anchor: "start" }] };
        return;
      }
      // Into the main path from the lane, or along it between states that are not neighbours: out of a side, along a
      // track in the gutter, into the right side of the target.
      const sy = cy(a) + (fromMain ? 6 : 0);
      const ty = cy(b) - 6;
      const sx = fromMain ? a.x + a.w : a.x;
      const lo = mainRight(sy, ty) + 10;
      const hi = fromMain ? W - 2 : a.x - 8;
      const candidates: Point[][] = [];
      for (const x of scan(Math.max(lo, fromMain ? sx + 14 : lo), 1, lo, hi)) candidates.push([[sx, sy], [x, sy], [x, ty], [b.x + b.w + 1, ty]]);
      if (!candidates.length) candidates.push([[sx, sy], [Math.min(W - 2, lo), sy], [Math.min(W - 2, lo), ty], [b.x + b.w + 1, ty]]);
      candidates.push(...outside(t.from, t.to));
      const points = picker.take(candidates, t.from, t.to);
      routes[n] = { points, at: [{ x: points[1][0] + lg, y: (sy + ty) / 2 + 4, anchor: "start" }, { x: points[1][0] - lg, y: (sy + ty) / 2 + 4, anchor: "end" }] };
    });
    crossed = picker.crossed();
    // The drawing holds the corridor under the states when a route takes it.
    height = Math.max(...Object.values(boxes).map((b) => b.y + b.h), ...routes.flatMap((route) => route.points.map(([, y]) => y))) + 4;
  }

  const transitions = placeLabels(input, o, boxes, routes, kindOf, plan.depth, W, height);
  const states = Object.fromEntries(Object.entries(boxes).map(([id, b]) => [id, { x: b.x, y: b.y, w: b.w, h: b.h, lines: b.lines }]));
  return { layout: { mode, width: W, height, main, states, transitions }, crossed, deeper };
}

/** Places along a route, 12 px off it: above and below a level run, beside an upright one. */
function along(points: readonly Point[], lg: number): LabelSpot[] {
  const out: LabelSpot[] = [];
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i - 1];
    const [x2, y2] = points[i];
    if (Math.abs(y1 - y2) < 1) {
      const lo = Math.min(x1, x2);
      const hi = Math.max(x1, x2);
      for (const [x, anchor] of [[lo + lg, "start"], [(lo + hi) / 2, "middle"], [hi - lg, "end"]] as const) {
        out.push({ x, y: y1 - lg, anchor }, { x, y: y1 + lg + 10, anchor });
      }
    } else if (Math.abs(x1 - x2) < 1) {
      for (const f of [0.5, 0.3, 0.7]) {
        const y = y1 + (y2 - y1) * f + 4;
        out.push({ x: x1 + lg, y, anchor: "start" }, { x: x1 - lg, y, anchor: "end" });
      }
    }
  }
  return out;
}

/**
 * Each label takes its first place that is clear of the states, of every arrow and of the labels placed before it,
 * inside the drawing, 12 px off its own arrow. The main path's labels go first, then the rest from the start outwards.
 * A label with no such place is left out: the status line says it when its state is picked.
 */
function placeLabels(input: MachineInput, o: MachineOptions, boxes: Record<string, Box>, routes: { points: Point[]; at: LabelSpot[] }[], kinds: ("main" | "side")[], depth: Map<string, number>, W: number, H: number) {
  const blocks = Object.entries(boxes).map(([id, b]) => {
    const final = input.states.find((state) => state.id === id)?.final ? 3 : 0;
    return { x0: b.x - final, x1: b.x + b.w + final, y0: b.y - final, y1: b.y + b.h + final };
  });
  const taken: Rect[] = [];
  const order = input.transitions.map((_, n) => n).sort((p, q) => (kinds[p] === "main" ? 0 : 1) - (kinds[q] === "main" ? 0 : 1) || (depth.get(input.transitions[p].from) ?? 7) - (depth.get(input.transitions[q].from) ?? 7) || p - q);
  const labels: (LabelSpot | null)[] = new Array(input.transitions.length).fill(null);
  for (const n of order) {
    const text = input.transitions[n].event;
    const fits = (spot: LabelSpot) => {
      const r = textBox(text, spot, o.eventSize, o.measure);
      if (r.x0 < 0 || r.x1 > W || r.y0 < 0 || r.y1 > H) return null;
      if (blocks.some((b) => hits(r, b, 4)) || taken.some((t) => hits(r, t, 4))) return null;
      if (routes.some((route) => crosses(route.points, r, 3))) return null;
      return r;
    };
    for (const spot of [...routes[n].at, ...along(routes[n].points, o.labelGap)]) {
      const r = fits(spot);
      if (!r) continue;
      taken.push(r);
      labels[n] = spot;
      break;
    }
  }
  return input.transitions.map((_, n) => ({ kind: kinds[n], points: routes[n].points, label: labels[n] }));
}

// ------------------------------------------------------------------------------------------------ the flow

export type FlowInput = {
  groups: readonly { id: string; label: string }[];
  nodes: readonly { id: string; label: string; group: string | null; count: number; icon: boolean }[];
  edges: readonly { from: string; to: string }[];
};

export type FlowOptions = {
  /** The drawing's width: laid out at MIN_DIAGRAM_WIDTH when it is less. */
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
  /** The width laid out: the width asked for, or MIN_DIAGRAM_WIDTH when that is more. */
  width: number;
  height: number;
  /** Every icon sits over its label: some label cannot sit beside its icon even on two lines. */
  stacked: boolean;
  /** The lane names sit above their bands (a narrow figure), not at their left. */
  namesAbove: boolean;
  /** Each lane's band, and its name as drawn: cut with an ellipsis where the whole name has no room. */
  lanes: (Box & { id: string; name: string })[];
  nodes: Record<string, Box & { row: number; lines: string[] }>;
  /** One per edge, in the spec's order. */
  edges: { points: Point[] }[];
};

/** A label in two halves at the middle word, as the prototype splits it. */
function halves(label: string) {
  const words = label.split(" ");
  const mid = Math.ceil(words.length / 2);
  return [words.slice(0, mid).join(" "), words.slice(mid).join(" ")].filter(Boolean);
}

export function layoutFlow(input: FlowInput, asked: FlowOptions): FlowLayout {
  const o = { ...asked, width: Math.max(asked.width, MIN_DIAGRAM_WIDTH) };
  const W = o.width;
  const k = Math.max(1, o.nameSize / 12.5);
  const icon = Math.round(22 * k);
  const iconStack = Math.round(20 * k);
  const lineH = Math.round(16 * k);
  // Lane names sit in a column at the left, as wide as the longest needs, from 56 px to a quarter of the drawing; a
  // narrow figure puts them above their bands instead.
  const laneWidth = (text: string) => o.measure(text, o.countSize, 500);
  const labelW = o.narrow ? 0 : Math.round(Math.max(56 * k, Math.min(W / 4, Math.max(0, ...input.groups.map((group) => laneWidth(group.label))) + 24)));
  const nameWidth = (text: string) => o.measure(text, o.nameSize, 550);
  const countWidth = (count: number) => (count > 1 ? o.measure(`×${count}`, o.countSize, 500) + 6 : 0);
  const neighbours = new Map<string, Set<string>>(input.nodes.map((node) => [node.id, new Set()]));
  for (const edge of input.edges) {
    neighbours.get(edge.from)?.add(edge.to);
    neighbours.get(edge.to)?.add(edge.from);
  }
  // One band of rows per lane, nodes outside any lane on top. A band whose nodes cannot each have a slot of a useful
  // width wraps into more rows.
  const bands = [
    { lane: null as string | null, ids: input.nodes.filter((node) => !node.group).map((node) => node.id) },
    ...input.groups.map((group) => ({ lane: group.id as string | null, ids: input.nodes.filter((node) => node.group === group.id).map((node) => node.id) })),
  ].filter((band) => band.ids.length > 0);
  const longestWord = Math.max(...input.nodes.flatMap((node) => node.label.split(" ").map(nameWidth)));
  const minSlot = Math.max(Math.round(72 * k), Math.min(longestWord, 120 * k) + 2 * o.padX + o.gap);
  const fit = Math.max(1, Math.floor((W - labelW) / minSlot));
  const rows: { band: number; ids: string[] }[] = [];
  bands.forEach((band, b) => {
    // A band that wraps splits evenly: six nodes four to a row make two rows of three.
    const per = Math.ceil(band.ids.length / Math.ceil(band.ids.length / fit));
    for (let i = 0; i < band.ids.length; i += per) rows.push({ band: b, ids: band.ids.slice(i, i + per) });
  });
  const K = Math.max(...rows.map((row) => row.ids.length), Math.min(3, fit));
  const colW = (W - labelW) / K;
  // Slots: each row in turn, lanes first, takes the increasing set of slots that moves it least from the average slot
  // of its neighbours already placed. The search is bounded by the slots (at most 24 nodes a row).
  const slot = new Map<string, number>();
  const placeRow = (ids: string[]) => {
    const want = ids.map((id, i) => {
      const placed = [...(neighbours.get(id) ?? [])].filter((other) => slot.has(other)).map((other) => slot.get(other) as number);
      return { id, i, w: placed.length ? placed.reduce((a, b) => a + b, 0) / placed.length : null as number | null };
    });
    let prev = -1;
    for (const it of want) {
      if (it.w === null) it.w = prev + 1;
      prev = it.w;
    }
    want.sort((a, b) => (a.w as number) - (b.w as number) || a.i - b.i);
    // The least total move for an increasing choice of slots, by dynamic programming over slots.
    const n = want.length;
    const cost: number[][] = Array.from({ length: n + 1 }, () => new Array(K + 1).fill(Infinity));
    const take: boolean[][] = Array.from({ length: n + 1 }, () => new Array(K + 1).fill(false));
    for (let c = 0; c <= K; c++) cost[n][c] = 0;
    for (let i = n - 1; i >= 0; i--) {
      for (let c = K - 1; c >= 0; c--) {
        const skip = cost[i][c + 1];
        const use = Math.abs(c - (want[i].w as number)) + cost[i + 1][c + 1];
        if (K - c >= n - i && use <= skip) {
          cost[i][c] = use;
          take[i][c] = true;
        } else cost[i][c] = skip;
      }
    }
    let c = 0;
    for (let i = 0; i < n; i++) {
      while (!take[i][c]) c++;
      slot.set(want[i].id, c);
      c++;
    }
  };
  for (const row of rows.filter((r) => bands[r.band].lane !== null)) placeRow(row.ids);
  for (const row of rows.filter((r) => bands[r.band].lane === null)) placeRow(row.ids);

  // Node sizes: icon before the name, on one line or two; when some name cannot sit beside its icon even on two lines,
  // every icon sits over its name.
  const maxW = Math.min(176 * k, colW - o.gap);
  const nodes = input.nodes.map((node) => {
    const extra = (node.icon ? icon : 0) + countWidth(node.count) + 2 * o.padX;
    if (nameWidth(node.label) + extra <= maxW || !node.label.includes(" ")) return { node, lines: [node.label], w: nameWidth(node.label) + extra };
    const lines = halves(node.label);
    return { node, lines, w: Math.max(...lines.map(nameWidth)) + extra };
  });
  const stacked = nodes.some((entry) => entry.w > maxW);
  const sizes = new Map<string, { w: number; h: number; lines: string[] }>();
  for (const entry of nodes) {
    if (!stacked) {
      sizes.set(entry.node.id, { lines: entry.lines, w: Math.min(maxW, Math.max(entry.w, o.narrow ? 0 : 112 * k)), h: 2 * o.padY + lineH * entry.lines.length });
      continue;
    }
    const room = Math.max(24, maxW - 2 * o.padX);
    const one = nameWidth(entry.node.label) + countWidth(entry.node.count) + 2 * o.padX;
    const lines = one <= maxW || !entry.node.label.includes(" ") ? wrapText(entry.node.label, room - countWidth(entry.node.count), 1, nameWidth) : wrapText(entry.node.label, room, 3, nameWidth);
    const w = Math.min(maxW, Math.max(...lines.map((line, i) => nameWidth(line) + (i === lines.length - 1 ? countWidth(entry.node.count) : 0))) + 2 * o.padX);
    sizes.set(entry.node.id, { lines, w, h: 2 * o.padY + (entry.node.icon ? iconStack : 0) + lineH * lines.length });
  }

  // Rows top to bottom: a lane's band holds its rows with 16 px of room above and below (30 above when its name sits
  // there), the band apart from the next by 12, and the row of nodes outside any lane 28 above the first band.
  const padTop = o.narrow ? Math.round(30 * k) : 16;
  const padBot = o.narrow ? 12 : 16;
  const rowGap = 20;
  let y = 4;
  const rowY: { y: number; h: number }[] = [];
  const lanes: (Box & { id: string; name: string })[] = [];
  bands.forEach((band, b) => {
    const mine = rows.map((row, r) => ({ row, r })).filter(({ row }) => row.band === b);
    if (band.lane === null) {
      for (const { row, r } of mine) {
        const h = Math.max(...row.ids.map((id) => (sizes.get(id) as { h: number }).h));
        rowY[r] = { y, h };
        y += h + 28;
      }
      return;
    }
    const top = y;
    y += padTop;
    mine.forEach(({ row, r }, i) => {
      const h = Math.max(...row.ids.map((id) => (sizes.get(id) as { h: number }).h));
      rowY[r] = { y, h };
      y += h + (i < mine.length - 1 ? rowGap : 0);
    });
    y += padBot;
    lanes.push({ id: band.lane, x: 0, y: top, w: W, h: y - top, name: "" });
    y += 12;
  });
  const placedNodes: Record<string, Box & { row: number; lines: string[] }> = {};
  rows.forEach((row, r) => {
    for (const id of row.ids) {
      const s = sizes.get(id) as { w: number; h: number; lines: string[] };
      const cx = labelW + colW * ((slot.get(id) as number) + 0.5);
      placedNodes[id] = { x: Math.round(cx - s.w / 2), y: Math.round(rowY[r].y + (rowY[r].h - s.h) / 2), w: s.w, h: s.h, row: r, lines: s.lines };
    }
  });
  const rowsEnd = (lanes.length ? y - 12 : y - 28) + 6;
  // In a narrow figure a lane's name sits in its band's top room: arrows keep above it as they cross between bands.
  const nameTop = new Map<number, number>();
  if (o.narrow) {
    bands.forEach((band, b) => {
      if (band.lane === null) return;
      const first = rows.findIndex((row) => row.band === b);
      const lane = lanes.find((one) => one.id === band.lane);
      if (first > 0 && lane) nameTop.set(first - 1, lane.y + Math.round(9 * k) - 2);
    });
  }
  const edges = routeFlow(input, placedNodes, rowY, colW, labelW, K, nameTop);
  for (const lane of lanes) {
    const label = input.groups.find((group) => group.id === lane.id)?.label ?? "";
    let room = labelW - 14 - 6;
    if (o.narrow) {
      // Up to the first arrow that comes down or up through the name's line.
      const y0 = lane.y + Math.round(9 * k);
      const y1 = lane.y + Math.round(22 * k);
      const xs = edges.flatMap((edge) => edge.points.slice(1).flatMap((point, i) => {
        const [x1, ya] = edge.points[i];
        const [x2, yb] = point;
        return Math.abs(x1 - x2) < 0.5 && Math.min(ya, yb) < y1 && y0 < Math.max(ya, yb) ? [x1] : [];
      }));
      room = Math.min(W - 24, Math.min(W, ...xs.filter((x) => x > 12)) - 12 - 8);
    }
    lane.name = room >= laneWidth("Mm…") ? wrapText(label, room, 1, laneWidth)[0] : "";
  }
  // The drawing holds every edge, a detour under the last row too.
  const height = Math.max(rowsEnd, ...edges.flatMap((edge) => edge.points.map(([, py]) => py + 4)));
  return { width: W, height, stacked, namesAbove: o.narrow, lanes, nodes: placedNodes, edges };
}

/** Orthogonal routes: across between neighbours in a row, else down or up between rows through the gaps. */
function routeFlow(input: FlowInput, nodes: Record<string, Box & { row: number }>, rowY: { y: number; h: number }[], colW: number, labelW: number, K: number, nameTop: Map<number, number>) {
  // The ends that share one side of a node, spread 14 px apart in the order of their other ends.
  const sides = new Map<string, number[]>();
  const add = (key: string, n: number) => sides.set(key, [...(sides.get(key) ?? []), n]);
  const kind = input.edges.map((edge) => {
    const a = nodes[edge.from];
    const b = nodes[edge.to];
    return a.row === b.row ? "same" : b.row > a.row ? "down" : "up";
  });
  input.edges.forEach((edge, n) => {
    if (kind[n] === "same") return;
    add(`${edge.from}:${kind[n] === "down" ? "bottom" : "top"}`, n);
    add(`${edge.to}:${kind[n] === "down" ? "top" : "bottom"}`, n);
  });
  const port = (id: string, side: "top" | "bottom", n: number) => {
    const key = `${id}:${side}`;
    const list = [...(sides.get(key) ?? [])].sort((p, q) => {
      const other = (m: number) => nodes[input.edges[m].from === id ? input.edges[m].to : input.edges[m].from];
      return other(p).x + other(p).w / 2 - (other(q).x + other(q).w / 2) || p - q;
    });
    const b = nodes[id];
    return b.x + b.w / 2 + spread(list.length, list.indexOf(n), 14, b.w);
  };
  const boxes = Object.entries(nodes);
  const clear = (points: Point[], a: string, b: string) => !boxes.some(([id, box]) => id !== a && id !== b && crosses(points, rectOf(box), 2));
  // Horizontal tracks in the gap under each row, 6 px apart where their runs overlap.
  const gapTracks = new Map<number, { x0: number; x1: number; level: number }[]>();
  const gapY = (r: number, x0: number, x1: number) => {
    const next = rowY[r + 1];
    const bottom = rowY[r].y + rowY[r].h;
    // The gap ends at the next row, or above the next band's name when it sits there.
    const end = next ? Math.min(next.y, nameTop.get(r) ?? next.y) : bottom + 24;
    const base = (bottom + end) / 2;
    // Each level keeps 4 px from what is on either side of the gap.
    const room = (end - bottom) / 2 - 4;
    const used = gapTracks.get(r) ?? [];
    const lo = Math.min(x0, x1) - 6;
    const hi = Math.max(x0, x1) + 6;
    const level = [0, -6, 6, -12, 12, -18, 18].filter((offset) => Math.abs(offset) <= room).find((offset) => !used.some((run) => run.level === offset && run.x0 < hi && lo < run.x1)) ?? 0;
    used.push({ x0: lo, x1: hi, level });
    gapTracks.set(r, used);
    return base + level;
  };
  const picker = routePicker(nodes, Math.max(...Object.values(nodes).map((node) => node.x + node.w)) + colW);
  // The lines between slots: the outer two keep 2 px inside the drawing's sides, so an edge along one is drawn inside.
  const right = labelW + colW * K;
  const lineAt = (s: number) => Math.min(right - 2, Math.max(2, labelW + colW * s));
  const columnLine = (x: number) => lineAt(Math.max(0, Math.min(K, Math.round((x - labelW) / colW))));
  return input.edges.map((edge, n) => {
    const a = nodes[edge.from];
    const b = nodes[edge.to];
    if (kind[n] === "same") {
      const y = a.y + a.h / 2;
      const right = b.x > a.x;
      const straight: Point[] = [[right ? a.x + a.w : a.x, y], [right ? b.x - 1 : b.x + b.w + 1, y]];
      if (clear(straight, edge.from, edge.to)) return { points: straight };
      // Another node of the row is in the way: under the row and up into the target.
      const ty = gapY(a.row, a.x, b.x);
      const sx = a.x + a.w / 2;
      const tx = b.x + b.w / 2;
      return { points: [[sx, a.y + a.h], [sx, ty], [tx, ty], [tx, b.y + b.h + 1]] as Point[] };
    }
    const down = kind[n] === "down";
    let sx = port(edge.from, down ? "bottom" : "top", n);
    let tx = port(edge.to, down ? "top" : "bottom", n);
    const sy = down ? a.y + a.h : a.y;
    const ty = down ? b.y - 1 : b.y + b.h + 1;
    if (Math.abs(sx - tx) < 18 && sx >= b.x + 10 && sx <= b.x + b.w - 10) tx = sx;
    else if (Math.abs(sx - tx) < 18 && tx >= a.x + 10 && tx <= a.x + a.w - 10) sx = tx;
    if (Math.abs(sx - tx) < 1) {
      const straight: Point[] = [[sx, sy], [tx, ty]];
      if (clear(straight, edge.from, edge.to)) return { points: straight };
    }
    // Between neighbouring rows, across the middle of the gap between their tallest nodes, which a short node beside a
    // tall one does not reach; between rows further apart, halfway between the two ends. Either way only when it
    // passes no node.
    const upper = Math.min(a.row, b.row);
    const midY = Math.abs(a.row - b.row) === 1 ? (rowY[upper].y + rowY[upper].h + rowY[upper + 1].y) / 2 : down ? (a.y + a.h + b.y) / 2 : (b.y + b.h + a.y) / 2;
    const plain: Point[] = [[sx, sy], [sx, midY], [tx, midY], [tx, ty]];
    if (clear(plain, edge.from, edge.to)) return { points: plain };
    // Across rows with nodes between: into the gap next to the source's row, along it to a line between two slots,
    // along that line past the rows between, then along the gap next to the target's row and into it. The first line
    // that passes no node is taken, nearest the middle of the two ends first.
    const first = down ? gapY(a.row, sx, columnLine(sx)) : gapY(a.row - 1, sx, columnLine(sx));
    const last = down ? gapY(b.row - 1, tx, columnLine(sx)) : gapY(b.row, tx, columnLine(sx));
    const lines = Array.from({ length: K + 1 }, (_, s) => lineAt(s)).sort((p, q) => Math.abs(p - (sx + tx) / 2) - Math.abs(q - (sx + tx) / 2));
    const candidates = lines.map((cx): Point[] => [[sx, sy], [sx, first], [cx, first], [cx, last], [tx, last], [tx, ty]]);
    return { points: picker.take(candidates, edge.from, edge.to) };
  });
}
