// The figure replies of the mock provider: one render_ui call per `[qa:fig-...]` tag, from the fixtures in
// scripts/qa/fixtures/figures/, with the pacing a tag asks for. mock-provider.mjs streams what `figureCall` returns.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, "fixtures", "figures");
const read = (file) => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));

export const FIGURE_FIXTURES = {
  line: read("01-line.json"),
  bar: read("02-bar.json"),
  parts: read("03-parts.json"),
  states: read("04-states.json"),
  flow: read("05-flow.json"),
  steps: read("06-steps.json"),
  sequence: read("11-sequence.json"),
  quiz: read("07-quiz.json"),
  cards: read("08-cards.json"),
  compare: read("09-compare.json"),
  timeline: read("10-timeline.json"),
  plot: read("12-plot.json"),
  invalid: read("14-invalid.json"),
};

/** Model text that looks like markup: every renderer must show it as text. */
export const HOSTILE = ["<img src=x onerror=alert(1)>", '"><svg onload=x>', "javascript:alert(1)", "</text><script>"];

/** The diagrams and the lessons: each has an instant tag, a slow one, one that stalls after the head and one that drops. */
const DIAGRAMS = ["states", "flow", "steps", "sequence"];
/** The quiz, the deck, the comparison, the timeline and the plot (slice 25c). */
export const LESSONS = ["quiz", "cards", "compare", "timeline", "plot"];
const diagramTags = Object.fromEntries([...DIAGRAMS, ...LESSONS].flatMap((name) => ["", "-slow", "-stall", "-cut"].map((suffix) => [`fig-${name}${suffix}`, FIGURE_FIXTURES[name]])));
export const STRESS_FIXTURES = Object.fromEntries(
  fs.readdirSync(path.join(dir, "stress")).filter((file) => file.endsWith(".json")).sort().map((file) => [file.slice(0, -5), read(path.join("stress", file))]),
);
// The stress set is larger than one call may be (100,000 characters), so it comes as two calls in one reply, each about
// half of it by size: one page still holds every stress figure.
const stressHalves = (() => {
  const halves = [{}, {}];
  const sizes = [0, 0];
  for (const [name, spec] of Object.entries(STRESS_FIXTURES).sort(([, p], [, q]) => JSON.stringify(q).length - JSON.stringify(p).length)) {
    const half = sizes[0] <= sizes[1] ? 0 : 1;
    halves[half][name] = spec;
    sizes[half] += JSON.stringify(spec).length;
  }
  return halves;
})();

/** A Card whose children are the given one-element specs, each figure once. */
function cardOf(title, specs) {
  const elements = { card: { type: "Card", props: { title, description: null }, children: [] } };
  for (const [name, spec] of Object.entries(specs)) {
    const key = `${name.replace(/[^A-Za-z0-9_-]/g, "")}`;
    elements[key] = spec.elements[spec.root];
    elements.card.children.push(key);
  }
  return { root: "card", elements };
}

const chart = (props) => ({ root: "chart", elements: { chart: { type: "Chart", props, children: [] } } });

function lineRows(count, columns = 2) {
  return Array.from({ length: count }, (_, i) => [i, ...Array.from({ length: columns - 1 }, (_, k) => Math.round(1000 + 300 * Math.sin(i / (5 + k)) + i * (k + 1)))]);
}

function bigLine(count) {
  return chart({ kind: "line", title: `${count} rows`, columns: [{ key: "x", label: "Step" }, { key: "y", label: "Value" }], x: "x", y: ["y"], rows: lineRows(count) });
}

// A valid 500-row, 8-column line chart near the 100,000-character cap: numbers with every digit a double keeps.
function maxLine() {
  const columns = [{ key: "x", label: "Step" }, ...Array.from({ length: 7 }, (_, k) => ({ key: `c${k}`, label: `Column ${k + 1}` }))];
  const rows = Array.from({ length: 500 }, (_, i) => [i, ...Array.from({ length: 7 }, (_, k) => -(999_999_999_000 - i * 1_000_003.123456 - k * 77_777.654321))]);
  return chart({ kind: "line", title: "The largest chart", columns, x: "x", y: ["c0", "c1", "c2", "c3"], rows });
}

