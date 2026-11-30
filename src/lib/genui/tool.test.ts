import assert from "node:assert/strict";
import { test } from "node:test";
import { asSchema } from "ai";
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
  assert.match(result.error ?? "", /2001 elements/);
});

test("a view without a repeat passes", async () => {
  const result = await run({ root: "item", elements: { item: { type: "Text", props: { content: "x" }, children: [] } } });
  assert.equal(result.ok, true);
});
