import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentProps, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { extractCellText, extractMarkdownTable, imageLinkLabel, type MarkdownTableData } from "./table-markdown";

function extractFromMarkdown(md: string): MarkdownTableData | null {
  let extracted: MarkdownTableData | null = null;
  const Img = ({ src, alt }: ComponentProps<"img">) => createElement("span", null, imageLinkLabel({ src, alt }));
  const Table = ({ children }: { children?: ReactNode }) => {
    extracted = extractMarkdownTable(children);
    return createElement("table", null, children);
  };
  renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [remarkGfm], components: { img: Img, table: Table } }, md));
  return extracted;
}

test("imageLinkLabel matches alt text, falling back to src or empty string", () => {
  assert.equal(imageLinkLabel({ alt: "  Badge  ", src: "https://example.test/b.png" }), "Badge");
  assert.equal(imageLinkLabel({ alt: "", src: "https://example.test/b.png" }), "https://example.test/b.png");
  assert.equal(imageLinkLabel({ alt: "Alt only", src: "" }), "Alt only");
  assert.equal(imageLinkLabel({}), "");
});

test("extractMarkdownTable reads GFM columns, alignment, formatted inline nodes, images, and unsafe links", () => {
  const md = [
    "| Task | Q1 | Status | Media |",
    "| :--- | ---: | :---: | --- |",
    "| Run `cron` **now** | $1,250 | [Spec](https://example.test/spec) | ![Badge](https://example.test/b.png) |",
    "| [Bad](javascript:alert(1)) | −$450 | ![](https://example.test/plain.png) | ![Local](data:image/png;base64,eA==) |",
  ].join("\n");
  const table = extractFromMarkdown(md);
  assert.ok(table, "expected extracted table");
  assert.deepEqual(table.columns.map((c) => c.label), ["Task", "Q1", "Status", "Media"]);
  assert.equal(table.columns[1]?.style?.textAlign, "right");
  assert.equal(table.columns[2]?.style?.textAlign, "center");
  assert.deepEqual(
    table.rows.map((row) => row.map((cell) => cell.text)),
    [
      ["Run cron now", "$1,250", "Spec", "Badge"],
      ["Bad", "−$450", "https://example.test/plain.png", "Local"],
    ],
  );
});

test("extractCellText handles strings, numbers, fragments, arrays, and br elements", () => {
  assert.equal(extractCellText(["Line 1", createElement("br"), "Line ", 2]), "Line 1\nLine 2");
});

test("extractMarkdownTable pads short rows, truncates long rows, and returns null when there is no header", () => {
  const jagged = createElement(
    "table",
    null,
    createElement("thead", null, createElement("tr", null, createElement("th", null, "A"), createElement("th", null, "B"))),
    createElement(
      "tbody",
      null,
      createElement("tr", null, createElement("td", null, "only-a")),
      createElement("tr", null, createElement("td", null, "a2"), createElement("td", null, "b2"), createElement("td", null, "extra")),
    ),
  );
  const parsed = extractMarkdownTable(jagged.props.children);
  assert.ok(parsed);
  assert.deepEqual(parsed.rows.map((r) => r.map((c) => c.text)), [["only-a", ""], ["a2", "b2"]]);

  const headerless = createElement("tbody", null, createElement("tr", null, createElement("td", null, "cell")));
  assert.equal(extractMarkdownTable(headerless), null);
});
