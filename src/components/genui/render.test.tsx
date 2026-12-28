import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ToolCallMessagePartProps } from "@assistant-ui/react";
import { FigureHost } from "./figure-frame";
import { STATIC_DRAWINGS } from "./figures/static";
import { ReadOnlyWidget, RenderUiPart, SpecView } from "./render-ui";
import { parseRenderSpec } from "../../lib/genui/spec";
import { renderUiTool } from "../../lib/genui/tool";
import { visibleText } from "../../lib/genui/fixtures/visible-text";

const line = JSON.parse(readFileSync("scripts/qa/fixtures/figures/01-line.json", "utf8"));
const lineText = JSON.stringify(line);
const headOf = (text: string) => text.slice(0, text.indexOf('"columns":[') + '"columns":['.length);

function renderPart(overrides: Partial<ToolCallMessagePartProps>) {
  return renderToStaticMarkup(<RenderUiPart
    type="tool-call" toolCallId="view" toolName="render_ui" args={{}} argsText=""
    status={{ type: "running" }} addResult={() => {}} resume={() => {}}
    respondToApproval={async () => {}} {...overrides}
  />);
}

async function accepted(input: unknown) {
  return (renderUiTool.execute as (input: unknown, options: unknown) => Promise<unknown>)(input, { toolCallId: "t", messages: [], context: {} });
}

test("waiting: a run with no figure head yet is a hidden Building view status and nothing else", () => {
  const html = renderPart({ argsText: '{"root":"li' });
  assert.match(html, /data-genui-state="waiting"/);
  assert.match(html, /role="status"[^>]*>Building view</);
  assert.doesNotMatch(html, /data-slot="skeleton"|aria-busy/);
});

test("frame: once the head is known the figure shows its title and a frame, busy, with nothing drawn", () => {
  const html = renderPart({ argsText: headOf(lineText) });
  assert.match(html, /<figure[^>]*data-genui-state="frame"/, 'expected a figure element with data-genui-state="frame"');
  assert.match(html, /aria-busy="true"/);
  assert.match(html, />Balance over 30 years</);
  assert.doesNotMatch(html, /data-mark|<button/);
});

test("ready: an accepted spec draws its figure with title and caption, no longer busy", async () => {
  // A server render cannot wait for a lazy chunk, so this draws from the page's own code, as a share page does.
  const html = renderToStaticMarkup(<FigureHost.Provider value={{ drawings: STATIC_DRAWINGS, shared: false }}><RenderUiPart
    type="tool-call" toolCallId="view" toolName="render_ui" args={line} argsText={lineText} status={{ type: "complete" }} result={await accepted(line)}
    addResult={() => {}} resume={() => {}} respondToApproval={async () => {}}
  /></FigureHost.Provider>);
  assert.match(html, /<figure[^>]*data-genui-state="ready"/);
  assert.match(html, /data-figure="chart"/);
  assert.match(html, />Balance over 30 years</);
  assert.match(html, /10,000 dollars, interest added once a year/);
  assert.doesNotMatch(html, /aria-busy="true"/);
});

