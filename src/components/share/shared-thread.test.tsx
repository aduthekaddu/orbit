import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ShareMessage, ShareSnapshot } from "@/lib/share/contract";
import { SharedThread } from "./shared-thread";

function render(messages: ShareMessage[], artifacts: ShareSnapshot["artifacts"] = [], mode: "preview" | { token: string } = "preview") {
  const snapshot: ShareSnapshot = { version: 1, title: "Packing list", messages, artifacts };
  return renderToStaticMarkup(<SharedThread snapshot={snapshot} artifacts={mode} />);
}

const reply = (...parts: ShareMessage["parts"]): ShareMessage => ({ id: "m1", role: "assistant", parts });

/** Every button's accessible name: its aria-label, else its text. */
function buttonNames(markup: string) {
  return [...markup.matchAll(/<button\b([^>]*)>(.*?)<\/button>/gs)].map(([, attributes, inner]) =>
    /aria-label="([^"]*)"/.exec(attributes)?.[1] ?? inner.replace(/<[^>]*>/g, "").trim());
}

test("user text renders literally, markup included", () => {
  const markup = render([{ id: "m0", role: "user", parts: [{ type: "text", text: "**Check this list.** <b>now</b>" }] }]);
  assert.match(markup, /\*\*Check this list\.\*\* &lt;b&gt;now&lt;\/b&gt;/);
  assert.doesNotMatch(markup, /<strong|<b>/);
});

test("assistant text renders Markdown and drops links with unsafe schemes", () => {
  const markup = render([reply({ type: "text", text: "## Bring a coat.\n\n[Unsafe](JaVaScRiPt:alert%281%29) and [Safe](https://example.test/) <b>raw</b>" })]);
  assert.match(markup, /<h2\b[^>]*>Bring a coat\.<\/h2>/);
  assert.doesNotMatch(markup, /<a\b[^>]*>Unsafe<\/a>/);
  assert.doesNotMatch(markup, /href=""|javascript:/i);
  assert.match(markup, /<p\b[^>]*>Unsafe and <a\b/);
  assert.match(markup, /<a\b[^>]*href="https:\/\/example\.test\/"[^>]*rel="noreferrer noopener"[^>]*>Safe<\/a>/);
  assert.match(markup, /&lt;b&gt;raw&lt;\/b&gt;/);
});

test("a Markdown image is a link and loads nothing", () => {
  const markup = render([reply({ type: "text", text: "![Packing photo](https://example.test/p.png)" })]);
  assert.doesNotMatch(markup, /<img\b/);
  assert.match(markup, /<a\b[^>]*href="https:\/\/example\.test\/p\.png"[^>]*>Packing photo<\/a>/);
});

test("widget text is a plain text child and a note button still renders", () => {
  const markup = render([reply({
    type: "widget",
    spec: {
      root: "card",
      elements: {
        card: { type: "Card", props: { title: "Trip" }, children: ["text", "button"] },
        text: { type: "Text", props: { content: "<img src=x onerror=alert(1)> Pack light" }, children: [] },
        button: { type: "Button", props: { label: "Show tip", action: "note", note: "Roll your clothes" }, children: [] },
      },
    },
  })]);
  assert.match(markup, /&lt;img src=x onerror=alert\(1\)&gt; Pack light/);
  assert.doesNotMatch(markup, /contenteditable|role="textbox"|<img\b/i);
  assert.deepEqual(buttonNames(markup), ["Show tip"]);
  assert.doesNotMatch(markup, /Roll your clothes/, "the note shows only after a press");
});

test("files and tools render as fixed chips with no private detail", () => {
  const markup = render([
    { id: "m0", role: "user", parts: [{ type: "text", text: "Here" }, { type: "file" }] },
    reply(
      { type: "tool", label: "Web search", outcome: "succeeded" },
      { type: "tool", label: "GitHub", outcome: "failed" },
      { type: "tool", label: "Remote tool", outcome: "cancelled" },
      { type: "file" },
    ),
  ]);
  assert.equal(markup.match(/File not shared/g)?.length, 2);
  assert.match(markup, />Web search</);
  assert.match(markup, />GitHub failed</);
  assert.match(markup, />Remote tool stopped</);
});

