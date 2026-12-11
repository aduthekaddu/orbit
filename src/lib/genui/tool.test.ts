import assert from "node:assert/strict";
import { test } from "node:test";
import { asSchema } from "ai";
import { FIGURE_TYPES } from "./component-names";
import { ADVERTISED_COMPONENTS, FIGURES } from "./figures";
import { ARTIFACT_INSTRUCTIONS, RENDER_UI_SYSTEM, RENDER_UI_TOOL_DESCRIPTION } from "./prompt";
import { parseRenderSpec } from "./spec";
import { renderUiTool } from "./tool";

const options = { toolCallId: "call", messages: [], context: {} };

function run(input: unknown) {
  return Promise.resolve(renderUiTool.execute?.(input as never, options) as unknown as { ok: boolean; error?: string });
}

const repeating = {
  root: "card",
  elements: {
    card: { type: "Card", props: { title: "Notes" }, children: ["item"], repeat: { statePath: "/items" } },
    item: { type: "Text", props: { content: "x" }, children: [] },
  },
};

test("the tool does not tell the model that an element can repeat", async () => {
  const advertised = JSON.stringify(await asSchema(renderUiTool.inputSchema).jsonSchema);
  assert.doesNotMatch(advertised, /repeat/);
});

test("a repeat the model sends anyway is refused with the element named, not dropped", async () => {
  const checked = await asSchema(renderUiTool.inputSchema).validate?.(repeating);
  assert.equal(checked?.success, true);
  const result = await run(checked?.success ? checked.value : repeating);
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /elements\.card\.repeat/);
});

test("more than 2,000 elements from the model are refused", async () => {
  const elements = Object.fromEntries(Array.from({ length: 2001 }, (_, index) => [`t${index}`, { type: "Text", props: { content: "x" }, children: [] }]));
  const result = await run({ root: "t0", elements });
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /2,001 elements/);
});

test("an input the tool refuses is handed on from the schema check as it came, without a deep copy", async () => {
  const validate = asSchema(renderUiTool.inputSchema).validate;
  const elements = Object.fromEntries(Array.from({ length: 2001 }, (_, index) => [`t${index}`, { type: "Text", props: { content: "x" }, children: [] }]));
  for (const input of [repeating, { root: "t0", elements }]) {
    const checked = await validate?.(input);
    assert.equal(checked?.success && checked.value, input);
  }
  const fine = { root: "item", elements: { item: { type: "Text", props: { content: "x" }, children: [] } } };
  const checked = await validate?.(fine);
  assert.equal(checked?.success && checked.value !== fine, true, "a view the tool takes is parsed into a copy");
});

test("a view without a repeat passes", async () => {
  const result = await run({ root: "item", elements: { item: { type: "Text", props: { content: "x" }, children: [] } } });
  assert.equal(result.ok, true);
});

type Schema = { type?: string | string[]; properties?: Record<string, Schema>; additionalProperties?: Schema; items?: Schema; anyOf?: Schema[]; const?: unknown; required?: string[] };

async function advertised() {
  return (await asSchema(renderUiTool.inputSchema).jsonSchema) as Schema;
}

test("the advertised schema offers one branch per advertised component, and nothing else", async () => {
  const schema = await advertised();
  const branches = schema.properties?.elements?.additionalProperties?.anyOf ?? [];
  const names = branches.map((branch) => branch.properties?.type?.const);
  assert.deepEqual(names, [...ADVERTISED_COMPONENTS], `expected ${ADVERTISED_COMPONENTS.length} advertised branches, got ${branches.length ? names.join(", ") : "the open-record schema"}`);
  assert.doesNotMatch(JSON.stringify(schema), /"repeat"|"v":/);
});

test("the model reads root before elements, and type before props", async () => {
  const schema = await advertised();
  assert.deepEqual(Object.keys(schema.properties ?? {}), ["root", "elements"]);
  for (const branch of schema.properties?.elements?.additionalProperties?.anyOf ?? []) {
    assert.deepEqual(Object.keys(branch.properties ?? {}).slice(0, 2), ["type", "props"]);
  }
});

test("Card and the other accepted-only types are never offered or named", async () => {
  const contract = [RENDER_UI_SYSTEM, RENDER_UI_TOOL_DESCRIPTION, JSON.stringify(await advertised())].join("\n");
  for (const name of ["Card", "KeyValue", "List", "Text", "Button"]) {
    assert.doesNotMatch(contract, new RegExp(`\\b${name}\\b`), `the contract names ${name}`);
  }
});

test("every example the tool shows the model is accepted", () => {
  const examples = renderUiTool.inputExamples ?? [];
  assert.ok(examples.length >= FIGURE_TYPES.length, `expected an example per figure, got ${examples.length}`);
  for (const { input } of examples) {
    const parsed = parseRenderSpec(input, "new");
    assert.equal(parsed.ok, true, parsed.ok ? "" : parsed.error);
  }
});

