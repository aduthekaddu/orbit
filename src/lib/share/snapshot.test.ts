import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { admitSpec } from "../genui/admission";
import { renderUiTool } from "../genui/tool";
import { publicWidget } from "./snapshot";

async function accepted(input: unknown) {
  return (await (renderUiTool.execute as (input: unknown, options: unknown) => Promise<unknown>)(input, { toolCallId: "t", messages: [], context: {} })) as { ok: boolean };
}

/** A Card of a line chart and a table whose notes hold `count` characters in all: a model may send it whole. */
function viewOf(count: number) {
  const line = JSON.parse(readFileSync("scripts/qa/fixtures/figures/01-line.json", "utf8"));
  let left = count;
  const rows = Array.from({ length: 1_300 }, () => {
    const take = Math.min(80, left);
    left -= take;
    return ["x".repeat(take)];
  });
  return { root: "card", elements: {
    card: { type: "Card", props: { title: "At the cap" }, children: ["chart", "notes"] },
    chart: line.elements[line.root],
    notes: { type: "Table", props: { columns: ["Note"], rows }, children: [] },
  } };
}

test("a view the tool accepts at the 100,000-character cap stays in a share: the version stamp is not model input", async () => {
  let low = 0;
  let high = 1_300 * 80;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (admitSpec(viewOf(mid), "new") === null) low = mid;
    else high = mid - 1;
  }
  assert.notEqual(admitSpec(viewOf(low + 1), "new"), null, "one more character is over the cap");
  const output = await accepted(viewOf(low));
  assert.equal(output.ok, true, "the tool accepts the view at the cap");
  assert.notEqual(publicWidget(output), null, "the share leaves out a view the tool accepted");
});
