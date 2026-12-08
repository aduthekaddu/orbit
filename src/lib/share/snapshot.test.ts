import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { admitSpec } from "../genui/admission";
import { renderUiTool } from "../genui/tool";
import { publicWidget } from "./snapshot";

async function accepted(input: unknown) {
  return (await (renderUiTool.execute as (input: unknown, options: unknown) => Promise<unknown>)(input, { toolCallId: "t", messages: [], context: {} })) as { ok: boolean };
}

/** A line chart of 500 rows whose six text columns hold `count` characters in all, filled cell by cell. */
function chartOf(count: number) {
  const line = JSON.parse(readFileSync("scripts/qa/fixtures/figures/01-line.json", "utf8"));
  const notes = Array.from({ length: 6 }, (_, k) => ({ key: `n${k}`, label: `Note ${k + 1}` }));
  let left = count;
  const rows = Array.from({ length: 500 }, (_, i) => [i, 1000 + i, ...notes.map(() => {
    const take = Math.min(80, left);
    left -= take;
    return "x".repeat(take);
  })]);
  const props = { kind: "line", title: "At the cap", columns: [{ key: "year", label: "Year" }, { key: "value", label: "Value" }, ...notes], x: "year", y: ["value"], rows };
  return { ...line, elements: { [line.root]: { type: "Chart", props, children: [] } } };
}

test("a figure the tool accepts at the 100,000-character cap stays in a share: the version stamp is not model input", async () => {
  let low = 0;
  let high = 500 * 6 * 80;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (admitSpec(chartOf(mid), "new") === null) low = mid;
    else high = mid - 1;
  }
  assert.notEqual(admitSpec(chartOf(low + 1), "new"), null, "one more character is over the cap");
  const output = await accepted(chartOf(low));
  assert.equal(output.ok, true, "the tool accepts the chart at the cap");
  assert.notEqual(publicWidget(output), null, "the share leaves out a figure the tool accepted");
});
