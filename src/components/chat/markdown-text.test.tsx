import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { TableHost } from "./markdown-elements";
import { components } from "./markdown-text";

function renderMarkdown(text: string) {
  return renderToStaticMarkup(<Markdown remarkPlugins={[remarkGfm]} components={components}>{text}</Markdown>);
}

test("markdown images render as links without loading images", () => {
  const markup = renderMarkdown("![x](https://example.invalid/p.png)");

  assert.doesNotMatch(markup, /<img\b|\bas="image"/);
  assert.match(markup, /<a\b[^>]*href="https:\/\/example\.invalid\/p\.png"[^>]*>x<\/a>/);
  assert.match(markup, /\brel="noreferrer noopener"/);
});

test("markdown images without alt text use the URL as link text", () => {
  const markup = renderMarkdown("![](https://example.invalid/p.png)");

  assert.match(markup, /<a\b[^>]*>https:\/\/example\.invalid\/p\.png<\/a>/);
});

test("a markdown image inside a link keeps the outer link and its label", () => {
  const markup = renderMarkdown("[![x](https://example.invalid/p.png)](https://example.invalid/)");

  assert.doesNotMatch(markup, /<img\b|\bas="image"/);
  assert.match(markup, /<a\b[^>]*href="https:\/\/example\.invalid\/"[^>]*>x<\/a>/);
});

test("a markdown image whose URL is stripped leaves its alt text", () => {
  const markup = renderMarkdown("![x](data:image/png;base64,eA==)");

  assert.doesNotMatch(markup, /<img\b|<a\b/);
  assert.match(markup, />x<\/p>/);
});

test("a link with an unsafe scheme in any case keeps only its text", () => {
  const markup = renderMarkdown("[Open](JaVaScRiPt:alert%281%29) and [Data](data:text/html,x)");

  assert.doesNotMatch(markup, /<a\b|href=/);
  assert.match(markup, />Open and Data<\/p>/);
});

test("a bullet list keeps its list role, which the custom bullets would otherwise drop in Safari", () => {
  assert.match(renderMarkdown("- one\n- two"), /<ul role="list"/);
});

test("a Markdown table hides sort and export controls while streaming and shows them once settled", () => {
  const md = "| Name | Score |\n| --- | ---: |\n| Ada | 10 |\n| Grace | 20 |";
  const streamingHtml = renderToStaticMarkup(
    <TableHost.Provider value={{ shared: false, streaming: true }}>
      <Markdown remarkPlugins={[remarkGfm]} components={components}>{md}</Markdown>
    </TableHost.Provider>,
  );
  assert.doesNotMatch(streamingHtml, /data-table-actions/);
  assert.doesNotMatch(streamingHtml, /<th[^>]*><button/);
  assert.doesNotMatch(streamingHtml, />Expand<|>Copy CSV<|>Download CSV</);

  const settledHtml = renderToStaticMarkup(
    <TableHost.Provider value={{ shared: false, streaming: false }}>
      <Markdown remarkPlugins={[remarkGfm]} components={components}>{md}</Markdown>
    </TableHost.Provider>,
  );
  assert.match(settledHtml, /data-table-actions/);
  assert.match(settledHtml, /<th[^>]*><button/);
  assert.match(settledHtml, />Expand</);
  assert.match(settledHtml, />Copy CSV</);
  assert.match(settledHtml, />Download CSV</);
});

