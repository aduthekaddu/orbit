import { eventually } from "../../../../src/lib/eventually.mjs";

// Issue #310: a feature whose code loads when it first opens must still open at once and work, also when that code
// arrives late. Each slow check loads a saved chat cold, holds every script the page asks for after that, opens the
// feature, then lets the scripts through. Each warm check hovers the trigger first, as a pointer does on its way to
// a click, and requires the feature to open without a loading state.

const PROMPTS = ["[qa:markdown] Deploy guide", "[qa:artifact-react] A counter"];
const DESKTOP = { viewport: { width: 1280, height: 800 } };
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
// The status a feature shows while its code loads.
const loading = (container) => container.getByRole("status", { name: "Loading", exact: true });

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

async function savedChat(context, chatId, device) {
  const cold = await coldTab(context, `/c/${chatId}`, device);
  await cold.open();
  await cold.tab.locator('[data-message-role="assistant"]').getByRole("heading", { name: "Deploy Orbit to a small server" }).waitFor({ timeout: 30_000 });
  await cold.tab.getByRole("button", { name: /^Open / }).first().waitFor({ timeout: 30_000 });
  await cold.tab.waitForLoadState("networkidle");
  return cold;
}

// Holds every script the page requests from now on, as a slow network would, until release().
async function holdScripts(tab, origin) {
  const gate = Promise.withResolvers();
  const held = [];
  await tab.route(`${origin}/_next/static/chunks/**`, async (route) => {
    if (route.request().resourceType() !== "script") return route.fallback();
    held.push(route.request().url());
    await gate.promise;
    await route.continue();
  });
  return {
    held,
    release: async () => {
      gate.resolve();
      await tab.unrouteAll({ behavior: "wait" });
    },
  };
}

