import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { orbitCodeTheme, threadCodeTheme } from "./code-theme";
import { HighlightedCode } from "./highlighted-code";

const code = Array.from({ length: 30 }, (_, i) => `// line ${i + 1}`).join("\n");

test("a standalone block, as on /tools, keeps its own look and not the thread's", () => {
  const html = renderToStaticMarkup(<HighlightedCode standalone language="json" code={code} />);
  assert.doesNotMatch(html, /code-body|code-alone|code-capped/);
  assert.match(html, /rounded-lg/);
  assert.match(html, /font-mono text-code/);
});

test("a block in the thread uses the thread's code look", () => {
  const html = renderToStaticMarkup(<HighlightedCode language="json" code={code} />);
  assert.match(html, /code-body/);
});

test("comments stay italic in the artifact Code tab and are upright in the thread", () => {
  const italic = (theme: typeof orbitCodeTheme) => theme.styles.find((entry) => entry.types.includes("comment"))?.style.fontStyle;
  assert.equal(italic(orbitCodeTheme), "italic");
  assert.equal(italic(threadCodeTheme), undefined);
});