test("every list the model reads says what it holds", async () => {
  // A tuple's item types live in prefixItems, which the lean schema does not keep: it would advertise `items: false`.
  const text = JSON.stringify(await advertised());
  const empty = [...text.matchAll(/"(\w+)":\{[^{}]*"items":false/g)].map((match) => match[1]);
  assert.deepEqual(empty, [], `lists advertised with no items: ${empty.join(", ")}`);
});

test("the system text names the length limits a real model overran: a caption's and a message's values", () => {
  // The lean schema leaves string lengths to the strict parser, so the model reads these two in the text.
  const sequence = FIGURES.Sequence.examples[0] as { root: string; elements: Record<string, { props: { caption?: string; messages: { values?: string }[] } }> };
  const withText = (caption: number, values: number) => {
    const spec = structuredClone(sequence);
    spec.elements[spec.root].props.caption = "x".repeat(caption);
    spec.elements[spec.root].props.messages[0].values = "x".repeat(values);
    return parseRenderSpec(spec, "new").ok;
  };
  assert.equal(withText(160, 60), true, "a 160-character caption and 60-character values are accepted");
  assert.equal(withText(161, 60) || withText(160, 61), false, "one character more is refused");
  // "Under 160" would exclude the 160th character, which admission accepts.
  assert.match(RENDER_UI_SYSTEM, /caption up to 160 characters/);
  assert.match(RENDER_UI_SYSTEM, /values up to 60 characters/);
});

test("the system text names what a real model overran on the five new figures: a verdict's reason, a product, elements as text", async () => {
  // figures-real on 25c: Compare refused for a reason over 200 characters, Plot for sin(2x), Timeline for elements sent as a string.
  const compare = structuredClone(FIGURES.Compare.examples[0]) as { root: string; elements: Record<string, { props: { verdict: { reason: string } } }> };
  const withReason = (length: number) => {
    const spec = structuredClone(compare);
    spec.elements[spec.root].props.verdict.reason = "x".repeat(length);
    return parseRenderSpec(spec, "new").ok;
  };
  assert.deepEqual([withReason(200), withReason(201)], [true, false], "a reason of 200 characters is accepted and 201 refused");
  assert.match(FIGURES.Compare.decision, /reason up to 200 characters/);
  assert.match(FIGURES.Plot.decision, /2\*x, not 2x/);
  assert.match(RENDER_UI_SYSTEM, /elements is an object, not a string/);
});

test("the contract states what admission holds numbers and cells to: whole indexes and counts, cells of up to 6 characters", async () => {
  const branches = (await advertised()).properties?.elements?.additionalProperties?.anyOf ?? [];
  const props = (type: string) => branches.find((branch) => branch.properties?.type?.const === type)?.properties?.props;
  const node = props("Flow")?.properties?.nodes?.items;
  const step = props("Steps")?.properties?.steps?.items;
  const whole = {
    "Flow node count": node?.properties?.count?.type,
    "Steps pointer at": step?.properties?.pointers?.items?.properties?.at?.type,
    "Steps window": step?.properties?.window?.items?.type,
    "Steps found": step?.properties?.found?.type,
  };
  assert.deepEqual(whole, Object.fromEntries(Object.keys(whole).map((key) => [key, "integer"])), "a field admission holds to whole numbers is advertised as a number");
  const flow = (count: number) => {
    const spec = structuredClone(FIGURES.Flow.examples[0]) as { root: string; elements: Record<string, { props: { nodes: { count?: number }[] } }> };
    spec.elements[spec.root].props.nodes[1].count = count;
    return parseRenderSpec(spec, "new").ok;
  };
  assert.equal(flow(2), true, "a count of 2 is accepted");
  assert.equal(flow(1.5), false, "a count of 1.5 is refused");
  const steps = (cell: string) => {
    const spec = structuredClone(FIGURES.Steps.examples[0]) as { root: string; elements: Record<string, { props: { cells: (string | number)[] } }> };
    spec.elements[spec.root].props.cells[0] = cell;
    return parseRenderSpec(spec, "new").ok;
  };
  assert.equal(steps("abcdef"), true, "a 6-character cell is accepted");
  assert.equal(steps("abcdefg"), false, "a 7-character cell is refused");
  assert.match(FIGURES.Steps.decision, /up to 6 characters/, "the Steps line names the cell limit");
  assert.ok(RENDER_UI_SYSTEM.includes(FIGURES.Steps.decision));
});

test("the contract the model reads is at most 14,000 characters", async () => {
  const size = [RENDER_UI_SYSTEM, RENDER_UI_TOOL_DESCRIPTION, JSON.stringify(await advertised()), JSON.stringify(renderUiTool.inputExamples ?? [])].join("").length;
  console.log(`render_ui contract: ${size} characters`);
  assert.ok(size <= 14_000, `the contract is ${size} characters`);
});

test("the artifact line keeps every built figure in render_ui", () => {
  assert.match(ARTIFACT_INSTRUCTIONS, /Do not use an artifact for a chart, a part-of-whole figure, a state machine, a flow diagram, a step-by-step lesson, a sequence diagram, a quiz, a deck of flashcards, a comparison, a timeline or a function plot; use render_ui\./);
});

test("each diagram and the lesson is offered with its own shape, not an open record", async () => {
  const schema = await advertised();
  const branches = schema.properties?.elements?.additionalProperties?.anyOf ?? [];
  for (const [type, fields] of [["StateMachine", ["initial", "states", "transitions"]], ["Flow", ["nodes", "edges"]], ["Steps", ["cells", "steps"]], ["Sequence", ["actors", "messages"]], ["Quiz", ["questions"]], ["Flashcards", ["cards"]], ["Compare", ["options", "criteria"]], ["Timeline", ["range", "events"]], ["Plot", ["x", "functions"]]] as const) {
    const props = branches.find((branch) => branch.properties?.type?.const === type)?.properties?.props;
    assert.deepEqual(props?.required, fields, `${type} is advertised as ${JSON.stringify(props)?.slice(0, 120)}`);
  }
});

test("the system text says when a figure helps, once per built figure", () => {
  for (const type of FIGURE_TYPES) assert.ok(RENDER_UI_SYSTEM.includes(FIGURES[type].decision) && FIGURES[type].decision.length > 0, `no decision sentence for ${type}`);
  assert.doesNotMatch(RENDER_UI_SYSTEM, /Card/);
});

test("a line chart's advertised rows hold numbers only, and its contract says x rises", async () => {
  const schema = await advertised();
  const chart = (schema.properties?.elements?.additionalProperties?.anyOf ?? []).find((branch) => branch.properties?.type?.const === "Chart");
  const line = (chart?.properties?.props?.anyOf ?? []).find((form) => (form.properties?.kind as { const?: unknown } | undefined)?.const === "line");
  const cell = (line?.properties?.rows as { items?: { items?: unknown } } | undefined)?.items?.items;
  assert.deepEqual(cell, { type: "number" }, `a line chart's row cell is advertised as ${JSON.stringify(cell)}`);
  assert.match(FIGURES.Chart.decision, /x .*number.*rises|rises.*number/i);
});

test("a bar chart's advertised notes keep their three forms, each with the fields it needs", async () => {
  const schema = await advertised();
  const chart = (schema.properties?.elements?.additionalProperties?.anyOf ?? []).find((branch) => branch.properties?.type?.const === "Chart");
  const bar = (chart?.properties?.props?.anyOf ?? []).find((form) => (form.properties?.kind as { const?: unknown } | undefined)?.const === "bar");
  const note = (bar?.properties?.annotations as { items?: { anyOf?: { properties?: Record<string, { const?: unknown }>; required?: string[] }[] } } | undefined)?.items;
  const forms = Object.fromEntries((note?.anyOf ?? []).map((form) => [String(form.properties?.kind?.const), [...(form.required ?? [])].sort()]));
  assert.deepEqual(forms, { mean: ["kind"], point: ["kind", "label", "x"], y: ["at", "kind", "label"] }, `a bar chart's note is advertised as ${JSON.stringify(note)}`);
});

test("the lessons, the comparison, the timeline and the plot advertise what admission holds them to", async () => {
  const branches = (await advertised()).properties?.elements?.additionalProperties?.anyOf ?? [];
  const props = (type: string) => branches.find((branch) => branch.properties?.type?.const === type)?.properties?.props as Record<string, unknown> | undefined;
  const at = (value: unknown, ...path: string[]) => path.reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], value);
  // A quiz's answer is a whole index; a pair is two values; a cell is text or a number; the ticks are named.
  assert.equal(at(props("Quiz"), "properties", "questions", "items", "properties", "answer", "type"), "integer", "a quiz's answer is advertised as a number");
  assert.deepEqual([at(props("Timeline"), "properties", "range", "minItems"), at(props("Timeline"), "properties", "range", "maxItems")], [2, 2], "a timeline's range is not advertised as two dates");
  for (const field of ["x", "y"]) assert.deepEqual([at(props("Plot"), "properties", field, "minItems"), at(props("Plot"), "properties", field, "maxItems")], [2, 2], `a plot's ${field} is not advertised as a pair`);
  assert.deepEqual(at(props("Plot"), "properties", "xTicks", "enum"), ["pi"]);
  const value = at(props("Compare"), "properties", "criteria", "items", "properties", "values", "items") as Record<string, unknown> | undefined;
  assert.ok(JSON.stringify(value)?.includes("string") && JSON.stringify(value)?.includes("number"), `a comparison's cell is advertised as ${JSON.stringify(value)}`);
  // What the lean schema leaves to the strict parse is said in each figure's line: the forms, the order, the grammar.
  assert.match(FIGURES.Quiz.decision, /index/);
  assert.match(FIGURES.Compare.decision, /one value per option/);
  assert.match(FIGURES.Timeline.decision, /YYYY, YYYY-MM or YYYY-MM-DD/);
  assert.match(FIGURES.Plot.decision, /sin cos tan sqrt abs exp ln log/);
  for (const type of ["Quiz", "Flashcards", "Compare", "Timeline", "Plot"] as const) assert.ok(RENDER_UI_SYSTEM.includes(FIGURES[type].decision), `${type}'s line is not in the system text`);
});