test("the thread offers no composer, edit, branch, regenerate, approval, or copy controls", () => {
  const markup = render([
    { id: "m0", role: "user", parts: [{ type: "text", text: "Hi" }] },
    reply({ type: "text", text: "Hello\n\n```js\nconsole.log(1)\n```" }, { type: "tool", label: "Remote tool", outcome: "succeeded" }),
  ]);
  assert.doesNotMatch(markup, /<textarea|<input|<form|contenteditable|role="textbox"/i);
  assert.deepEqual(buttonNames(markup), []);
  assert.match(markup, /console/);
});

test("only code blocks listed in the snapshot become artifact cards, matched by text part and block", () => {
  const code = "```js\nlet a = 1\n```\n\n```html\n<title>Code title</title><p>One</p>\n```\n\n```html\n<p>Two</p>\n```";
  const markup = render(
    [reply({ type: "text", text: "Intro" }, { type: "tool", label: "Tool", outcome: "succeeded" }, { type: "text", text: code })],
    [{ key: "m1.1.1", title: "Stored title" }],
  );
  assert.deepEqual(buttonNames(markup), ["Open Stored title"]);
  assert.doesNotMatch(markup, /Code title/, "the card uses the stored title, never one read from the code");
  assert.match(markup, /Two/, "the unlisted html block stays an ordinary code block");
  assert.match(markup, /let/);
});

test("a listed key in another message or text part leaves the block as code", () => {
  const markup = render([reply({ type: "text", text: "```html\n<p>Only</p>\n```" })], [{ key: "m1.1.0", title: "Elsewhere" }, { key: "m2.0.0", title: "Other" }]);
  assert.deepEqual(buttonNames(markup), []);
  assert.match(markup, /Only/);
});

test("a shared Markdown table renders sort buttons, Expand, and Copy CSV, and omits Download CSV", () => {
  const table = "| Item | Cost |\n| --- | ---: |\n| Coat | $120 |\n| Boots | $80 |";
  const markup = render([reply({ type: "text", text: table })]);
  const names = buttonNames(markup);
  assert.ok(names.includes("Item"), `expected Item sort button in ${JSON.stringify(names)}`);
  assert.ok(names.includes("Cost"), `expected Cost sort button in ${JSON.stringify(names)}`);
  assert.ok(names.includes("Expand"), `expected Expand in ${JSON.stringify(names)}`);
  assert.ok(names.includes("Copy CSV"), `expected Copy CSV in ${JSON.stringify(names)}`);
  assert.ok(!names.includes("Download CSV"), `unexpected Download CSV in ${JSON.stringify(names)}`);
});

test("a shared Table widget renders sort buttons, Expand, and Copy CSV, and omits Download CSV", () => {
  const markup = render([reply({
    type: "widget",
    spec: {
      root: "table",
      elements: {
        table: { type: "Table", props: { columns: ["Item", "Cost"], rows: [["Coat", 120], ["Boots", 80]] }, children: [] },
      },
    },
  })]);
  const names = buttonNames(markup);
  assert.ok(names.includes("Item"), `expected Item sort button in ${JSON.stringify(names)}`);
  assert.ok(names.includes("Cost"), `expected Cost sort button in ${JSON.stringify(names)}`);
  assert.ok(names.includes("Expand"), `expected Expand in ${JSON.stringify(names)}`);
  assert.ok(names.includes("Copy CSV"), `expected Copy CSV in ${JSON.stringify(names)}`);
  assert.ok(!names.includes("Download CSV"), `unexpected Download CSV in ${JSON.stringify(names)}`);
});

