import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CardsDrawing } from "../../components/genui/figures/cards";
import { CompareDrawing } from "../../components/genui/figures/compare";
import { DataTable } from "../../components/genui/figures/data-table";
import { QuizDrawing } from "../../components/genui/figures/quiz";
import { RefusedLine, RefusedSource } from "../../components/genui/refused-line";
import { RenderUiPart, SpecView } from "../../components/genui/render-ui";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { markdownElements } from "../../components/chat/markdown-elements";
import { parseRenderSpec } from "./spec";

// Model text reaches the DOM only as text. These are the strings a hostile model would try.
const HOSTILE = ["<img src=x onerror=alert(1)>", '"><svg onload=x>', "javascript:alert(1)", "</text><script>"];
const FORBIDDEN: [RegExp, string][] = [
  [/dangerouslySetInnerHTML|\.innerHTML\b/, "innerHTML"],
  [/insertAdjacentHTML/, "insertAdjacentHTML"],
  [/\.outerHTML\b/, "outerHTML"],
  [/\beval\s*\(/, "eval"],
  [/\bnew\s+Function\b/, "new Function"],
  [/document\.write/, "document.write"],
  [/setAttribute\(\s*["'](?:href|src|style|on\w+)["']/, "setAttribute on href, src, style or on*"],
];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx|mjs)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

test("no genui source writes markup, evaluates code or sets a URL or style attribute", () => {
  for (const file of [...sources("src/components/genui"), ...sources("src/lib/genui")]) {
    const text = readFileSync(file, "utf8");
    for (const [pattern, name] of FORBIDDEN) assert.doesNotMatch(text, pattern, `found ${name} in ${file}`);
  }
});

function inert(html: string, where: string) {
  // Model text is escaped in text and in attribute values, so a tag or a handler can only come from markup the
  // component itself wrote. Attribute values are blanked first: an escaped value is inert.
  const tags = html.replace(/="[^"]*"/g, '=""');
  assert.doesNotMatch(tags, /<(img|script)\b|<[a-z][^>]*\son[a-z]+=/i, `${where} drew markup from model text`);
  const text = html.replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
  for (const hostile of HOSTILE) assert.ok(text.includes(hostile), `${where} does not show ${JSON.stringify(hostile)} as text`);
}

const hostileText = HOSTILE.join(" ");

test("the original eight show hostile strings as text", () => {
  const spec = {
    root: "card",
    elements: {
      card: { type: "Card", props: { title: hostileText, description: hostileText }, children: ["metric", "kv", "table", "list", "text", "code", "callout", "button"] },
      metric: { type: "Metric", props: { label: hostileText, value: hostileText, hint: hostileText }, children: [] },
      kv: { type: "KeyValue", props: { items: [{ label: hostileText, value: hostileText }] }, children: [] },
      table: { type: "Table", props: { columns: [hostileText], rows: [[hostileText]] }, children: [] },
      list: { type: "List", props: { items: [hostileText] }, children: [] },
      text: { type: "Text", props: { content: hostileText, label: hostileText }, children: [] },
      code: { type: "Text", props: { content: hostileText, format: "code" }, children: [] },
      callout: { type: "Callout", props: { tone: "info", title: hostileText, text: hostileText }, children: [] },
      button: { type: "Button", props: { label: hostileText, action: "note", note: hostileText }, children: [] },
    },
  };
  const parsed = parseRenderSpec(spec, "new");
  assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
  const html = renderToStaticMarkup(createElement(SpecView, { spec: parsed.spec }));
  inert(html, "the original eight");
  // An editable block holds its content as a text child, so the hostile string above was escaped by React.
  assert.match(html, /contentEditable="plaintext-only"/);
});

test("each figure shows a hostile title and caption as text", () => {
  for (const [type, props] of [
    ["Chart", { kind: "bar", title: HOSTILE[0], caption: hostileText, columns: [{ key: "q", label: HOSTILE[1] }, { key: "v", label: "V" }], x: "q", y: ["v"], rows: [[HOSTILE[2], 1]] }],
    ["Parts", { title: HOSTILE[3], caption: hostileText, items: [{ label: HOSTILE[0], value: 1 }, { label: "B", value: 2 }] }],
    ["StateMachine", { title: HOSTILE[0], caption: hostileText, initial: "a", states: [{ id: "a", label: HOSTILE[1] }, { id: "b", label: HOSTILE[2] }], transitions: [{ from: "a", to: "b", event: HOSTILE[3] }] }],
    ["Flow", { title: HOSTILE[1], caption: hostileText, nodes: [{ id: "a", label: HOSTILE[0].slice(0, 40), detail: HOSTILE[2] }, { id: "b", label: "B" }], edges: [{ from: "a", to: "b" }], path: { label: HOSTILE[3], nodes: ["a", "b"] } }],
    ["Steps", { title: HOSTILE[2], caption: hostileText, cells: ["<b>", 2], steps: [{ text: HOSTILE[0] }, { text: HOSTILE[3] }] }],
    ["Sequence", { title: HOSTILE[3], caption: hostileText, intro: HOSTILE[1], actors: [{ id: "a", label: HOSTILE[0].slice(0, 24) }, { id: "b", label: "B" }], messages: [{ from: "a", to: "b", label: HOSTILE[2].slice(0, 24), say: HOSTILE[3] }] }],
    ["Quiz", { title: HOSTILE[0], caption: hostileText, questions: [{ prompt: HOSTILE[1], choices: [HOSTILE[2], HOSTILE[3]], answer: 0, explain: HOSTILE[0] }] }],
    ["Flashcards", { title: HOSTILE[1], caption: hostileText, cards: [{ front: HOSTILE[2], back: HOSTILE[3] }] }],
    ["Compare", { title: HOSTILE[2], caption: hostileText, options: [{ id: "a", name: HOSTILE[3] }, { id: "b", name: "B" }], criteria: [{ label: HOSTILE[0], values: [HOSTILE[1], "x"] }] }],
    ["Timeline", { title: HOSTILE[3], caption: hostileText, range: ["1961", "1972"], events: [{ date: "1969", title: HOSTILE[0], detail: HOSTILE[1] }] }],
    ["Plot", { title: HOSTILE[0], caption: hostileText, x: [0, 1], functions: [{ expr: "x", label: HOSTILE[2] }] }],
  ] as const) {
    const spec = { root: "f", elements: { f: { type, props, children: [] } } };
    const parsed = parseRenderSpec(spec, "new");
    assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
    const html = renderToStaticMarkup(createElement(RenderUiPart, {
      type: "tool-call", toolCallId: "t", toolName: "render_ui", args: spec, argsText: JSON.stringify(spec),
      status: { type: "complete" }, result: parsed, addResult: () => {}, resume: () => {}, respondToApproval: async () => {},
    } as never));
    inert(html, type);
  }
});

test("the quiz, the deck and the comparison draw hostile model text as text", () => {
  const drawn: [string, (props: { props: Record<string, unknown>; shared: boolean }) => unknown, Record<string, unknown>][] = [
    ["Quiz", QuizDrawing, { title: HOSTILE[0], questions: [{ prompt: hostileText, choices: [hostileText, HOSTILE[1]], answer: 0, explain: hostileText }] }],
    ["Flashcards", CardsDrawing, { title: HOSTILE[1], front: HOSTILE[0], back: HOSTILE[2], cards: [{ front: HOSTILE[0], back: HOSTILE[3], example: hostileText }] }],
    ["Compare", CompareDrawing, { title: HOSTILE[2], options: [{ id: "a", name: hostileText.slice(0, 40) }, { id: "b", name: "B" }], criteria: [{ label: hostileText.slice(0, 40), values: [hostileText.slice(0, 80), HOSTILE[0]], best: "a" }], verdict: { option: "a", reason: hostileText } }],
  ];
  for (const [type, Drawing, props] of drawn) {
    const spec = { root: "f", elements: { f: { type, props, children: [] } } };
    const parsed = parseRenderSpec(spec, "new");
    assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
    const html = renderToStaticMarkup(createElement(Drawing as never, { props: parsed.ok ? parsed.spec.elements.f.props : {}, shared: false } as never));
    inert(html, `${type} drawing`);
  }
});

test("the refused line, its source dialog and the data table show hostile strings as text", () => {
  inert(renderToStaticMarkup(createElement(RefusedLine, { noun: "chart", error: hostileText, raw: { title: hostileText }, shared: false })), "RefusedLine");
  inert(renderToStaticMarkup(createElement(RefusedSource, { error: hostileText, raw: { title: hostileText } })), "RefusedSource");
  inert(renderToStaticMarkup(createElement(DataTable, { columns: [{ label: hostileText, numeric: false }], rows: [[hostileText]], caption: hostileText })), "DataTable");
});

test("the Markdown table renders hostile text, image alt handlers, and javascript links as inert text", () => {
  const md = [
    `| ${HOSTILE[0]} | ${HOSTILE[1]} |`,
    "| --- | --- |",
    `| ${HOSTILE[3]} | [Click](javascript:alert(1)) |`,
    `| ![<img src=x onerror=alert(1)>](https://example.test/pic.png) | ${HOSTILE[2]} |`,
  ].join("\n");
  const html = renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [remarkGfm], components: markdownElements }, md));
  inert(html, "Markdown Table");
  assert.doesNotMatch(html, /<img\b|href="javascript:/i);
});