// #407: layers of elements that each list every element of the next layer.
function layers(depth, width, leaf) {
  const elements = {};
  const name = (layer, i) => `l${layer}_${i}`;
  for (let layer = 0; layer < depth; layer++) {
    const count = layer === 0 ? 1 : width;
    for (let i = 0; i < count; i++) {
      const last = layer === depth - 1;
      elements[name(layer, i)] = last
        ? leaf
        : { type: "Card", props: { title: `Layer ${layer + 1}` }, children: Array.from({ length: width }, (_, j) => name(layer + 1, j)) };
    }
  }
  return { root: name(0, 0), elements };
}

const metric = { type: "Metric", props: { label: "Leaf", value: 1 }, children: [] };

/** The arguments of each figure tag, as the text the mock streams. */
export function figureArgs(scenario) {
  const spec = {
    "fig-line": FIGURE_FIXTURES.line,
    "fig-bar": FIGURE_FIXTURES.bar,
    "fig-parts": FIGURE_FIXTURES.parts,
    "fig-line-slow": FIGURE_FIXTURES.line,
    "fig-bar-slow": FIGURE_FIXTURES.bar,
    "fig-parts-slow": FIGURE_FIXTURES.parts,
    "fig-line-stall": FIGURE_FIXTURES.line,
    // A line chart whose caption fits one line at every width, and a bar chart with no note: nothing in their data
    // decides their height, so the drawing is as tall as the frame.
    "fig-line-short-slow": chart({ ...FIGURE_FIXTURES.line.elements.line.props, caption: "US dollars" }),
    "fig-bar-plain-slow": chart({ ...FIGURE_FIXTURES.bar.elements.bar.props, caption: "US dollars", annotations: [{ kind: "mean" }] }),
    // A line chart with no scales field: its one scale is the default.
    "fig-line-one-scale": chart({ ...FIGURE_FIXTURES.line.elements.line.props, scales: null }),
    // The note on the tallest bar, so it needs room above the plot.
    "fig-bar-note-slow": chart({ ...FIGURE_FIXTURES.bar.elements.bar.props, annotations: [{ kind: "mean" }, { kind: "point", x: "Q4", label: "Best quarter: the launch and the holiday sales both landed in it" }] }),
    "fig-line-cut": FIGURE_FIXTURES.line,
    "fig-partial-number": chart({ ...FIGURE_FIXTURES.bar.elements.bar.props, rows: [["Q1", 12], ["Q2", 14], ["Q3", 9], ["Q4", 16]], format: { kind: "number" }, annotations: [{ kind: "mean" }] }),
    "fig-invalid": FIGURE_FIXTURES.invalid,
    "fig-diamond": layers(40, 2, metric),
    "fig-diamond-wide": layers(8, 3, metric),
    "fig-diamond-ok": { root: "top", elements: {
      top: { type: "Card", props: { title: "Two parents" }, children: ["left", "right"] },
      left: { type: "Card", props: { title: "Left" }, children: ["shared"] },
      right: { type: "Card", props: { title: "Right" }, children: ["shared"] },
      shared: FIGURE_FIXTURES.bar.elements.bar,
    } },
    // A Metric root and a Card no element reaches that lists itself: a model's call is refused for the loop.
    "fig-unused-loop": { root: "m", elements: {
      m: { type: "Metric", props: { label: "Shipped", value: 7 }, children: [] },
      loop: { type: "Card", props: { title: "Never drawn" }, children: ["loop"] },
    } },
    // A log scale over a value above 0 that a double cannot halve: the axis would have no positive end.
    "fig-log-tiny": chart({ kind: "line", title: "Too small for a log axis", columns: [{ key: "x", label: "X" }, { key: "y", label: "Y" }], x: "x", y: ["y"], scales: ["log"], rows: [[0, 5e-324], [1, 5e-324]] }),
    // A table whose first cell is one long unbroken word, with more columns than a phone shows at once.
    "fig-table-sticky": { root: "t", elements: { t: { type: "Table", props: {
      columns: ["Item", "January", "February", "March", "April", "May"],
      rows: [["Pneumonoultramicroscopicsilicovolcanoconiosis-and-its-whole-family", 1200, 1350, 1100, 1480, 1520], ["Rent", 900, 900, 900, 900, 900]],
    }, children: [] } } },
    "fig-huge-text": chart({ kind: "line", title: "Too long", caption: "x".repeat(100_001), columns: [{ key: "x", label: "X" }, { key: "y", label: "Y" }], x: "x", y: ["y"], rows: [[0, 1], [1, 2]] }),
    "fig-big": bigLine(500),
    "fig-big-over": bigLine(501),
    "fig-max": maxLine(),
    "fig-share": FIGURE_FIXTURES.line,
    "fig-below": FIGURE_FIXTURES.line,
    // A state machine, a paragraph, then a flow: content below a diagram whose height its data decides.
    "fig-below-diagrams": FIGURE_FIXTURES.states,
    // A sequence, a paragraph, then a lesson: the other two figures whose height their data decides.
    "fig-below-lessons": FIGURE_FIXTURES.sequence,
    // Four figures of slice 25c, each after a paragraph but the first, one model step each (a fifth step answers in
    // text); and the plot with the reply's closing line under it.
    "fig-below-learn": FIGURE_FIXTURES.quiz,
    "fig-below-plot": FIGURE_FIXTURES.plot,
    // A five-step lesson, and after an edit the same call id with two steps, as a provider that numbers its calls sends.
    "fig-replace": FIGURE_FIXTURES.steps,
    "fig-replace-short": shorterLesson(2),
    // Three actors, two messages in the middle that say nothing, and states that change: the app goes from Idle to Ready.
    "fig-sequence-quiet": { root: "q", elements: { q: { type: "Sequence", props: {
      title: "Pairing a lamp",
      intro: "The app is idle and the lamp is off.",
      actors: [{ id: "app", label: "App", state: "Idle" }, { id: "hub", label: "Hub" }, { id: "lamp", label: "Lamp", state: "Off" }],
      messages: [
        { from: "app", to: "hub", label: "pair", states: [{ actor: "app", state: "Ready" }], say: "The app asks the hub to pair and is ready." },
        { from: "hub", to: "lamp", label: "wake", states: [{ actor: "lamp", state: "On" }] },
        { from: "lamp", to: "hub", label: "ack" },
        { from: "hub", to: "app", label: "done", say: "The hub tells the app that the lamp is on." },
      ],
    }, children: [] } } },
    ...diagramTags,
    // Each diagram and the lesson with model text that looks like markup in every label they draw.
    "fig-diagrams-hostile": cardOf("Hostile labels", {
      states: { root: "s", elements: { s: { type: "StateMachine", props: { title: HOSTILE[0], initial: "a", states: [{ id: "a", label: HOSTILE[1] }, { id: "b", label: HOSTILE[2], kind: "done", final: true }], transitions: [{ from: "a", to: "b", event: HOSTILE[3] }] }, children: [] } } },
      flow: { root: "f", elements: { f: { type: "Flow", props: { title: HOSTILE[1], groups: [{ id: "g", label: HOSTILE[3] }], nodes: [{ id: "a", label: HOSTILE[0].slice(0, 40), group: "g", detail: HOSTILE[2] }, { id: "b", label: HOSTILE[1].slice(0, 40), kind: "server" }], edges: [{ from: "a", to: "b" }], path: { label: HOSTILE[2], nodes: ["a", "b"] } }, children: [] } } },
      steps: { root: "t", elements: { t: { type: "Steps", props: { title: HOSTILE[2], cells: ["<b>", "</p>", 3], steps: [{ text: HOSTILE[0], pointers: [{ name: "<i>", at: 0 }] }, { text: HOSTILE[3], found: 1 }] }, children: [] } } },
      sequence: { root: "q", elements: { q: { type: "Sequence", props: { title: HOSTILE[3], intro: HOSTILE[1], actors: [{ id: "a", label: HOSTILE[0].slice(0, 24), state: "<s>" }, { id: "b", label: "B" }], messages: [{ from: "a", to: "b", label: HOSTILE[2].slice(0, 24), values: HOSTILE[1], say: HOSTILE[3] }] }, children: [] } } },
    }),
    // The quiz, the deck, the comparison, the timeline and the plot with model text that looks like markup in every
    // label they draw.
    "fig-lessons-hostile": cardOf("Hostile lessons", {
      quiz: { root: "q", elements: { q: { type: "Quiz", props: { title: HOSTILE[0], questions: [{ prompt: HOSTILE[1], choices: [HOSTILE[2], HOSTILE[3]], answer: 0, explain: HOSTILE[0] }] }, children: [] } } },
      cards: { root: "c", elements: { c: { type: "Flashcards", props: { title: HOSTILE[1], front: HOSTILE[2], back: HOSTILE[3], cards: [{ front: HOSTILE[0], back: HOSTILE[1], example: HOSTILE[2] }] }, children: [] } } },
      compare: { root: "m", elements: { m: { type: "Compare", props: { title: HOSTILE[2], options: [{ id: "a", name: HOSTILE[3] }, { id: "b", name: HOSTILE[0] }], criteria: [{ label: HOSTILE[1], values: [HOSTILE[2], HOSTILE[3]], best: "a" }], verdict: { option: "a", reason: HOSTILE[0] } }, children: [] } } },
      timeline: { root: "t", elements: { t: { type: "Timeline", props: { title: HOSTILE[3], range: ["1961", "1973"], kinds: [{ id: "k", label: HOSTILE[0] }], events: [{ date: "1969-07-20", title: HOSTILE[1], kind: "k", detail: HOSTILE[2] }, { date: "1970", title: HOSTILE[3] }] }, children: [] } } },
      plot: { root: "p", elements: { p: { type: "Plot", props: { title: HOSTILE[0], x: [0, 6.283185307], functions: [{ expr: "sin(x)", label: HOSTILE[1] }], params: [{ name: "k", label: HOSTILE[2], min: 0, max: 2, value: 1 }], readout: { label: HOSTILE[3], expr: "2*pi/k" } }, children: [] } } },
    }),
    "fig-gallery": cardOf("Every figure", { line: FIGURE_FIXTURES.line, bar: FIGURE_FIXTURES.bar, parts: FIGURE_FIXTURES.parts, ...Object.fromEntries([...DIAGRAMS, ...LESSONS].map((name) => [name, FIGURE_FIXTURES[name]])) }),
    // The five figures of slice 25c on one page, so one load serves every check of figures-lessons.
    "fig-lessons": cardOf("Every lesson", Object.fromEntries(LESSONS.map((name) => [name, FIGURE_FIXTURES[name]]))),
    // Review edges of the five: a quiz and a deck to hold keys on, a timeline whose labels share tiers and a date, and
    // a plot whose last function is x*k on a slider of thousandths, over a pi range, with a curve at +-1.7e308.
    "fig-lessons-edges": cardOf("Edges", {
      quiz: { root: "q", elements: { q: { type: "Quiz", props: { title: "Held keys", questions: [{ prompt: "Which planet is largest?", choices: ["Jupiter", "Mars", "Venus"], answer: 0, explain: "Jupiter holds more mass than the rest together." }, { prompt: "Which planet is closest to the Sun?", choices: ["Earth", "Mercury"], answer: 1, explain: "Mercury orbits closest." }] }, children: [] } } },
      cards: { root: "c", elements: { c: { type: "Flashcards", props: { title: "Two words", cards: [{ front: "gato", back: "cat" }, { front: "perro", back: "dog" }] }, children: [] } } },
      timeline: { root: "t", elements: { t: { type: "Timeline", props: { title: "Close dates", range: ["2000", "2000"], events: [
        { date: "2000-03-01", title: "The first long mission leaves", detail: "It leaves at dawn." },
        { date: "2000-03-04", title: "The second long mission leaves" },
        { date: "2000-03-08", title: "Gamma docks with the station" },
        { date: "2000-03-08", title: "Delta docks with the station" },
        { date: "2000-03-12", title: "The fifth long mission returns" },
      ] }, children: [] } } },
      plot: { root: "p", elements: { p: { type: "Plot", props: { title: "Edges", x: [-1, 2], xTicks: "pi", functions: [{ expr: "x/abs(x)*1000000^51*170", label: "huge" }, { expr: "x*k" }], params: [{ name: "k", min: 0, max: 0.1, step: 0.001, value: 0 }] }, children: [] } } },
    }),
    "fig-stress": cardOf("Stress", stressHalves[0]),
    "fig-untitled": cardOf("Untitled", Object.fromEntries(["line", "bar", "parts", ...DIAGRAMS, ...LESSONS].map((name) => {
      const spec = structuredClone(FIGURE_FIXTURES[name]);
      delete spec.elements[spec.root].props.title;
      return [name, spec];
    }))),
  }[scenario];
  if (spec) return JSON.stringify(spec);
  // JSON.parse keeps these keys as own properties; an object literal would not.
  if (scenario === "fig-proto") return '{"root":"constructor","elements":{"constructor":{"type":"Chart","props":{"kind":"bar","title":"Proto"},"children":[]}}}';
  if (scenario === "fig-proto-child") return '{"root":"card","elements":{"card":{"type":"Card","props":{"title":"Proto child"},"children":["__proto__"]},"__proto__":{"type":"Metric","props":{"label":"x","value":1},"children":[]}}}';
  return null;
}