test("the examples for the new figures parse, one per figure", () => {
  for (const type of ["Quiz", "Flashcards", "Compare", "Timeline", "Plot"] as const) {
    assert.equal(FIGURES[type].examples.length >= 1, true, `no example for ${type}`);
    for (const example of FIGURES[type].examples) {
      const parsed = parseRenderSpec(example, "new");
      assert.equal(parsed.ok, true, `${type}: ${parsed.ok ? "" : parsed.error}`);
    }
  }
});

test("Compare's verdict reason is advertised with its 200-character limit", async () => {
  const schema = await advertised();
  const compare = (schema.properties?.elements?.additionalProperties?.anyOf ?? []).find((branch) => branch.properties?.type?.const === "Compare");
  const reason = (compare?.properties?.props?.properties?.verdict as { properties?: { reason?: { maxLength?: number } } } | undefined)?.properties?.reason;
  assert.equal(reason?.maxLength, 200, `the reason is advertised as ${JSON.stringify(reason)}`);
});

test("an element map a model sends as a JSON string is decoded once, checked as an object and stored as one", async () => {
  const validate = asSchema(renderUiTool.inputSchema).validate!;
  const spec = structuredClone(FIGURES.Timeline.examples[0]) as { root: string; elements: Record<string, unknown> };
  const checked = await validate({ root: spec.root, elements: JSON.stringify(spec.elements) });
  assert.equal(checked.success, true);
  const value = checked.success ? (checked.value as { elements: unknown }) : null;
  assert.deepEqual(value?.elements, spec.elements, "the decoded object is what goes on to execute and storage");
  const result = await run(value);
  assert.equal(result.ok, true, result.error);
  const stored = (result as unknown as { spec?: { elements?: unknown } }).spec?.elements;
  assert.deepEqual(stored && typeof stored, "object", "the accepted spec holds the map as an object");

  // The decoded object meets every check an object would: a bad element is refused with its name.
  const bad = { ...spec.elements, [spec.root]: { ...(spec.elements[spec.root] as object), type: "Nope" } };
  const refused = await run(((await validate({ root: spec.root, elements: JSON.stringify(bad) })) as { value?: unknown }).value);
  assert.equal(refused.ok, false);
  assert.match(refused.error ?? "", new RegExp(`elements\\.${spec.root}\\.type: unknown component Nope`));

  // Text that is not an object, or is over the 100,000-character cap, is not decoded and is refused as before.
  for (const elements of ["not json", "[1,2]", `{"t":"${"a".repeat(100_000)}"}`]) {
    const out = await run(((await validate({ root: "t", elements })) as { value?: unknown }).value);
    assert.equal(out.ok, false, elements.slice(0, 20));
    assert.match(out.error ?? "", /elements: expected an object of elements, not string/);
  }
});

test("a stored reply with its element map as a string is still refused: only a new call is decoded", () => {
  const spec = FIGURES.Timeline.examples[0] as { root: string; elements: Record<string, unknown> };
  const stored = parseRenderSpec({ root: spec.root, elements: JSON.stringify(spec.elements) }, "stored");
  assert.equal(stored.ok, false);
});

test("the general lines hold for every figure: column keys and number-only text are a chart's rules", () => {
  const sentences = RENDER_UI_SYSTEM.split(/(?<=\.) /);
  for (const sentence of sentences.filter((line) => /column keys/.test(line))) assert.match(sentence, /chart/i, `"${sentence}" reads as a rule for Plot's x and y too`);
  // Compare's example holds "$10": a line that bans such text must say which fields it means.
  const banned = sentences.find((line) => line.includes('"$1,200"'));
  assert.match(banned ?? "", /number field|chart|row/i, `"${banned}" bans the text Compare's example uses`);
});
