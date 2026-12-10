import Database from "better-sqlite3";
import { eventually } from "../../../../src/lib/eventually.mjs";
import { githubSave } from "../../../../scripts/qa/settings-save.mjs";

// The Appearance section in /settings (slice 14, turn 3): rows, touch targets, each choice applied at once and
// saved, first paint from the server with and without JavaScript, system theme, a rapid-change race, a failed
// save that rolls back, route status codes, and the auth pages staying dark.

const ROWS = {
  Theme: ["Dark", "Dim", "Light", "System"],
  "Text size": ["Small", "Medium", "Large", "Extra large"],
  "Reply font": ["Sans", "Serif"],
  "Chat width": ["Normal", "Wide"],
  Accent: ["Pear", "Cobalt", "Ink"],
};
const ROOT_SIZES = { Small: 15, Medium: 16, Large: 18, "Extra large": 20 };
const DEFAULTS = { theme: "dark", textSize: "md", replyFont: "sans", chatWidth: "normal", accent: "pear" };
// Each stored legacy accent and the new one it reads as. The dark preset colors come from proto/core/tokens.css.
const LEGACY = { sun: "pear", sky: "cobalt", rose: "pear", sand: "ink" };
const DARK_ACCENT = { pear: "#c8dc6c", cobalt: "#8ab4ff", ink: "#eeece6" };
const DARK_PAGE = "#1c1b19";
const FIELD_PAGES = ["/settings", "/tools", "/memory", "/files", "/artifacts", "/admin"];
const FIELDS = 'input:not([type="checkbox"], [type="radio"], [type="hidden"], [type="file"]), textarea, select, [contenteditable="true"]';
const PREFERENCES = "**/api/preferences";
const LAST_WORDS = "only a guess about the future";
const isDark = (paint) => paint.luminance < 0.1;
const isLight = (paint) => paint.luminance > 0.5;

// The page background and the appearance attributes on <html>, read in the page.
function readPaint() {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = getComputedStyle(document.body).backgroundColor;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  const channel = (value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const html = document.documentElement;
  return {
    background: `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`,
    luminance: 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b),
    theme: html.getAttribute("data-theme"),
    textSize: html.getAttribute("data-text-size"),
    replyFont: html.getAttribute("data-reply-font"),
    chatWidth: html.getAttribute("data-chat-width"),
    accent: html.getAttribute("data-accent"),
    rootFontSize: parseFloat(getComputedStyle(html).fontSize),
  };
}

