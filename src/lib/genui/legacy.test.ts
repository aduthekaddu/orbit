import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReadOnlyWidget } from "../../components/genui/render-ui";
import { publicShareSchema } from "../share/contract";
import { parseRenderSpec } from "./spec";

// Stored replies and share snapshots written by the code before figures (src/lib/genui/fixtures/legacy and
// src/lib/share/fixtures, recorded once on 9b173e7) keep parsing to what that code parsed them to.

for (const file of readdirSync("src/lib/genui/fixtures/legacy")) {
  test(`stored ${file} parses to the result recorded before figures`, () => {
    const { part, expected } = JSON.parse(readFileSync(`src/lib/genui/fixtures/legacy/${file}`, "utf8"));
    assert.deepEqual(JSON.parse(JSON.stringify(parseRenderSpec(part.output.spec, "stored"))), expected);
  });
}

test("a stored share snapshot of old widgets still loads and draws every widget", () => {
  const snapshot = JSON.parse(readFileSync("src/lib/share/fixtures/legacy-snapshot.json", "utf8"));
  const share = publicShareSchema.parse({ snapshot, updatedAt: "2026-12-01T12:00:00.000Z" });
  const widgets = share.snapshot.messages.flatMap((message) => message.parts).filter((part) => part.type === "widget");
  assert.equal(widgets.length, 7);
  for (const widget of widgets) {
    const html = renderToStaticMarkup(createElement(ReadOnlyWidget, { spec: widget.spec }));
    assert.doesNotMatch(html, /data-genui-fallback/, `a stored widget no longer draws: ${JSON.stringify(widget.spec).slice(0, 120)}`);
  }
});
