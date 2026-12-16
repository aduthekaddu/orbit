import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { build } from "esbuild";
import { chromium, type ElementHandle } from "playwright";

test("ActivityLabel updates the same label and its shimmer copy until the search stops", async (t) => {
  const bundle = await build({
    stdin: {
      contents: `
        import { flushSync } from "react-dom";
        import { createRoot } from "react-dom/client";
        import { ActivityLabel } from "./src/components/chat/activity-line";
        const root = createRoot(document.getElementById("root"));
        window.renderLabel = (props) => flushSync(() => root.render(<ActivityLabel {...props} />));
      `,
      resolveDir: process.cwd(),
      loader: "tsx",
    },
    bundle: true, write: false, jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' },
  });
  const system = "/usr/bin/google-chrome";
  const browser = await chromium.launch(existsSync(system) ? { executablePath: system } : {});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const render = await page.evaluateHandle<(props: { text: string; running: boolean }) => void>("window.renderLabel");
  const label = page.locator("[data-tool-label]");
  let first: ElementHandle | undefined;
  for (const props of [
    { text: "Searching", running: true },
    { text: "Searching the web", running: true },
    { text: "Search stopped", running: false },
  ]) {
    await render.evaluate((renderLabel, props) => renderLabel(props), props);
    first ??= await label.elementHandle();
    assert.ok(await label.evaluate((node, original) => node === original, first), "the label was replaced");
    assert.ok(await label.isVisible());
    assert.equal(await label.innerText(), props.text);
    assert.equal(await label.getAttribute("data-text"), props.text);
    assert.equal(await label.evaluate((node) => node.classList.contains("tool-label-running")), props.running);
    assert.equal(await page.locator("#root").ariaSnapshot(), `- text: ${props.text}`);
  }
});
