import assert from "node:assert/strict";
import fs from "node:fs";
import { after, before, test } from "node:test";
import { chromium, type Browser } from "playwright";
import { edgeProbeIn, scenarioScope } from "../../.agents/skills/verify-orbit/artifact-kit.mjs";

// The artifact scenarios are only as good as their power to fail. The edge probe taps two pixels inside every side of a
// control and of its 44 by 44 hit area on a coarse pointer, and each trap page breaks one rule on purpose.

// The base layer's touch rule (src/app/globals.css): a control keeps a 44 by 44 hit area drawn by its ::after.
const HIT_AREA = `
  button { position: relative; padding: 0; border: 0; background: #ccc; }
  button::after { content: ""; position: absolute; inset: min(0px, (100% - 44px) / 2); }
`;

const TRAPS = [
  {
    name: "neighbours 2px apart whose hit areas overlap",
    html: `<style>${HIT_AREA} .row { display: flex; gap: 2px; margin: 40px; } button { width: 32px; height: 32px; }</style>
      <div id="root" class="row"><button aria-label="Reload"></button><button aria-label="Copy"></button><button aria-label="Download"></button></div>`,
    expect: ["Reload", "Copy"],
  },
  {
    name: "a scroller shorter than the hit area",
    html: `<style>${HIT_AREA} .scroller { height: 36px; overflow: auto; margin: 40px; display: flex; gap: 12px; align-items: center; } button { width: 44px; height: 28px; flex: none; }</style>
      <div id="root" class="scroller"><button aria-label="v1"></button><button aria-label="v2"></button></div>`,
    expect: ["v1", "v2"],
  },
];

const CLEAN = `<style>${HIT_AREA} .row { display: flex; gap: 12px; margin: 40px; } button { width: 32px; height: 32px; }</style>
  <div id="root" class="row"><button aria-label="Reload"></button><button aria-label="Copy"></button></div>`;

let browser: Browser;

before(async () => {
  const system = "/usr/bin/google-chrome";
  browser = await chromium.launch(fs.existsSync(system) ? { executablePath: system } : {});
});

after(async () => {
  await browser.close();
});

async function probe(html: string) {
  const context = await browser.newContext({ viewport: { width: 400, height: 300 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await page.setContent(html);
    // tsx names the probe's inner functions through a helper the page does not have.
    await page.evaluate("globalThis.__name = (fn) => fn;");
    return await page.evaluate(edgeProbeIn, { selector: "#root" });
  } finally {
    await context.close();
  }
}

for (const trap of TRAPS) {
  test(`the edge probe names the controls on the ${trap.name} trap`, async () => {
    const found = await probe(trap.html);
    for (const name of trap.expect) assert.ok(found.some((line: string) => line.includes(name)), `expected a problem naming "${name}", got ${JSON.stringify(found)}`);
  });
}

test("the edge probe passes controls whose hit areas share no pixel", async () => {
  assert.deepEqual(await probe(CLEAN), []);
});

// A scenario's fixtures are undone however far the run got: each chat is registered when it exists, a failed deletion
// does not skip the rest, and the preferences the account had come back.
type Call = { method: string; url: string; data?: unknown };

function fakePage(options: { failDelete?: string[]; preferences?: Record<string, unknown> } = {}) {
  const calls: Call[] = [];
  const answer = (status: number, body: unknown = {}) => ({ ok: () => status >= 200 && status < 300, status: () => status, json: async () => body });
  const page = {
    request: {
      get: async (url: string) => { calls.push({ method: "GET", url }); return answer(200, options.preferences ?? { theme: "light", accent: "sky", textSize: "lg", chatWidth: "wide", replyFont: "serif", memory: "on" }); },
      patch: async (url: string, init: { data: unknown }) => { calls.push({ method: "PATCH", url, data: init.data }); return answer(200); },
      delete: async (url: string) => { calls.push({ method: "DELETE", url }); return answer(options.failDelete?.some((id) => url.endsWith(id)) ? 500 : 204); },
    },
  };
  return { page, calls };
}

test("cleanup deletes every chat that was registered, though a failed deletion comes first", async () => {
  const { page, calls } = fakePage({ failDelete: ["b"] });
  const scope = scenarioScope(page, "http://x");
  scope.track("a");
  scope.track("b");
  scope.track("c");
  await assert.rejects(() => scope.cleanup(), /DELETE \/api\/chats\/b answered 500/);
  assert.deepEqual(calls.filter((call) => call.method === "DELETE").map((call) => call.url.split("/").pop()).sort(), ["a", "b", "c"]);
});

test("cleanup gives back the preferences the account had before the first change", async () => {
  const { page, calls } = fakePage();
  const scope = scenarioScope(page, "http://x");
  await scope.setPrefs({ theme: "dark", textSize: "xl" });
  await scope.setPrefs({ theme: "dark", textSize: "md" });
  await scope.cleanup();
  const patches = calls.filter((call) => call.method === "PATCH");
  assert.deepEqual(patches.at(-1)?.data, { theme: "light", accent: "sky", textSize: "lg", chatWidth: "wide", replyFont: "serif" });
  assert.equal(calls.filter((call) => call.method === "GET").length, 1, "the account's preferences are read once, before the first change");
});

test("cleanup with nothing registered and no preference change touches nothing", async () => {
  const { page, calls } = fakePage();
  await scenarioScope(page, "http://x").cleanup();
  assert.deepEqual(calls, []);
});