/** Where the head of a figure call ends: just past the root element's title, or its kind, or its type. */
export function headEnd(args) {
  for (const key of ['"title":', '"kind":', '"type":']) {
    const at = args.indexOf(key);
    if (at < 0) continue;
    const value = args.indexOf('"', at + key.length);
    const close = args.indexOf('"', value + 1);
    if (value >= 0 && close > value) return close + 1;
  }
  return Math.min(args.length, 64);
}

/** How a tag paces its stream: chunk size, delay, pauses after given offsets, and whether it drops the connection. */
export function figurePacing(scenario, args) {
  const head = headEnd(args);
  if (scenario.endsWith("-slow")) return { step: 4, every: 30, pauses: [{ at: head, ms: 600 }] };
  if (scenario.endsWith("-stall")) return { step: 48, every: 1, pauses: [{ at: head, ms: 4_000 }] };
  if (scenario.endsWith("-cut")) return { step: 48, every: 1, pauses: [], cutAt: head };
  if (scenario === "fig-partial-number") {
    const cuts = ['["Q3",9', '["Q4",16'].map((text) => args.indexOf(text) + text.length);
    return { step: 4, every: 20, pauses: cuts.map((at) => ({ at, ms: 800 })) };
  }
  if (scenario === "fig-max" || scenario === "fig-huge-text") return { step: 400, every: 1, pauses: [] };
  return { step: 48, every: 1, pauses: [] };
}

