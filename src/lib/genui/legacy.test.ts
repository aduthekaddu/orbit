import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReadOnlyWidget } from "../../components/genui/render-ui";
import { publicShareSchema } from "../share/contract";
import { publicWidget } from "../share/snapshot";
import { visibleText } from "./fixtures/visible-text";
import { parseRenderSpec } from "./spec";

// Stored replies and share snapshots written by the code before figures (src/lib/genui/fixtures/legacy and
// src/lib/share/fixtures, recorded on 9b173e7) keep parsing to what that code parsed them to, and keep drawing and
// sharing what it drew and shared.

const LEGACY = "src/lib/genui/fixtures/legacy";

for (const file of readdirSync(LEGACY).filter((name) => name.endsWith(".json"))) {
  const { part, expected, share } = JSON.parse(readFileSync(`${LEGACY}/${file}`, "utf8"));
  test(`stored ${file} parses to the result recorded before figures`, () => {
    assert.deepEqual(JSON.parse(JSON.stringify(parseRenderSpec(part.output.spec, "stored"))), expected);
  });
  // Fixtures recorded after the first ones also hold what the share before figures published, and the text it drew.
  if (share === undefined) continue;
  test(`a share of stored ${file} keeps what the share before figures kept`, () => {
    const widget = publicWidget(part.output);
    if (share === null) return assert.equal(widget, null);
    assert.notEqual(widget, null, "the share leaves out a widget the share before figures kept");
    assert.ok(widget?.type === "widget", "the share keeps a widget part");
    assert.equal(visibleText(renderToStaticMarkup(createElement(ReadOnlyWidget, { spec: widget.spec }))), share.text);
  });
}

test("a stored share snapshot of old widgets still loads and draws the text it drew before figures", () => {
  const snapshot = JSON.parse(readFileSync("src/lib/share/fixtures/legacy-snapshot.json", "utf8"));
  const texts: string[] = JSON.parse(readFileSync("src/lib/share/fixtures/legacy-snapshot-text.json", "utf8"));
  const share = publicShareSchema.parse({ snapshot, updatedAt: "2026-12-01T12:00:00.000Z" });
  const widgets = share.snapshot.messages.flatMap((message) => message.parts).filter((part) => part.type === "widget");
  assert.equal(widgets.length, texts.length);
  widgets.forEach((widget, index) => {
    const html = renderToStaticMarkup(createElement(ReadOnlyWidget, { spec: widget.spec }));
    assert.doesNotMatch(html, /data-genui-fallback/, `a stored widget no longer draws: ${JSON.stringify(widget.spec).slice(0, 120)}`);
    assert.equal(visibleText(html), texts[index]);
  });
});
