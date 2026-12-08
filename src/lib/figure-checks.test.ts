import assert from "node:assert/strict";
import fs from "node:fs";
import { after, before, test } from "node:test";
import { chromium, type Browser } from "playwright";
import { check, TRAPS } from "../../.agents/skills/verify-orbit/figure-checks.mjs";

// The size checks figures-sizes runs are only as good as their power to fail. Each trap page breaks one family of
// rules on purpose; the checker must name every break, and must pass a page that breaks none.
let browser: Browser;

before(async () => {
  const system = "/usr/bin/google-chrome";
  browser = await chromium.launch(fs.existsSync(system) ? { executablePath: system } : {});
});

after(async () => {
  await browser.close();
});

async function run(html: string, touch = false) {
  const context = await browser.newContext({ viewport: { width: 400, height: 600 }, hasTouch: touch, isMobile: touch });
  try {
    const page = await context.newPage();
    await page.setContent(html);
    // tsx names the checker's inner functions through a helper the page does not have.
    await page.evaluate("globalThis.__name = (fn) => fn;");
    return await page.evaluate(check, { touch });
  } finally {
    await context.close();
  }
}

for (const trap of TRAPS) {
  test(`the size check names every break on the ${trap.name} trap`, async () => {
    const { figures, fails } = await run(trap.html, trap.touch);
    assert.equal(figures, 1);
    for (const expected of trap.expect) {
      assert.ok(fails.some((line) => line.includes(expected)), `expected a failure naming "${expected}", got ${JSON.stringify(fails)}`);
    }
  });
}

test("the size check passes a figure that breaks no rule", async () => {
  const { figures, fails } = await run(`<figure data-figure="clean" style="width:300px;margin:20px;font:14px/20px sans-serif"><p>One line of text</p><svg data-fig-drawing viewBox="0 0 300 60" width="300" height="60" style="font:12px sans-serif"><g><rect data-box x="10" y="10" width="120" height="30" fill="none" stroke="#888"/><text x="16" y="30">Fits its box</text></g><line data-edge x1="10" y1="52" x2="290" y2="52" stroke="#888"/></svg><button style="width:44px;height:44px" aria-label="Big">B</button></figure>`, true);
  assert.equal(figures, 1);
  assert.deepEqual(fails, []);
});