/** The second figure of `[qa:fig-below]`, after the first figure's result and a paragraph. */
export const BELOW_TEXT = "The balance grows faster each decade, because each year adds interest on the interest before it.";
export const BELOW_SECOND = FIGURE_FIXTURES.bar;

/** The figures after the first, each after the paragraph, by tag. */
export const BELOW_AFTER = {
  "fig-below": [BELOW_SECOND],
  "fig-below-diagrams": [FIGURE_FIXTURES.flow],
  "fig-below-lessons": [FIGURE_FIXTURES.steps],
  "fig-below-learn": [FIGURE_FIXTURES.cards, FIGURE_FIXTURES.compare, FIGURE_FIXTURES.timeline],
  "fig-below-plot": [],
  "fig-stress": [cardOf("Stress, continued", stressHalves[1])],
};

/** The tags whose replies share one call id, so a reply on another branch reuses it. */
export const SHARED_CALL_ID = { "fig-replace": "call_fig_replace", "fig-replace-short": "call_fig_replace" };

function shorterLesson(count) {
  const spec = structuredClone(FIGURE_FIXTURES.steps);
  const props = spec.elements[spec.root].props;
  props.title = `${props.title}, in ${count} steps`;
  props.steps = props.steps.slice(0, count);
  return spec;
}