test("refused: one quiet line with the noun, the first error and Show data, and the title kept", async () => {
  const invalid = JSON.parse(readFileSync("scripts/qa/fixtures/figures/14-invalid.json", "utf8"));
  const html = renderPart({ argsText: JSON.stringify(invalid), args: invalid, status: { type: "complete" }, result: await accepted(invalid) });
  assert.match(html, /data-genui-state="refused"/);
  assert.match(html, /data-genui-fallback/);
  assert.match(html, /Could not draw this chart\./);
  assert.match(html, /y &#x27;revenue&#x27; is not a column|y 'revenue' is not a column/);
  assert.match(html, />Show data</);
  assert.match(html, />Sales by quarter</);
  assert.doesNotMatch(html, /role="alert"|Could not show this view|<details/);
});

test("refused: an old component or an unknown type is a view", () => {
  const html = renderPart({ status: { type: "complete" }, result: { ok: false, error: "elements.a.type: unknown component Gauge", raw: {} } });
  assert.match(html, /Could not draw this view\./);
});

test("refused by the tool's own error text, and the tool status stays on the wrapper", () => {
  const html = renderPart({ status: { type: "incomplete", reason: "cancelled" }, isError: true, result: { error: "Invalid input for tool render_ui: elements: expected record" } });
  assert.match(html, /data-tool-status="failed"/);
  assert.match(html, /Could not draw this view\. Invalid input for tool render_ui/);
});

test("a version this build does not know is the same quiet line", () => {
  const newer = structuredClone(line);
  newer.elements.line.props.v = 2;
  const html = renderPart({ status: { type: "complete" }, result: { ok: true, spec: newer } });
  assert.match(html, /Could not draw this chart\. Saved by a newer version of Orbit\./);
});

test("stopped: a run that ended early is the muted Stopped line under the title it had", () => {
  const html = renderPart({ argsText: headOf(lineText), status: { type: "incomplete", reason: "cancelled" } });
  assert.match(html, /data-genui-state="stopped"/);
  assert.match(html, />Stopped</);
  assert.match(html, />Balance over 30 years</);
  assert.doesNotMatch(html, /aria-busy="true"/);
});

test("the original eight draw in the new style: no card surface, editable text, numbers grouped", () => {
  const spec = {
    root: "card",
    elements: {
      card: { type: "Card", props: { title: "Quarterly report", description: "Every component" }, children: ["metric", "table", "text", "callout"] },
      metric: { type: "Metric", props: { label: "Active users", value: 42000, change: 12, changeFormat: "percent" }, children: [] },
      table: { type: "Table", props: { columns: ["Team", "Budget"], rows: [["Ada", 42000]] }, children: [] },
      text: { type: "Text", props: { content: "Editable words", format: "plain" }, children: [] },
      callout: { type: "Callout", props: { tone: "warning", title: "Heads up", text: "Over budget" }, children: [] },
    },
  };
  const parsed = parseRenderSpec(spec, "new");
  assert.ok(parsed.ok);
  const html = renderToStaticMarkup(<SpecView spec={parsed.spec} />);
  assert.match(html, />42,000</);
  assert.match(html, /<span class="sr-only">Warning<\/span>/);
  assert.doesNotMatch(html, /rounded-xl border bg-card/);
  assert.match(html, /role="textbox" contentEditable="plaintext-only"[^>]*>Editable words<\/div>/);
});

test("a shared copy draws plain text and code read-only", () => {
  for (const [format, content, tag] of [["plain", "Shared words", "p"], ["code", "let x = 1", "pre"]] as const) {
    const spec = { root: "t", elements: { t: { type: "Text", props: { content, format }, children: [] } } };
    const html = renderToStaticMarkup(<ReadOnlyWidget spec={spec as never} />);
    assert.match(html, new RegExp(`<${tag}[^>]*>${content}</${tag}>`), format);
    assert.doesNotMatch(html, /contenteditable|role="textbox"|data-text-field/i, format);
  }
});

test("a table of 13 rows opens at 12 with Show all 13 rows", () => {
  const rows = Array.from({ length: 13 }, (_, index) => [`Row ${index + 1}`, index]);
  const parsed = parseRenderSpec({ root: "t", elements: { t: { type: "Table", props: { columns: ["Name", "Value"], rows }, children: [] } } }, "new");
  assert.ok(parsed.ok);
  const html = renderToStaticMarkup(<SpecView spec={parsed.spec} />);
  assert.equal((html.match(/<tr/g) ?? []).length, 13, "one header row and 12 body rows");
  assert.match(html, />Show all 13 rows</);
});

for (const file of readdirSync("src/lib/genui/fixtures/legacy")) {
  test(`legacy ${file} draws the text it drew before, in the new look`, () => {
    const { part, text } = JSON.parse(readFileSync(`src/lib/genui/fixtures/legacy/${file}`, "utf8"));
    const html = renderPart({ toolCallId: part.toolCallId, args: part.input, argsText: JSON.stringify(part.input), status: { type: "complete" }, result: part.output });
    // Every word is the one stored replies drew before; visibleText leaves out the Copy action a code block gains.
    assert.equal(visibleText(html), text);
  });
}

test("a shared figure shows no Expand or Copy image, whatever host it sits in", () => {
  // The widget is read-only by itself: a host that says shared: false (the chat's default) must not bring the actions back.
  const html = renderToStaticMarkup(<FigureHost.Provider value={{ drawings: STATIC_DRAWINGS, shared: false }}><ReadOnlyWidget spec={line} /></FigureHost.Provider>);
  assert.match(html, /data-figure="chart"/);
  assert.match(html, />Data</);
  assert.doesNotMatch(html, />Copy image<|>Expand</);
});

test("a generated Table renders Expand, Copy CSV, and Download CSV in private chats and omits Download CSV in ReadOnlyWidget", () => {
  const spec = {
    root: "t",
    elements: {
      t: { type: "Table", props: { columns: ["Name", "Value"], rows: [["Alpha", 10], ["Beta", 20]] }, children: [] },
    },
  };
  const parsed = parseRenderSpec(spec, "new");
  assert.ok(parsed.ok);
  const privateHtml = renderToStaticMarkup(<SpecView spec={parsed.spec} />);
  assert.match(privateHtml, /data-table-actions/);
  assert.match(privateHtml, />Expand</);
  assert.match(privateHtml, />Copy CSV</);
  assert.match(privateHtml, />Download CSV</);

  const sharedHtml = renderToStaticMarkup(
    <FigureHost.Provider value={{ drawings: STATIC_DRAWINGS, shared: false }}>
      <ReadOnlyWidget spec={parsed.spec} />
    </FigureHost.Provider>,
  );
  assert.match(sharedHtml, /data-table-actions/);
  assert.match(sharedHtml, />Expand</);
  assert.match(sharedHtml, />Copy CSV</);
  assert.doesNotMatch(sharedHtml, />Download CSV</);
});

