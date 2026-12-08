import { eventually } from "../../../../src/lib/eventually.mjs";

// Review of #450: a feature whose code loads on first open must also behave when that code is late or never comes.
// Each check loads a saved chat cold, then holds or fails the scripts the page asks for after that, through Playwright
// routing, and looks at what a person sees.

const PROMPTS = ["[qa:markdown] Deploy guide", "[qa:artifact-react] A counter", "[qa:plain] One more"];
const DESKTOP = { viewport: { width: 1280, height: 800 } };
const PHONE = { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true };

async function send(page, text, replies) {
  const composer = page.getByPlaceholder("Ask anything");
  await composer.fill(text);
  await composer.press("Enter");
  await page.locator('[data-message-role="assistant"]').nth(replies).waitFor({ timeout: 30_000 });
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout: 30_000 });
}

const shows = (locator, timeout = 15_000) => locator.first().waitFor({ timeout }).then(() => true, () => false);

async function coldTab({ page, origin }, url, device = DESKTOP) {
  const context = await page.context().browser().newContext(device);
  await context.addCookies(await page.context().cookies(origin));
  const tab = await context.newPage();
  return { context, tab, open: () => tab.goto(`${origin}${url}`) };
}

async function savedChat(context, chatId, device, prepare) {
  const cold = await coldTab(context, `/c/${chatId}`, device);
  await prepare?.(cold.tab);
  await cold.open();
  await cold.tab.locator('[data-message-role="assistant"]').getByRole("heading", { name: "Deploy Orbit to a small server" }).waitFor({ timeout: 30_000 });
  await cold.tab.getByRole("button", { name: /^Open / }).first().waitFor({ timeout: 30_000 });
  await cold.tab.waitForLoadState("networkidle");
  return cold;
}

// Every script the page requests from now on waits at the gate. release() lets them through. fail() answers them with
// a network error, as a chunk that cannot be downloaded does, until release().
async function gateScripts(tab, origin) {
  let gate = Promise.withResolvers();
  let failing = false;
  const requests = [];
  await tab.route(`${origin}/_next/static/chunks/**`, async (route) => {
    if (route.request().resourceType() !== "script") return route.fallback();
    requests.push(route.request().url());
    if (failing) return route.abort("failed");
    await gate.promise;
    await route.continue();
  });
  return {
    requests,
    fail: () => {
      failing = true;
    },
    release: async () => {
      failing = false;
      gate.resolve();
      await tab.unrouteAll({ behavior: "ignoreErrors" });
    },
  };
}

// A check that throws fails its own step and leaves the others to run.
async function guard(name, check, step) {
  try {
    await check();
  } catch (error) {
    step(`${name}: ran to the end`, false, String(error.message).split("\n")[0]);
  }
}

const idle = (tab) => tab.evaluate(() => new Promise((resolve) => requestIdleCallback(() => resolve(), { timeout: 5_000 })));
const frames = (tab, count = 2) => tab.evaluate((n) => new Promise((resolve) => { let left = n; const tick = () => (--left <= 0 ? resolve() : requestAnimationFrame(tick)); requestAnimationFrame(tick); }), count);
const top = async (locator) => Math.round((await locator.boundingBox()).y);

// A popover moves its top edge while it opens. Radix starts that animation once it has placed the popover, which
// can be after the popover shows, so wait for the placing, then for every animation to end.
async function opened(locator, what) {
  await eventually(
    () => locator.evaluate((node) => !node.closest("[data-radix-popper-content-wrapper]").style.transform.includes("-200%")),
    Boolean,
    { timeoutMs: 10_000, what: `${what} to be placed` },
  );
  await locator.evaluate((node) => Promise.all(node.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => null))));
}

