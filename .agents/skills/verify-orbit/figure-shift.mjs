// The rule a streamed figure follows when its drawing replaces its frame (docs/slices/25.md, "Layout shift"). The top
// edge never moves. The height changes at most once, at the swap, and only by the part the data decides: a bar chart's
// note (its room above the plot), each line a caption wraps beyond the one the frame holds, and the Parts list a narrow
// figure shows (its margin and its rows). Everything else keeps the frame's height.
//
// `samples` are the figure's size each time it changed (state, height and top relative to its message), `facts` are
// read from the drawn figure, so the allowance comes from what the figure drew and never from the code under test.
const EDGE = 0.5;
const same = (a, b) => Math.abs(a - b) <= EDGE;

// A diagram or a lesson lays out from its data (its states, lanes, cells, messages, questions, cards, rows, events or
// sliders), so its drawn height is the data's and may differ from the frame's by any amount: still once, at the swap,
// with the top edge where it was.
const DATA_HEIGHT = new Set(["states", "flow", "steps", "sequence", "quiz", "cards", "compare", "timeline", "plot"]);

export function shiftProblems({ samples, facts }) {
  const frames = samples.filter((sample) => sample.state === "frame");
  const drawn = samples.filter((sample) => sample.state === "ready");
  const top = [];
  const once = [];
  const amount = [];
  if (frames.length === 0 || drawn.length === 0) {
    once.push(`${frames.length} frame samples and ${drawn.length} drawing samples`);
    return { extra: 0, least: 0, most: 0, top, once, amount };
  }
  const tops = [...frames, ...drawn].map((sample) => sample.top);
  if (!same(Math.min(...tops), Math.max(...tops))) top.push(`top edge ${Math.min(...tops)} to ${Math.max(...tops)}`);
  const frameHeight = frames[0].height;
  if (!frames.every((sample) => same(sample.height, frameHeight))) once.push(`the frame changed height while it streamed: ${frames.map((sample) => sample.height).join(", ")}`);
  const drawnHeight = drawn[0].height;
  if (!drawn.every((sample) => same(sample.height, drawnHeight))) once.push(`the drawing changed height after the swap: ${drawn.map((sample) => sample.height).join(", ")}`);
  const extra = drawnHeight - frameHeight;
  if (DATA_HEIGHT.has(facts.kind)) return { extra, least: -Infinity, most: Infinity, top, once, amount };
  const list = facts.listHeight > 0 ? facts.listHeight + facts.listMargin : 0;
  const least = list;
  const most = (facts.captionLines - 1) * facts.captionLineHeight + (facts.kind === "bar" ? facts.noteHeight : 0) + list;
  if (extra < least - 1 || extra > most + 1) amount.push(`changed by ${extra} px, allowed ${least} to ${most} (caption ${facts.captionLines} lines, note ${facts.noteHeight}, list ${list})`);
  return { extra, least, most, top, once, amount };
}