function hexLuminance(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex ?? "");
  if (!match) return NaN;
  const channel = (value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = [0, 2, 4].map((at) => parseInt(match[1].slice(at, at + 2), 16));
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

async function rawHead(request, url) {
  const html = await (await request.get(url)).text();
  return {
    tag: /<html[^>]*>/.exec(html)?.[0] ?? "no <html> tag",
    themeColors: [...html.matchAll(/<meta[^>]*name="theme-color"[^>]*>/g)].map((match) => match[0]),
  };
}

const metaColor = (meta) => /content="([^"]+)"/.exec(meta)?.[1];
const firstFamily = (family) => (family ?? "").split(",")[0].trim().replace(/^["']|["']$/g, "");

// Every visible radio in the section must take a tap 21.5px from its center on each side: a 44px hit area,
// whether the box itself is 44px or a pseudo-element grows it.
function hitAreas(radios) {
  return radios
    .filter((el) => el.checkVisibility({ checkVisibilityCSS: true }))
    .map((el) => {
      el.scrollIntoView({ block: "center", inline: "center" });
      const rect = el.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const probes = { up: [x, y - 21.5], down: [x, y + 21.5], left: [x - 21.5, y], right: [x + 21.5, y] };
      const misses = Object.entries(probes)
        .filter(([, [px, py]]) => {
          const hit = document.elementFromPoint(px, py);
          return !hit || !el.contains(hit);
        })
        .map(([side]) => side);
      return { name: el.getAttribute("aria-label") || el.textContent.trim(), box: `${Math.round(rect.width)}x${Math.round(rect.height)}`, misses };
    });
}

export default async function appearance({ page, origin, step, shot }) {
  const browser = page.context().browser();
  const section = (target) => target.getByRole("region", { name: "Appearance" });
  const radio = (target, name) => section(target).getByRole("radio", { name, exact: true });
  const paint = (target = page) => target.evaluate(readPaint);
  const settingsUrl = `${origin}/settings`;

  const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
  const chatUrl = `${origin}/c/${id}`;
  await page.goto(chatUrl);
  const composer = page.getByPlaceholder("Ask anything");
  await eventually(() => composer.isEnabled(), Boolean, { timeoutMs: 15_000, what: "the composer to accept input" });
  await composer.fill("[qa:markdown] Write a deploy guide for Orbit.");
  await composer.press("Enter");
  await page.locator('[data-message-role="assistant"]').getByText(LAST_WORDS).waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: "Send" }).waitFor({ timeout: 30_000 });
  await eventually(
    async () => JSON.stringify(await (await page.request.get(`${origin}/api/chats/${id}`)).json()),
    (body) => body.includes(LAST_WORDS),
    { timeoutMs: 30_000, what: "the reply to be saved", intervalMs: 250 },
  );

  // Picks an option and waits for its save to answer. Returns the PATCH status, or 0 when nothing was sent.
  async function pick(name, target = page) {
    const saved = target
      .waitForResponse((response) => response.url().endsWith("/api/preferences") && response.request().method() === "PATCH", { timeout: 10_000 })
      .catch(() => null);
    await radio(target, name).click();
    const response = await saved;
    await eventually(() => radio(target, name).getAttribute("aria-checked"), (value) => value === "true", { timeoutMs: 5_000, what: `${name} to be selected` }).catch(() => {});
    return response?.status() ?? 0;
  }

  // Sets choices through the section when it exists, otherwise through the route, so later checks still run.
  async function choose(names, patch, hasSection) {
    if (hasSection) {
      await page.goto(settingsUrl);
      await section(page).waitFor({ timeout: 10_000 });
      for (const name of names) await pick(name);
      return;
    }
    await page.request.patch(`${origin}/api/preferences`, { data: patch });
  }

  try {
    // 1. Rows at 1440 and 390 with touch.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(settingsUrl);
    await githubSave(page).waitFor({ timeout: 15_000 });
    const darkPaint = await paint();
    const hasSection = await section(page).waitFor({ timeout: 10_000 }).then(() => true, () => false);
    step("1440: /settings has an Appearance section", hasSection, "no region named Appearance");
    const heading = await section(page).getByRole("heading", { name: "Appearance", level: 2 }).isVisible().catch(() => false);
    step("1440: the Appearance section has an h2 Appearance heading", heading, "no h2 named Appearance");
    const rowsAt = async (target) => {
      const shown = [];
      for (const label of Object.keys(ROWS)) {
        if (await section(target).getByText(label, { exact: true }).first().isVisible().catch(() => false)) shown.push(label);
      }
      return shown;
    };
    const wideRows = await rowsAt(page);
    step("1440: five rows show", wideRows.length === 5, `shown: ${wideRows.join(", ") || "none"}`);
    const missing = [];
    for (const [row, names] of Object.entries(ROWS)) {
      for (const name of names) if ((await radio(page, name).count()) !== 1) missing.push(`${row}/${name}`);
    }
    step("1440: every row offers its options as radios", missing.length === 0, `missing: ${missing.join(", ")}`);
    await shot("settings-1440");

    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await phone.addCookies(await page.context().cookies());
    const mobile = await phone.newPage();
    await mobile.goto(settingsUrl);
    await githubSave(mobile).waitFor({ timeout: 15_000 });
    const phoneSection = await section(mobile).waitFor({ timeout: 10_000 }).then(() => true, () => false);
    const narrowRows = await rowsAt(mobile);
    step("390: four rows show and Chat width is hidden", phoneSection && narrowRows.length === 4 && !narrowRows.includes("Chat width"), `shown: ${narrowRows.join(", ") || "none"}`);
    const areas = phoneSection ? await section(mobile).getByRole("radio").evaluateAll(hitAreas) : [];
    const small = areas.filter((area) => area.misses.length > 0);
    console.log(`390 toggle boxes: ${areas.map((area) => `${area.name} ${area.box}`).join(", ") || "none"}`);
    step(
      "390: every Appearance toggle has a 44px hit area",
      areas.length > 0 && small.length === 0,
      areas.length ? small.map((area) => `${area.name} ${area.box} misses ${area.misses.join("/")}`).join(", ") : "no toggles",
    );
    await mobile.evaluate(() => window.scrollTo(0, 0));
    await shot("settings-390", mobile);
    await phone.close();

    // 2. Light applies at once, survives a reload, and is in the server HTML.
    if (hasSection) {
      await page.evaluate(() => {
        window.__sameDocument = true;
      });
      const status = await pick("Light");
      step("picking Light saves with 200", status === 200, `PATCH answered ${status}`);
      const light = await eventually(paint, (value) => value.background !== darkPaint.background, { timeoutMs: 5_000, what: "the background to change" }).catch(() => null);
      const sameDocument = await page.evaluate(() => window.__sameDocument === true);
      step("Light changes the page background without a reload", Boolean(light) && isLight(light) && sameDocument, `before ${darkPaint.background}, after ${light?.background ?? "unchanged"}, same document ${sameDocument}`);
      await page.reload();
      await section(page).waitFor({ timeout: 10_000 });
      step("Light is still selected after a reload", (await radio(page, "Light").getAttribute("aria-checked")) === "true", "Light is not checked");
    } else {
      step("picking Light saves with 200", false, "no Appearance section");
      step("Light changes the page background without a reload", false, "no Appearance section");
      step("Light is still selected after a reload", false, "no Appearance section");
      await page.request.patch(`${origin}/api/preferences`, { data: { theme: "light" } });
    }
    const lightHead = await rawHead(page.request, chatUrl);
    console.log(`raw ${lightHead.tag} ${lightHead.themeColors.join(" ")}`);
    step("the server HTML has data-theme=\"light\"", /\sdata-theme="light"/.test(lightHead.tag), lightHead.tag);
    const lightColor = metaColor(lightHead.themeColors[0]);
    step("the server HTML has one light theme-color", lightHead.themeColors.length === 1 && hexLuminance(lightColor) > 0.5, lightHead.themeColors.join(" ") || "no theme-color meta");

    // 3. The server paints the theme with JavaScript off.
    const noScript = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1440, height: 900 }, storageState: await page.context().storageState() });
    const still = await noScript.newPage();
    await still.goto(chatUrl);
    await shot("first-paint-light-nojs", still);
    const stillPaint = await paint(still);
    step("with JavaScript off the chat paints light", isLight(stillPaint) && stillPaint.theme === "light", `background ${stillPaint.background}, data-theme ${stillPaint.theme}`);
    await noScript.close();

    // 4. With JavaScript on, the background the server HTML paints, read while the app's scripts are held,
    // matches the one after hydration.
    const scripts = Promise.withResolvers();
    const chunks = `${origin}/_next/static/chunks/**`;
    const holdScripts = async (route) => {
      if (route.request().resourceType() !== "script") return route.fallback();
      await scripts.promise;
      await route.continue();
    };
    await page.route(chunks, holdScripts);
    let beforeScripts;
    try {
      await page.goto(chatUrl, { waitUntil: "commit" });
      await page.waitForFunction(() => document.body && getComputedStyle(document.body).backgroundColor !== "rgba(0, 0, 0, 0)", null, { timeout: 15_000 });
      beforeScripts = await paint();
    } finally {
      scripts.resolve();
    }
    await eventually(() => composer.isEnabled(), Boolean, { timeoutMs: 15_000, what: "the chat to hydrate" });
    const hydrated = await paint();
    await page.unroute(chunks, holdScripts);
    step(
      "the background before any script runs matches the one after hydration",
      beforeScripts.background === hydrated.background && beforeScripts.theme === hydrated.theme && isLight(hydrated),
      `before scripts ${beforeScripts.background} data-theme ${beforeScripts.theme}, hydrated ${hydrated.background} data-theme ${hydrated.theme}`,
    );

    // 5. System follows the operating system with no reload.
    await choose(["System"], { theme: "system" }, hasSection);
    await page.evaluate(() => {
      window.__sameDocument = true;
    });
    await page.emulateMedia({ colorScheme: "dark" });
    const systemDark = await eventually(paint, isDark, { timeoutMs: 5_000, what: "a dark page" }).catch(() => paint());
    await shot("system-dark");
    await page.emulateMedia({ colorScheme: "light" });
    const systemLight = await eventually(paint, isLight, { timeoutMs: 5_000, what: "a light page" }).catch(() => paint());
    await shot("system-light");
    const kept = await page.evaluate(() => window.__sameDocument === true);
    step("System is dark under a dark OS and light under a light OS, with no reload", isDark(systemDark) && isLight(systemLight) && kept && systemLight.theme === "system", `dark OS ${systemDark.background}, light OS ${systemLight.background}, data-theme ${systemLight.theme}, same document ${kept}`);
    const systemHead = await rawHead(page.request, chatUrl);
    step("System sends two theme-color metas with media queries", systemHead.themeColors.length === 2 && systemHead.themeColors.every((meta) => /media="[^"]*prefers-color-scheme/.test(meta)), systemHead.themeColors.join(" ") || "no theme-color meta");
    await page.emulateMedia({ colorScheme: null });

    // 6. Dim, text sizes, reply font, chat width, and accents.
    if (hasSection) {
      await page.goto(settingsUrl);
      await section(page).waitFor({ timeout: 10_000 });
      await pick("Dim");
      const dim = await paint();
      step("Dim is dark and differs from Dark", dim.theme === "dim" && isDark(dim) && dim.background !== darkPaint.background, `dim ${dim.background}, dark ${darkPaint.background}, data-theme ${dim.theme}`);
      const sizes = [];
      for (const [name, px] of Object.entries(ROOT_SIZES)) {
        await pick(name);
        const read = await eventually(paint, (value) => value.rootFontSize === px, { timeoutMs: 5_000, what: `a ${px}px root` }).catch(() => paint());
        sizes.push(`${name} ${read.rootFontSize}px`);
        step(`${name} sets the root font size to ${px}px`, read.rootFontSize === px, `${read.rootFontSize}px, data-text-size ${read.textSize}`);
      }
      await pick("Medium");

      await pick("Serif");
      await page.goto(chatUrl);
      await page.locator('[data-message-role="assistant"]').getByText(LAST_WORDS).waitFor({ timeout: 15_000 });
      const families = await page.evaluate((lastWords) => {
        const face = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).split(",")[0].trim().replace(/^["']|["']$/g, "");
        // The innermost element that holds the words: the reply paragraph, and the text of the person's message.
        const holder = (roots, text) => roots.map((root) => [...root.querySelectorAll("*")].filter((el) => el.textContent.includes(text)).at(-1)).find(Boolean);
        const reply = holder([...document.querySelectorAll('[data-message-role="assistant"]')], lastWords);
        const user = holder([...document.querySelectorAll("[data-turn-id]")], "[qa:markdown]");
        return { reply: reply ? getComputedStyle(reply).fontFamily : null, user: user ? getComputedStyle(user).fontFamily : null, serif: face("--font-newsreader"), sans: face("--font-schibsted") };
      }, LAST_WORDS);
      const replyFirst = firstFamily(families.reply);
      const userFirst = firstFamily(families.user);
      step("Serif sets the reply in a serif and keeps the user message sans", Boolean(families.serif) && replyFirst === families.serif && userFirst === families.sans, `reply ${families.reply ?? "no reply paragraph"}; user ${families.user}; serif face ${families.serif}, sans face ${families.sans}`);
      await page.goto(settingsUrl);
      await pick("Sans");

      const column = async () => {
        await page.goto(chatUrl);
        await page.locator('[data-message-role="assistant"]').getByText(LAST_WORDS).waitFor({ timeout: 15_000 });
        return page.evaluate(() => {
          const reply = document.querySelector('[data-message-role="assistant"]');
          return { width: reply.getBoundingClientRect().width, root: parseFloat(getComputedStyle(document.documentElement).fontSize) };
        });
      };
      const normal = await column();
      await page.goto(settingsUrl);
      await pick("Wide");
      const wide = await column();
      step("the chat column is 736px, and Wide makes it 840px, at 1440", normal.root === 16 && Math.abs(normal.width - 736) <= 0.5 && Math.abs(wide.width - 840) <= 0.5, `assistant box: normal ${normal.width}px, wide ${wide.width}px at root ${wide.root}px`);
      await page.goto(settingsUrl);
      await pick("Normal");

      const markers = [];
      // Pear is the default, so it goes last: picking the selected option again would send nothing.
      for (const name of ["Cobalt", "Ink", "Pear"]) {
        await page.goto(settingsUrl);
        await pick(name);
        await page.goto(chatUrl);
        // Slice 26 took the accent bar off the active row; the accent stays on the focus outline every element carries.
        const activeLink = page.locator('aside nav [data-chat-row] a[aria-current="page"]');
        await activeLink.waitFor({ timeout: 10_000 });
        // The ring is drawn only while the link has keyboard focus, so Tab to it before reading it.
        let focused = false;
        for (let tabs = 0; tabs < 80 && !focused; tabs += 1) {
          await page.keyboard.press("Tab");
          focused = await activeLink.evaluate((link) => link === document.activeElement && link.matches(":focus-visible"));
        }
        const ring = await activeLink.evaluate((link) => {
          const style = getComputedStyle(link);
          return { color: style.outlineColor, drawn: style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0 };
        });
        markers.push(`${name} ${focused && ring.drawn ? ring.color : `no ring (focused ${focused}, outline drawn ${ring.drawn})`}`);
      }
      step("each accent gives the active chat row's focus outline its own color", !markers.some((marker) => marker.includes("no ring")) && new Set(markers.map((marker) => marker.split(" ").slice(1).join(" "))).size === 3, markers.join(", "));
    } else {
      for (const name of ["Dim is dark and differs from Dark", ...Object.entries(ROOT_SIZES).map(([name, px]) => `${name} sets the root font size to ${px}px`), "Serif sets the reply in a serif and keeps the user message sans", "the chat column is 736px, and Wide makes it 840px, at 1440", "each accent gives the active chat row's focus outline its own color"]) {
        step(name, false, "no Appearance section");
      }
    }

    // Rapid changes while the first save is held all persist.
    await page.request.patch(`${origin}/api/preferences`, { data: DEFAULTS });
    if (hasSection) {
      await page.goto(settingsUrl);
      await section(page).waitFor({ timeout: 10_000 });
      const release = Promise.withResolvers();
      const flight = { started: 0, ended: 0, held: false };
      const ended = (request) => {
        if (request.url().endsWith("/api/preferences") && request.method() === "PATCH") flight.ended += 1;
      };
      const answered = (response) => ended(response.request());
      page.on("response", answered);
      page.on("requestfailed", ended);
      const holdFirstSave = async (route) => {
        if (route.request().method() !== "PATCH") return route.fallback();
        flight.started += 1;
        if (!flight.held) {
          flight.held = true;
          await release.promise;
        }
        await route.fallback();
      };
      await page.route(PREFERENCES, holdFirstSave);
      for (const name of ["Dim", "Large", "Serif", "Cobalt"]) await radio(page, name).click();
      await eventually(() => flight.held, Boolean, { timeoutMs: 5_000, what: "the first save to be held" }).catch(() => {});
      release.resolve();
      await eventually(() => flight.started > 0 && flight.ended === flight.started, Boolean, { timeoutMs: 10_000, what: "every save to answer" }).catch(() => {});
      const expected = { theme: "dim", textSize: "lg", replyFont: "serif", accent: "cobalt" };
      const shown = await eventually(paint, (value) => Object.entries(expected).every(([key, want]) => value[key] === want), { timeoutMs: 5_000, what: "the four choices on <html>" }).catch(() => paint());
      step("after the held save answers, <html> keeps all four rapid choices", Object.entries(expected).every(([key, want]) => shown[key] === want), JSON.stringify(shown));
      const stored = await eventually(
        async () => (await page.request.get(`${origin}/api/preferences`)).json().catch(() => ({})),
        (body) => Object.entries(expected).every(([key, want]) => body[key] === want),
        { timeoutMs: 10_000, what: "the four choices to be stored" },
      ).catch(async () => (await page.request.get(`${origin}/api/preferences`)).json().catch(() => ({})));
      step("the server stores all four rapid choices", Object.entries(expected).every(([key, want]) => stored[key] === want), `${flight.started} saves sent, stored ${JSON.stringify(stored)}`);
      await page.unroute(PREFERENCES, holdFirstSave);
      page.off("response", answered);
      page.off("requestfailed", ended);
      await page.reload();
      await section(page).waitFor({ timeout: 10_000 });
      const checked = [];
      for (const name of ["Dim", "Large", "Serif", "Cobalt"]) if ((await radio(page, name).getAttribute("aria-checked")) === "true") checked.push(name);
      step("after a reload Dim, Large, Serif, and Cobalt are selected", checked.length === 4, `checked: ${checked.join(", ") || "none"}`);

      // A failed save puts the old theme back and says so.
      const failSaves = (route) => (route.request().method() === "PATCH" ? route.abort() : route.fallback());
      await page.route(PREFERENCES, failSaves);
      await radio(page, "Light").click();
      const alert = section(page).getByRole("alert").filter({ hasText: "Could not save" });
      step("a failed save shows Could not save", await alert.waitFor({ timeout: 5_000 }).then(() => true, () => false), "no Could not save alert in the section");
      const rolled = await eventually(paint, (value) => value.theme === "dim", { timeoutMs: 5_000, what: "data-theme to return to dim" }).catch(() => paint());
      await shot("save-failed");
      step("a failed save puts data-theme back to dim", rolled.theme === "dim" && (await radio(page, "Dim").getAttribute("aria-checked")) === "true", `data-theme ${rolled.theme}`);
      step("a failed save keeps Large, Serif, and Cobalt", rolled.textSize === "lg" && rolled.replyFont === "serif" && rolled.accent === "cobalt", JSON.stringify(rolled));
      await page.unroute(PREFERENCES, failSaves);

      // A click made while a save is out still saves when that save fails.
      const releaseFailure = Promise.withResolvers();
      let held = false;
      const failFirstSave = async (route) => {
        if (route.request().method() !== "PATCH" || held) return route.fallback();
        held = true;
        await releaseFailure.promise;
        return route.abort();
      };
      await page.route(PREFERENCES, failFirstSave);
      await radio(page, "Light").click();
      await eventually(async () => held, Boolean, { timeoutMs: 5_000, what: "the Light save to be held" });
      await radio(page, "Ink").click();
      releaseFailure.resolve();
      const readStored = async () => (await page.request.get(`${origin}/api/preferences`)).json();
      const storedAfterFailure = await eventually(readStored, (value) => value.accent === "ink", { timeoutMs: 10_000, what: "Ink to reach the server" }).catch(readStored);
      step("a click made during a failed save still saves", storedAfterFailure.accent === "ink" && storedAfterFailure.theme === "dim", JSON.stringify(storedAfterFailure));
      await page.unroute(PREFERENCES, failFirstSave);
      await page.reload();
      await section(page).waitFor({ timeout: 10_000 });
      const sandChecked = await radio(page, "Ink").getAttribute("aria-checked");
      const dimChecked = await radio(page, "Dim").getAttribute("aria-checked");
      step("after a reload Ink is selected and Dim stays", sandChecked === "true" && dimChecked === "true", `Ink ${sandChecked}, Dim ${dimChecked}`);
    } else {
      for (const name of ["after the held save answers, <html> keeps all four rapid choices", "the server stores all four rapid choices", "after a reload Dim, Large, Serif, and Cobalt are selected", "a failed save shows Could not save", "a failed save puts data-theme back to dim", "a failed save keeps Large, Serif, and Cobalt", "a click made during a failed save still saves", "after a reload Ink is selected and Dim stays"]) {
        step(name, false, "no Appearance section");
      }
    }

    // 7. The route parses its input and needs a session.
    const read = await page.request.get(`${origin}/api/preferences`);
    const readBody = await read.json().catch(() => null);
    step("GET /api/preferences answers 200 with the five fields", read.status() === 200 && readBody && Object.keys(DEFAULTS).every((key) => typeof readBody[key] === "string"), `status ${read.status()} ${JSON.stringify(readBody)}`);
    const saved = await page.request.patch(`${origin}/api/preferences`, { data: { accent: "pear" } });
    const savedBody = await saved.json().catch(() => null);
    step("PATCH with one field answers 200 with the full appearance", saved.status() === 200 && savedBody && Object.keys(DEFAULTS).every((key) => typeof savedBody[key] === "string"), `status ${saved.status()} ${JSON.stringify(savedBody)}`);
    for (const [label, data] of [["{}", {}], ['{"theme":"neon"}', { theme: "neon" }], ['{"colour":"red"}', { colour: "red" }], ["invalid JSON", "{not json"]]) {
      const response = await page.request.patch(`${origin}/api/preferences`, { data, headers: { "content-type": "application/json" } });
      step(`PATCH ${label} answers 400`, response.status() === 400, `status ${response.status()}`);
    }
    // A row stored with a legacy accent: the server HTML, the first paint with JavaScript off and the hydrated page all
    // show the nearest new accent, and the next save writes that new name into the row.
    const userId = (await (await page.request.get(`${origin}/api/auth/get-session`)).json())?.user?.id;
    const sandbox = (readonly) => new Database(".verify/sandbox/data/orbit.db", { readonly, fileMustExist: true, timeout: 5_000 });
    const storedAccent = () => {
      const db = sandbox(true);
      try {
        return db.prepare("SELECT accent FROM user_preferences WHERE user_id = ?").get(userId)?.accent;
      } finally {
        db.close();
      }
    };
    const seed = (accent) => {
      const db = sandbox(false);
      try {
        db.prepare("UPDATE user_preferences SET accent = ?, theme = 'dark' WHERE user_id = ?").run(accent, userId);
      } finally {
        db.close();
      }
    };
    const accentPaint = () => {
      const probe = document.createElement("span");
      probe.style.cssText = "position:absolute;visibility:hidden;color:rgb(255 0 255)";
      const inner = document.createElement("span");
      inner.style.color = "var(--accent)";
      probe.append(inner);
      document.body.append(probe);
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const hexOf = (color) => {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        return `#${[...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => v.toString(16).padStart(2, "0")).join("")}`;
      };
      const result = { accent: hexOf(getComputedStyle(inner).color), page: hexOf(getComputedStyle(document.body).backgroundColor), attribute: document.documentElement.getAttribute("data-accent") };
      probe.remove();
      return result;
    };
    await page.request.patch(`${origin}/api/preferences`, { data: { theme: "dark" } });
    for (const [legacy, mapped] of Object.entries(LEGACY)) {
      seed(legacy);
      const head = await rawHead(page.request, chatUrl);
      const attribute = /\sdata-accent="([^"]*)"/.exec(head.tag)?.[1];
      const theme = /\sdata-theme="([^"]*)"/.exec(head.tag)?.[1];
      const off = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1440, height: 900 }, storageState: await page.context().storageState() });
      const still = await off.newPage();
      await still.goto(chatUrl);
      const first = await still.evaluate(accentPaint);
      await off.close();
      await page.goto(chatUrl);
      await eventually(() => composer.isEnabled(), Boolean, { timeoutMs: 15_000, what: "the chat to hydrate" });
      const hydrated = await page.evaluate(accentPaint);
      const answer = await (await page.request.get(`${origin}/api/preferences`)).json();
      step(
        `a stored ${legacy} accent paints as ${mapped}: server HTML, first paint with JavaScript off, hydrated page and GET agree`,
        attribute === mapped && theme === "dark" && first.accent === DARK_ACCENT[mapped] && first.page === DARK_PAGE && JSON.stringify(hydrated) === JSON.stringify({ ...first, attribute: mapped }) && answer.accent === mapped,
        `raw data-accent ${attribute} data-theme ${theme}; no-JS ${JSON.stringify(first)}; hydrated ${JSON.stringify(hydrated)}; GET ${answer.accent}`,
      );
    }
    // A tab loaded before the deploy still sends a legacy name: the save lands in the new form.
    const stale = await page.request.patch(`${origin}/api/preferences`, { data: { accent: "sky" } });
    step("a PATCH with a legacy accent from an old tab answers 200 and stores the new name", stale.status() === 200 && (await stale.json()).accent === "cobalt" && storedAccent() === "cobalt", `status ${stale.status()}, stored ${storedAccent()}`);
    // Saving another choice from the section sends only that choice, and the save rewrites a legacy stored accent.
    if (hasSection) {
      seed("sand");
      await page.goto(settingsUrl);
      await section(page).waitFor({ timeout: 10_000 });
      const sent = [];
      const record = (request) => {
        if (request.url().endsWith("/api/preferences") && request.method() === "PATCH") sent.push(request.postData());
      };
      page.on("request", record);
      const themeStatus = await pick("Light");
      page.off("request", record);
      const rawAccent = storedAccent();
      const inkChecked = await radio(page, "Ink").getAttribute("aria-checked");
      step(
        "choosing Light with sand stored sends only the theme and the row ends as ink",
        themeStatus === 200 && sent.length === 1 && sent[0] === JSON.stringify({ theme: "light" }) && rawAccent === "ink" && inkChecked === "true",
        `PATCH ${themeStatus}, bodies ${JSON.stringify(sent)}, stored accent ${rawAccent}, Ink aria-checked ${inkChecked}`,
      );
    }

    // 9. Fields on a touch screen are at least 16px at every text size, so iOS Safari does not zoom on focus; with a
    // mouse the composer is the prototype's 15.5px; at Extra large nothing scrolls sideways on a 375px phone.
    const touch = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, storageState: await page.context().storageState() });
    const phonePage = await touch.newPage();
    const signedOut = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
    const loginPage = await signedOut.newPage();
    const fieldSizes = (selector) => [...document.querySelectorAll(selector)].filter((el) => el.getClientRects().length > 0 && !el.closest('[aria-hidden="true"]')).map((el) => ({ name: el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.name || el.tagName.toLowerCase(), size: parseFloat(getComputedStyle(el).fontSize) }));
    for (const [size, textSize] of [["Small", "sm"], ["Medium", "md"], ["Large", "lg"], ["Extra large", "xl"]]) {
      await page.request.patch(`${origin}/api/preferences`, { data: { textSize } });
      const small = [];
      let checked = 0;
      const read = async (target, where) => {
        const sizes = await target.evaluate(fieldSizes, FIELDS);
        checked += sizes.length;
        for (const field of sizes) if (field.size < 16) small.push(`${where} ${field.name} ${field.size}px`);
      };
      for (const path of FIELD_PAGES) {
        await phonePage.goto(`${origin}${path}`);
        await phonePage.waitForLoadState("networkidle").catch(() => {});
        await read(phonePage, path);
      }
      await phonePage.goto(chatUrl);
      await phonePage.getByPlaceholder("Ask anything").waitFor({ timeout: 15_000 });
      await read(phonePage, "composer");
      await phonePage.getByRole("button", { name: "Share", exact: true }).first().tap();
      await phonePage.getByRole("dialog").waitFor({ timeout: 10_000 });
      await read(phonePage, "Share dialog");
      await phonePage.keyboard.press("Escape");
      await phonePage.getByRole("dialog").waitFor({ state: "hidden", timeout: 10_000 });
      await phonePage.getByPlaceholder("Ask anything").focus();
      await phonePage.keyboard.press("Control+K");
      await phonePage.getByRole("dialog", { name: "Command palette" }).waitFor({ timeout: 10_000 });
      await read(phonePage, "palette");
      await phonePage.keyboard.press("Escape");
      await loginPage.goto(`${origin}/login`);
      await read(loginPage, "/login");
      step(`touch at ${size}: every field on the pages, the composer, the palette and the Share dialog is at least 16px`, small.length === 0 && checked >= 8, `${checked} fields; under 16px: ${small.join(", ") || "none"}`);
      if (textSize === "xl") {
        const wide = [];
        for (const path of [...FIELD_PAGES, "/new"]) {
          await phonePage.goto(`${origin}${path}`);
          await phonePage.waitForLoadState("networkidle").catch(() => {});
          const box = await phonePage.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: innerWidth }));
          if (box.scroll > box.width) wide.push(`${path} ${box.scroll}px`);
        }
        await phonePage.goto(chatUrl);
        await phonePage.getByPlaceholder("Ask anything").waitFor({ timeout: 15_000 });
        const out = await phonePage.evaluate(() => [...document.querySelectorAll("header button, form button, [data-composer] button")].filter((el) => el.getClientRects().length > 0 && el.getBoundingClientRect().right > innerWidth + 0.5).map((el) => `${el.getAttribute("aria-label") || el.textContent.trim()} right ${Math.round(el.getBoundingClientRect().right)}`));
        step("Extra large at 375: no page scrolls sideways and no header or composer button passes the right edge", wide.length === 0 && out.length === 0, `wide: ${wide.join(", ") || "none"}; past the edge: ${out.join(", ") || "none"}`);
      }
    }
    await touch.close();
    await signedOut.close();
    await page.request.patch(`${origin}/api/preferences`, { data: { textSize: "md" } });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(chatUrl);
    const composerSize = await page.getByPlaceholder("Ask anything").evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    step("with a mouse at Medium the composer text is 15.5px", composerSize === 15.5, `${composerSize}px`);

    const stranger = await browser.newContext();
    const anonymousPatch = await stranger.request.patch(`${origin}/api/preferences`, { data: { theme: "light" } });
    step("PATCH with no session answers 401", anonymousPatch.status() === 401, `status ${anonymousPatch.status()}`);
    const anonymousGet = await stranger.request.get(`${origin}/api/preferences`);
    step("GET with no session answers 401", anonymousGet.status() === 401, `status ${anonymousGet.status()}`);
    await stranger.close();

    // 8. Signed out pages stay dark, and signing in brings the saved theme back.
    await page.request.patch(`${origin}/api/preferences`, { data: { ...DEFAULTS, theme: "light" } });
    await page.goto(chatUrl);
    await eventually(() => composer.isEnabled(), Boolean, { timeoutMs: 15_000, what: "the chat to hydrate" });
    await page.locator("aside").getByRole("button", { name: "Sign out" }).click();
    await page.getByRole("dialog", { name: "Sign out?" }).getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL(/\/login$/, { timeout: 10_000 });
    const login = await paint();
    step("after Sign out /login is dark", isDark(login) && (login.theme === null || login.theme === "dark"), `background ${login.background}, data-theme ${login.theme}`);
    await page.getByLabel("Email").fill("verify@orbit.local");
    await page.getByLabel("Password").fill("orbit-verify-pass");
    // better-auth allows 3 sign-ins per 10 seconds; press Sign in again until one is not rate limited.
    await eventually(
      async () => {
        const answer = page.waitForResponse((response) => response.url().endsWith("/api/auth/sign-in/email"), { timeout: 10_000 });
        await page.getByRole("button", { name: "Sign in" }).click();
        return (await answer).status();
      },
      (status) => status !== 429,
      { timeoutMs: 30_000, what: "a sign-in that is not rate limited", intervalMs: 1_000 },
    );
    await page.waitForURL((url) => url.pathname.startsWith("/c/"), { timeout: 15_000 });
    const back = await eventually(paint, (value) => value.theme === "light" && isLight(value), { timeoutMs: 10_000, what: "the light theme after sign-in" }).catch(() => paint());
    step("signing back in brings Light back without a reload", back.theme === "light" && isLight(back), `background ${back.background}, data-theme ${back.theme}`);
  } finally {
    const reset = await page.request.patch(`${origin}/api/preferences`, { data: DEFAULTS });
    step("preferences return to the defaults", reset.status() === 200, `status ${reset.status()}`);
  }
}