// A prompt that is on screen must stay on screen from the first frame that shows it.
function watchPrompt() {
  const seen = { shown: 0, lost: 0 };
  const tick = () => {
    const there = document.querySelector("[data-turn-id]") !== null;
    if (there) seen.shown += 1;
    else if (seen.shown > 0) seen.lost += 1;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.__prompt = seen;
}

export default async function lazyFailures(context) {
  const { page, origin, step, useProvider, shot } = context;
  await useProvider();
  await page.goto(`${origin}/new`);
  for (const [index, prompt] of PROMPTS.entries()) await send(page, prompt, index);
  await page.waitForURL(/\/c\/[^/?]+$/, { timeout: 15_000 });
  const chatId = new URL(page.url()).pathname.split("/").pop();
  try {
    // A chunk that fails to download: the dialog says so, Retry asks once more, and the dialog fills in.
    await guard("a failing Share chunk", async () => {
      const { context: browser, tab } = await savedChat(context, chatId, DESKTOP);
      try {
        const gate = await gateScripts(tab, origin);
        gate.fail();
        await tab.getByRole("button", { name: "Share", exact: true }).click();
        const dialog = tab.getByRole("dialog", { name: "Share chat", exact: true });
        const retry = dialog.getByRole("button", { name: "Retry", exact: true });
        step("Share: a chunk that fails to download shows an error with Retry in the dialog", await shows(retry), `${gate.requests.length} script requests`);
        await shot("share-failed", tab);
        const asked = gate.requests.length;
        await idle(tab);
        await idle(tab);
        step("Share: a failed chunk is not asked for again until Retry", gate.requests.length === asked, `${asked} requests, then ${gate.requests.length}`);
        await gate.release();
        await retry.click();
        step("Share: Retry loads the view and the dialog fills in", await shows(dialog.getByRole("region", { name: "Preview" })), "the preview did not show");
      } finally {
        await browser.close();
      }
    }, step);

    // Share's session (its state machine and requests) and its view are two chunks. Failing one at a time: the dialog
    // frame comes from the page's own code, so each failure shows its Retry inside it, and Retry fills the dialog in.
    for (const [which, fails] of [
      ["session", (body) => body.includes("preview-loaded") && !body.includes("Create link")],
      ["view", (body) => body.includes("Create link")],
    ]) {
      await guard(`a failing Share ${which} chunk`, async () => {
        const { context: browser, tab } = await savedChat(context, chatId, DESKTOP);
        try {
          let blocking = true;
          let refused = 0;
          await tab.route(`${origin}/_next/static/chunks/**`, async (route) => {
            if (!blocking || route.request().resourceType() !== "script") return route.fallback();
            const response = await route.fetch();
            const body = await response.text();
            if (fails(body)) {
              refused += 1;
              return route.abort("failed");
            }
            return route.fulfill({ response, body });
          });
          await tab.getByRole("button", { name: "Share", exact: true }).click();
          const dialog = tab.getByRole("dialog", { name: "Share chat", exact: true });
          const retry = dialog.getByRole("button", { name: "Retry", exact: true });
          step(`Share: a ${which} chunk that fails to download shows Retry in the dialog`, await shows(retry), `${refused} refused`);
          await shot(`share-${which}-failed`, tab);
          blocking = false;
          await retry.click();
          step(`Share: Retry loads the ${which} and the dialog fills in`, await shows(dialog.getByRole("region", { name: "Preview" })), "the preview did not show");
          step(`Share: after Retry the ${which} chunk is not left failing`, !(await retry.isVisible()), "Retry is still on screen");
        } finally {
          await browser.close();
        }
      }, step);
    }

    // The chat's figure lives in its own chunk. Failing that one chunk must leave the page usable, with Retry.
    await guard("a failing figure chunk", async () => {
      const cold = await coldTab(context, "/new");
      try {
        let blocking = true;
        await cold.tab.route(`${origin}/_next/static/chunks/**`, async (route) => {
          if (!blocking || route.request().resourceType() !== "script") return route.fallback();
          const response = await route.fetch();
          const body = await response.text();
          if (body.includes("data-figure")) return route.abort("failed");
          return route.fulfill({ response, body });
        });
        await cold.open();
        const retry = cold.tab.getByRole("button", { name: "Retry", exact: true });
        step("the empty chat's figure: a chunk that fails to download shows an error with Retry", await shows(retry, 20_000), "no Retry");
        step("the empty chat's figure: the composer still works", await shows(cold.tab.getByPlaceholder("Ask anything"), 5_000), "no composer");
        blocking = false;
        await retry.click();
        step("the empty chat's figure: Retry draws it", await shows(cold.tab.locator('[data-figure="dish"]'), 15_000), "no figure");
      } finally {
        await cold.context.close();
      }
    }, step);

    // The prompt map of a long thread is its own chunk. Failing it leaves the thread readable, with Retry.
    await guard("a failing prompt map chunk", async () => {
      const cold = await coldTab(context, `/c/${chatId}`);
      try {
        let blocking = true;
        await cold.tab.route(`${origin}/_next/static/chunks/**`, async (route) => {
          if (!blocking || route.request().resourceType() !== "script") return route.fallback();
          const response = await route.fetch();
          const body = await response.text();
          if (body.includes("Prompts in this chat") && !body.includes("Make a table")) return route.abort("failed");
          return route.fulfill({ response, body });
        });
        await cold.open();
        const retry = cold.tab.getByRole("button", { name: "Retry", exact: true });
        step("the prompt map: a chunk that fails to download shows an error with Retry", await shows(retry, 20_000), "no Retry");
        step("the prompt map: the messages still show", await shows(cold.tab.locator('[data-message-role="assistant"]'), 5_000), "no messages");
        blocking = false;
        await retry.click();
        step("the prompt map: Retry draws it", await shows(cold.tab.getByRole("navigation", { name: "Prompts in this chat" }).or(cold.tab.getByRole("button", { name: /Prompts/ })), 15_000), "no map");
      } finally {
        await cold.context.close();
      }
    }, step);

    // On a phone the artifact opens over the page as a dialog. Until its code arrives the reader must still be able to leave.
    await guard("the phone artifact", async () => {
      const { context: browser, tab } = await savedChat(context, chatId, PHONE);
      try {
        const gate = await gateScripts(tab, origin);
        const dialog = tab.getByRole("dialog", { name: "Artifact", exact: true });
        const open = tab.locator("[data-artifact-card]").getByRole("button", { name: /^Open / }).first();
        try {
          await open.tap();
          step("phone artifact: opens at once while its code is held", await shows(dialog, 5_000), `held ${gate.requests.length} scripts`);
          const close = dialog.getByRole("button", { name: "Close", exact: true });
          step("phone artifact: a Close control shows before the panel's code arrives", await shows(close, 3_000), "no Close");
          await shot("phone-artifact-held", tab);
          await close.tap().catch(() => {});
          step("phone artifact: a tap on Close dismisses it while the code is held", await dialog.waitFor({ state: "hidden", timeout: 3_000 }).then(() => true, () => false), "the dialog is still open");
          await open.tap();
          await shows(dialog, 5_000);
          await tab.keyboard.press("Escape");
          step("phone artifact: Escape dismisses it while the code is held", await dialog.waitFor({ state: "hidden", timeout: 3_000 }).then(() => true, () => false), "the dialog is still open");
        } finally {
          await gate.release();
        }
      } finally {
        await browser.close();
      }
    }, step);

    // Enter, then Escape, while the palette's list downloads: the list must not pick a row after the palette is gone.
    await guard("the palette dismissed while loading", async () => {
      const { context: browser, tab } = await savedChat(context, chatId, DESKTOP);
      try {
        const gate = await gateScripts(tab, origin);
        const dialog = tab.getByRole("dialog", { name: "Command palette", exact: true });
        await tab.keyboard.press("Control+k");
        await dialog.waitFor({ timeout: 5_000 });
        await tab.keyboard.press("Enter");
        await tab.keyboard.press("Escape");
        await Promise.all([gate.release(), dialog.waitFor({ state: "hidden", timeout: 5_000 }).catch(() => {})]);
        await idle(tab);
        await frames(tab, 30);
        await idle(tab);
        const path = new URL(tab.url()).pathname;
        step("palette: Enter then Escape while the list loads picks nothing", path === `/c/${chatId}` && !(await dialog.isVisible()), `at ${path}`);
      } finally {
        await browser.close();
      }
    }, step);

    // An Enter typed for a query only message search answers waits for that search.
    await guard("the palette's message search", async () => {
      const { context: browser, tab } = await savedChat(context, chatId, DESKTOP);
      try {
        const gate = await gateScripts(tab, origin);
        const dialog = tab.getByRole("dialog", { name: "Command palette", exact: true });
        await tab.keyboard.press("Control+k");
        await dialog.waitFor({ timeout: 5_000 });
        await tab.keyboard.type("SQLite");
        await tab.keyboard.press("Enter");
        await gate.release();
        const opened = await eventually(() => tab.url(), (url) => new URL(url).searchParams.has("m"), { timeoutMs: 10_000, what: "Enter to open the message hit" }).then(() => true, () => false);
        step("palette: Enter typed before message search answers opens the hit once it arrives", opened, tab.url());
      } finally {
        await browser.close();
      }
    }, step);

    // The first prompt must stay on screen while the reply's code is held, also when the page refreshes the chat.
    await guard("the first prompt", async () => {
      const fresh = await coldTab(context, "/new");
      try {
        await fresh.tab.addInitScript(watchPrompt);
        await fresh.open();
        await fresh.tab.getByRole("button", { name: "Make a table" }).waitFor({ timeout: 30_000 });
        await fresh.tab.waitForLoadState("networkidle");
        const gate = await gateScripts(fresh.tab, origin);
        try {
          const composer = fresh.tab.getByPlaceholder("Ask anything");
          await composer.fill("[qa:markdown] first prompt");
          await composer.press("Enter");
          await shows(fresh.tab.locator("[data-turn-id]"), 5_000);
          await fresh.tab.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout: 30_000 });
          await eventually(() => new URL(fresh.tab.url()).searchParams.has("new"), (has) => !has, { timeoutMs: 15_000, what: "the page to drop ?new after the reply" }).catch(() => {});
          await frames(fresh.tab, 20);
          await shot("first-prompt-held", fresh.tab);
        } finally {
          await gate.release();
        }
        await shows(fresh.tab.locator('[data-message-role="assistant"] h2, [data-message-role="assistant"] p'), 30_000);
        const seen = await fresh.tab.evaluate(() => window.__prompt);
        step("a first prompt never leaves the screen while the reply's code loads", seen.shown > 0 && seen.lost === 0, JSON.stringify(seen));
        const freshId = new URL(fresh.tab.url()).pathname.split("/").pop();
        if (/^[\w-]+$/.test(freshId)) await page.request.delete(`${origin}/api/chats/${freshId}`);
      } finally {
        await fresh.context.close();
      }
    }, step);

    // A tool's row keeps its name and status while the code of its card is held.
    await guard("the tool row", async () => {
      const fresh = await coldTab(context, "/new");
      try {
        await fresh.open();
        await fresh.tab.getByRole("button", { name: "Make a table" }).waitFor({ timeout: 30_000 });
        await fresh.tab.waitForLoadState("networkidle");
        const gate = await gateScripts(fresh.tab, origin);
        try {
          const composer = fresh.tab.getByPlaceholder("Ask anything");
          await composer.fill("[qa:all] a dashboard");
          await composer.press("Enter");
          const row = fresh.tab.locator('[data-tool-name="render_ui"]');
          const seen = await eventually(
            async () => ((await row.count()) > 0 ? { name: true, status: await row.first().getAttribute("data-tool-status") } : null),
            (value) => value !== null && value.status !== null,
            { timeoutMs: 15_000, what: "the render_ui row to show its status" },
          ).catch(() => null);
          step("a tool's row shows its name and status while its card's code is held", seen !== null, `held ${gate.requests.length} scripts`);
          await shot("tool-row-held", fresh.tab);
        } finally {
          await gate.release();
        }
        step(
          "the row gives way to the card once its code arrives",
          await fresh.tab.locator("[data-tool-loading]").first().waitFor({ state: "hidden", timeout: 30_000 }).then(() => true, () => false),
          "the row is still loading",
        );
        const chat = new URL(fresh.tab.url()).pathname.split("/").pop();
        if (/^[\w-]+$/.test(chat)) await page.request.delete(`${origin}/api/chats/${chat}`);
      } finally {
        await fresh.context.close();
      }
    }, step);

    // A popover opens above its trigger, so its top edge moves if its height changes when its code arrives. Its panel
    // and its loading rows must stay as tall as each other whatever the text size and the fonts.
    const variants = [
      { label: "", prepare: undefined },
      { label: " at the largest text size", prepare: (tab) => tab.addInitScript(() => document.addEventListener("DOMContentLoaded", () => document.documentElement.setAttribute("data-text-size", "xl"))) },
      { label: " with the font files blocked", prepare: (tab) => tab.route("**/*.woff2", (route) => route.abort()) },
      // A slow machine reads the popover early in its 150ms open animation. Stretching the animation does that on any machine.
      { label: " with a slow open animation", prepare: (tab) => tab.addInitScript(() => document.addEventListener("DOMContentLoaded", () => {
        const style = document.createElement("style");
        style.textContent = '[data-slot="popover-content"] { animation-duration: 2s !important; }';
        document.head.append(style);
      })) },
    ];
    for (const variant of variants) {
      for (const spec of [
        { name: "Tools", trigger: (tab) => tab.getByRole("button", { name: /^Tools/ }), container: "[data-tools-sheet]" },
      ]) {
        const { context: browser, tab } = await savedChat(context, chatId, DESKTOP, variant.prepare);
        try {
          const gate = await gateScripts(tab, origin);
          const container = tab.locator(spec.container);
          await spec.trigger(tab).click();
          await container.waitFor({ timeout: 5_000 });
          await opened(container, spec.name);
          await frames(tab, 3);
          const held = await top(container);
          const slug = `${spec.name.toLowerCase().replace(" ", "-")}${variant.label.replaceAll(" ", "-")}`;
          await shot(`${slug}-height-before`, tab);
          await gate.release();
          await eventually(() => container.locator('[role="status"][aria-label="Loading"]').count(), (count) => count === 0, { timeoutMs: 10_000, what: `${spec.name} code to arrive` });
          await frames(tab, 10);
          const after = await top(container);
          await shot(`${slug}-height-after`, tab);
          step(`${spec.name}${variant.label}: the popover's top edge stays put when its code arrives`, Math.abs(after - held) <= 1, `top ${held}px while loading, ${after}px after`);
        } catch (error) {
          step(`${spec.name}${variant.label}: ran to the end`, false, String(error.message).split("\n")[0]);
        } finally {
          await browser.close();
        }
      }
    }
  } finally {
    const deleted = await page.request.delete(`${origin}/api/chats/${chatId}`);
    step("the fixture chat is deleted", deleted.ok(), `HTTP ${deleted.status()}`);
  }
}