// Records, on every animation frame, whether the container shows and whether it shows the loading status.
function watchFrames(container) {
  const frames = [];
  const tick = () => {
    const box = document.querySelector(container);
    if (box) frames.push(box.querySelector('[role="status"][aria-label="Loading"]') !== null);
    if (frames.length < 120) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.__frames = frames;
}

const box = async (element) => {
  const rect = await element.boundingBox();
  return rect && `${Math.round(rect.x)},${Math.round(rect.y)},${Math.round(rect.width)}x${Math.round(rect.height)}`;
};

function features(device) {
  const phone = device === PHONE;
  const dialog = (tab, name) => tab.getByRole("dialog", { name, exact: true });
  return [
    {
      name: "Share",
      trigger: (tab) => tab.getByRole("button", { name: "Share", exact: true }),
      container: (tab) => dialog(tab, "Share chat"),
      selector: '[role="dialog"]',
      content: (tab) => dialog(tab, "Share chat").getByRole("region", { name: "Preview" }).getByRole("heading", { name: "Deploy Orbit to a small server" }),
      works: async (tab) => shows(dialog(tab, "Share chat").getByRole("button", { name: "Create link" })),
    },
    {
      name: "Artifact panel",
      trigger: (tab) => tab.locator("[data-artifact-card]").getByRole("button", { name: /^Open / }).first(),
      // The chat column narrows when the panel opens beside it.
      moves: true,
      container: (tab) => (phone ? tab.getByRole("dialog", { name: "Artifact" }) : tab.getByRole("complementary", { name: "Artifact" })),
      selector: phone ? '[role="dialog"]' : 'aside[aria-label="Artifact"]',
      content: (tab) => (phone ? tab.getByRole("dialog", { name: "Artifact" }) : tab.getByRole("complementary", { name: "Artifact" })).getByRole("tablist", { name: "Artifact view" }),
      // The React preview also loads its transpiler on first use.
      works: async (tab) => {
        await tab.locator("iframe").contentFrame().getByRole("button", { name: "Count 0", exact: true }).click();
        return shows(tab.locator("iframe").contentFrame().getByRole("button", { name: "Count 1", exact: true }));
      },
    },
    {
      name: "Files",
      trigger: (tab) => tab.getByRole("button", { name: "Files", exact: true }),
      container: (tab) => dialog(tab, "Files"),
      selector: '[role="dialog"]',
      content: (tab) => dialog(tab, "Files").getByText("No files", { exact: true }),
      works: async () => true,
    },
    ...(phone
      ? []
      : [
          {
            name: "Tools",
            trigger: (tab) => tab.getByRole("button", { name: /^Tools/ }),
            container: (tab) => tab.locator("[data-tools-sheet]"),
            selector: "[data-tools-sheet]",
            // With no tool set up on this server the panel says so instead of listing switches.
            content: (tab) => tab.locator("[data-tools-sheet]").getByRole("switch").or(tab.locator("[data-tools-sheet]").getByText("No tools available")),
            works: async (tab) => {
              const toggle = tab.locator("[data-tools-sheet]").getByRole("switch").first();
              if ((await toggle.count()) === 0) return shows(tab.locator("[data-tools-sheet]").getByText("No tools available"));
              const before = await toggle.getAttribute("aria-checked");
              await toggle.click();
              const flipped = await eventually(() => toggle.getAttribute("aria-checked"), (now) => now !== before, { timeoutMs: 5_000, what: "the tool switch to flip" }).then(() => true, () => false);
              await toggle.click();
              await eventually(() => toggle.getAttribute("aria-checked"), (now) => now === before, { timeoutMs: 5_000, what: "the tool switch to flip back" });
              return flipped;
            },
          },
          {
            name: "Model picker",
            trigger: (tab) => tab.locator("[data-model-chip]"),
            container: (tab) => tab.locator("[data-model-picker]"),
            selector: "[data-model-picker]",
            content: (tab) => tab.locator("[data-model-picker]").getByRole("button", { name: "mock-genui" }),
            works: async (tab) => shows(tab.locator("[data-model-picker]").getByRole("button", { name: "mock-genui" })),
          },
          {
            name: "Command palette",
            open: async (tab) => {
              await tab.keyboard.press("Control+k");
              await dialog(tab, "Command palette").waitFor({ timeout: 5_000 }).catch(() => {});
              await tab.keyboard.type("Settings");
            },
            // The Search button in the sidebar opens the palette too, and hovering it starts the download.
            warm: (tab) => tab.getByRole("button", { name: /^Search/ }).hover(),
            container: (tab) => dialog(tab, "Command palette"),
            selector: '[role="dialog"]',
            content: (tab) => dialog(tab, "Command palette").getByRole("option", { name: "Settings" }),
            works: async (tab) => (await dialog(tab, "Command palette").getByPlaceholder("Search").inputValue()) === "Settings",
          },
        ]),
  ];
}

async function slowFirstUse(context, chatId, device, feature, label) {
  const { step, origin, shot } = context;
  const name = label.toLowerCase().replaceAll(" ", "-");
  const { context: browser, tab } = await savedChat(context, chatId, device);
  try {
    const trigger = feature.trigger?.(tab);
    // A modal hides the page from the accessibility tree, so the trigger is measured through its element.
    const handle = trigger ? await trigger.elementHandle() : null;
    const before = handle ? await box(handle) : null;
    const scripts = await holdScripts(tab, origin);
    try {
      await (feature.open ? feature.open(tab) : trigger.click());
      const opened = await shows(feature.container(tab), 5_000);
      step(`${label}: opens at once while its code is still loading`, opened, `held ${scripts.held.length} scripts`);
      const state = await eventually(
        async () => ({ content: await feature.content(tab).first().isVisible(), loading: await loading(feature.container(tab)).isVisible() }),
        (seen) => seen.content || seen.loading,
        { timeoutMs: 5_000, what: `${label} to show its content or a loading state` },
      ).catch((error) => ({ error: error.message }));
      step(`${label}: shows its content or a loading state, never an empty panel`, !state.error, state.error ?? JSON.stringify(state));
      await shot(`${name}-held`, tab);
      if (handle && !feature.moves) {
        const after = await box(handle);
        step(`${label}: the trigger keeps its place`, after === before, `before ${before}, after ${after}`);
      }
    } finally {
      await scripts.release();
    }
    step(`${label}: fills in once its code arrives`, await shows(feature.content(tab)), "content did not show");
    await shot(`${name}-filled`, tab);
    const works = await feature.works(tab).catch((error) => error.message.split("\n")[0]);
    step(`${label}: works on first use`, works === true, works === false ? "the first action did not take effect" : String(works));
    step(`${label}: no loading state is left`, !(await loading(feature.container(tab)).isVisible()), "the loading status is still on screen");
  } finally {
    await browser.close();
  }
}

// A warm-up's downloads are done once a whole idle period passes with no script starting or in flight. Code can load
// in steps, each after the one before, so one quiet moment between steps is not enough.
function trackScripts(tab) {
  let started = 0;
  const inFlight = new Set();
  const done = (request) => inFlight.delete(request);
  tab.on("request", (request) => {
    if (request.resourceType() !== "script") return;
    started += 1;
    inFlight.add(request);
  });
  tab.on("requestfinished", done);
  tab.on("requestfailed", done);
  const idle = () => tab.evaluate(() => new Promise((resolve) => requestIdleCallback(() => resolve(), { timeout: 5_000 })));
  return async () => {
    await eventually(
      async () => {
        const before = started;
        await idle();
        await eventually(() => inFlight.size, (count) => count === 0, { timeoutMs: 15_000, what: "the scripts a warm-up asked for" });
        await idle();
        return started === before && inFlight.size === 0;
      },
      Boolean,
      { timeoutMs: 30_000, what: "an idle period with no script loading" },
    );
  };
}

async function warmUse(context, chatId, feature, label) {
  const { step } = context;
  const { context: browser, tab } = await savedChat(context, chatId, DESKTOP);
  try {
    const settled = trackScripts(tab);
    await (feature.warm ? feature.warm(tab) : feature.trigger(tab).hover());
    await settled();
    await tab.evaluate(watchFrames, feature.selector);
    await (feature.open ? feature.open(tab) : feature.trigger(tab).click());
    const filled = await shows(feature.content(tab));
    const frames = await tab.evaluate(() => window.__frames);
    step(`${label}: after a hover it opens without a loading state`, filled && frames.length > 0 && !frames.includes(true), `content ${filled}, frames with the loading state ${frames.filter(Boolean).length} of ${frames.length}`);
  } finally {
    await browser.close();
  }
}

// A code block must never paint without its highlighting: it would flash from plain to colored text.
function watchCode() {
  const seen = { plain: 0, highlighted: 0 };
  const tick = () => {
    for (const pre of document.querySelectorAll("[data-message-role] pre")) {
      if (pre.querySelector("span.token")) seen.highlighted += 1;
      else seen.plain += 1;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.__code = seen;
}

export default async function lazyFeatures(context) {
  const { page, origin, step, useProvider, shot } = context;
  await useProvider();
  await page.goto(`${origin}/new`);
  for (const [index, prompt] of PROMPTS.entries()) await send(page, prompt, index);
  await page.waitForURL(/\/c\/[^/?]+$/, { timeout: 15_000 });
  const chatId = new URL(page.url()).pathname.split("/").pop();
  try {
    for (const device of [DESKTOP, PHONE]) {
      for (const feature of features(device)) {
        const label = device === PHONE ? `phone ${feature.name}` : feature.name;
        await slowFirstUse(context, chatId, device, feature, label);
        if (device === DESKTOP) await warmUse(context, chatId, feature, label);
      }
    }

    const saved = await coldTab(context, `/c/${chatId}`);
    try {
      await saved.tab.addInitScript(watchCode);
      await saved.open();
      await saved.tab.locator('[data-message-role="assistant"] pre span.token').first().waitFor({ timeout: 30_000 });
      const code = await saved.tab.evaluate(() => window.__code);
      step("a saved chat paints its code highlighted from the first frame", code.plain === 0 && code.highlighted > 0, JSON.stringify(code));
    } finally {
      await saved.context.close();
    }

    const fresh = await coldTab(context, "/new");
    try {
      await fresh.open();
      await fresh.tab.getByRole("button", { name: "Make a table" }).waitFor({ timeout: 30_000 });
      await fresh.tab.waitForLoadState("networkidle");
      const scripts = await holdScripts(fresh.tab, origin);
      try {
        const composer = fresh.tab.getByPlaceholder("Ask anything");
        await composer.fill("[qa:wide-code] first reply");
        await composer.press("Enter");
        step(
          "a first message in a new chat shows at once while the reply's code loads",
          await shows(fresh.tab.locator("[data-turn-id]").getByText("first reply"), 5_000),
          `held ${scripts.held.length} scripts`,
        );
        await shot("first-reply-held", fresh.tab);
      } finally {
        await scripts.release();
      }
      step("the first reply shows its code highlighted", await shows(fresh.tab.locator('[data-message-role="assistant"] pre span.token'), 30_000), "no highlighted code");
      await shot("first-reply", fresh.tab);
      const url = fresh.tab.url();
      const freshId = new URL(url).pathname.split("/").pop();
      if (/^[\w-]+$/.test(freshId)) await page.request.delete(`${origin}/api/chats/${freshId}`);
    } finally {
      await fresh.context.close();
    }
  } finally {
    const deleted = await page.request.delete(`${origin}/api/chats/${chatId}`);
    step("the fixture chat is deleted", deleted.ok(), `HTTP ${deleted.status()}`);
  }
}
