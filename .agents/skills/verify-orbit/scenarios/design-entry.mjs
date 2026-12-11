import { readFileSync } from "node:fs";
import { eventually } from "../../../../src/lib/eventually.mjs";
import { parseColor } from "../../../../scripts/parity/color.mjs";
import { addFormShown, clickUntil, entryScreens, kindRowsSettled, openScreen, seedEntry, settled } from "../entry-kit.mjs";

// Slice 32: the entry pages (sign in, sign up, invite, first run, the public share page, the not-found pages and the
// Share dialog's panel) against the parts docs/slices/32.md names, as scripts/parity/extract-prototype.mjs read them
// into data/prototype-core.json (`entry`, `pages`, `controls`). Lengths within 0.5px, colors within 1 of 255,
// durations within 5ms. Then what the plan asks by looking: one column and no drawing, an ink submit with no accent,
// one loop while pending, no request to another origin, at most two first-run fields before "Add a name", and no
// numeral on the not-found pages.

const FIXTURE = JSON.parse(readFileSync(new URL("../data/prototype-core.json", import.meta.url), "utf8"));
const round = (value) => Math.round(value * 100) / 100;
const closeColor = (a, b) => Boolean(a && b) && a.slice(0, 3).every((channel, i) => Math.abs(channel - b[i]) <= 1) && Math.abs(a[3] - b[3]) <= 0.005;
const mix = (a, b, share) => [...a.slice(0, 3).map((channel, i) => channel * share + b[i] * (1 - share)), 1];

function checker() {
  const problems = [];
  const self = {
    problems,
    len(what, got, want, tolerance = 0.5) {
      if (!(Math.abs(got - want) <= tolerance)) problems.push(`${what} ${round(got)}, want ${round(want)}`);
      return self;
    },
    color(what, got, want) {
      if (!closeColor(got, want)) problems.push(`${what} ${got?.join(",")}, want ${want?.join(",")}`);
      return self;
    },
    equal(what, got, want) {
      if (got !== want) problems.push(`${what} ${got}, want ${want}`);
      return self;
    },
    ok(what, condition) {
      if (!condition) problems.push(what);
      return self;
    },
    type(what, got, want) {
      if (!got) return self.ok(`no ${what}`, false);
      self.len(`${what} size`, got.fontSize, want.fontSize).len(`${what} line`, got.lineHeight, want.lineHeight).len(`${what} weight`, got.fontWeight, want.fontWeight, 0);
      if (want.letterSpacing !== undefined) self.len(`${what} tracking`, parseFloat(got.letterSpacing) || 0, parseFloat(want.letterSpacing) || 0, 0.05);
      return want.color ? self.color(`${what} color`, got.color, want.color) : self;
    },
    text: () => problems.join("; "),
  };
  return self;
}

// Runs in the page: the box, type and paint of one element, as numbers.
function readBox(el, pseudo) {
  const style = getComputedStyle(el, pseudo);
  const rect = el.getBoundingClientRect();
  const px = (value) => parseFloat(value) || 0;
  return {
    left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height,
    minHeight: px(style.minHeight), maxWidth: style.maxWidth,
    padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(px),
    radius: px(style.borderTopLeftRadius), radiusBottomRight: px(style.borderBottomRightRadius),
    fontSize: px(style.fontSize), lineHeight: px(style.lineHeight), fontWeight: Number(style.fontWeight), letterSpacing: style.letterSpacing, fontFamily: style.fontFamily,
    color: style.color, background: style.backgroundColor, boxShadow: style.boxShadow, borderWidth: px(style.borderTopWidth),
    decoration: style.textDecorationLine, opacity: Number(style.opacity), tag: el.tagName.toLowerCase(),
  };
}

/** The nth match of a selector or locator, or null at once when there is none. */
async function box(target, selector, { nth = 0, pseudo = null } = {}) {
  const locator = typeof selector === "string" ? target.locator(selector) : selector;
  if ((await locator.count()) <= nth) return null;
  const raw = await locator.nth(nth).evaluate(readBox, pseudo);
  return { ...raw, color: parseColor(raw.color), background: parseColor(raw.background) };
}

/** The text of the form's status region, or null when the page has none. */
const statusText = (target) => target.evaluate(() => document.querySelector("main form [role='status']")?.textContent?.trim() ?? null);

// Runs in the page: drawings (an svg that is not a 256-unit Phosphor icon) and images inside a root.
function drawings(rootSelector) {
  const root = document.querySelector(rootSelector) ?? document.body;
  return [...root.querySelectorAll("svg, img")].filter((el) => el.tagName.toLowerCase() === "img" || el.getAttribute("viewBox") !== "0 0 256 256").map((el) => `${el.tagName.toLowerCase()}${el.getAttribute("viewBox") ? ` ${el.getAttribute("viewBox")}` : ""} ${Math.round(el.getBoundingClientRect().width)}px`);
}

// Runs in the page: looping animations, by where they run.
function loops() {
  return document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().iterations === Infinity && animation.playState === "running").map((animation) => {
    const target = animation.effect.target;
    return `${animation.animationName ?? "animation"} on ${target?.tagName?.toLowerCase()}${animation.effect.pseudoElement ?? ""}${target?.closest?.("[data-ink]") ? " (submit)" : ""}`;
  });
}

// Runs in the page: elements wider than the column that do not hold it (a second pane, a drawing), in <main>.
function widerThanColumn() {
  const column = document.querySelector("[data-entry-column]");
  if (!column) return ["no [data-entry-column]"];
  const width = column.getBoundingClientRect().width;
  // The wordmark's row spans the page above the column; anything else that wide is a pane or a drawing.
  return [...document.querySelectorAll("main *")].filter((el) => !el.contains(column) && !el.matches("[data-entry-wordmark]") && !el.querySelector("[data-entry-wordmark]") && el.getBoundingClientRect().width > width + 1).map((el) => `${el.tagName.toLowerCase()} ${Math.round(el.getBoundingClientRect().width)}px`);
}

export default async function designEntry({ page, origin, useProvider, signInMember, step, shot }) {
  const browser = page.context().browser();
  const contexts = [];
  let seed = null;
  const part = async (name, run) => {
    try {
      await run();
    } catch (error) {
      step(`${name}: the check could not finish`, false, String(error.message).split("\n")[0]);
    }
  };
  const tokens = (theme) => FIXTURE.tokens[theme].pear;
  const entry = (theme) => FIXTURE.entry[theme];

  try {
    seed = await seedEntry({ page, origin, useProvider });
    const screens = Object.fromEntries(entryScreens(seed.token).map((screen) => [screen.name, screen]));
    const member = await signInMember();
    contexts.push(member);
    const sessions = { out: () => browser.newContext({ viewport: { width: 1440, height: 900 } }), member: async () => member, admin: async () => page.context() };
    const open = async (name, { viewport = { width: 1440, height: 900 }, theme = "dark", reducedMotion } = {}) => {
      const screen = screens[name];
      await seed.enter(screen.mode);
      const context = screen.who === "out" ? await browser.newContext({ viewport, reducedMotion }) : await sessions[screen.who]();
      if (screen.who === "out") contexts.push(context);
      const target = await context.newPage();
      await target.setViewportSize(viewport);
      const foreign = [];
      target.on("request", (request) => { if (new URL(request.url()).origin !== origin && !request.url().startsWith("data:")) foreign.push(request.url()); });
      await openScreen(target, origin, screen);
      if (theme !== "dark") {
        await target.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
        // The page's colors follow color-scheme, which a slow CPU applies a few frames later. The screen is hydrated by
        // now (its ready step waits for that), so nothing puts the attribute back.
        const want = `rgb(${FIXTURE.tokens[theme].pear["--ink"].slice(0, 3).map(Math.round).join(", ")})`;
        await eventually(() => target.evaluate(() => getComputedStyle(document.querySelector("h1") ?? document.body).color), (color) => color === want, { timeoutMs: 10_000, what: `the ${theme} theme to apply` });
        await settled(target);
      }
      return { target, foreign };
    };

    // 1. Sign in: the wordmark, the title, the fields, the ink submit and the quiet link, in Dark and Light.
    for (const theme of ["dark", "light"]) {
      await part(`sign in ${theme}`, async () => {
        const { target, foreign } = await open("sign-in", { theme });
        const want = entry(theme);
        const t = tokens(theme);
        const c = checker();
        c.type("wordmark", await box(target, "[data-entry-wordmark]"), want.wordmark);
        const title = await box(target, "main h1");
        c.type("title", title, want.pageTitle);
        const column = await box(target, "[data-entry-column]");
        c.ok("no [data-entry-column]", column !== null);
        if (column) c.len("column width", column.width, 360).len("column centered", column.left, 1440 - column.right);
        const wide = await target.evaluate(widerThanColumn);
        c.ok(`a second pane or a drawing: ${wide.slice(0, 3).join(", ")}`, wide.length === 0);
        const drawn = await target.evaluate(drawings, "body");
        c.ok(`drawings on the page: ${drawn.join(", ")}`, drawn.length === 0);
        const label = await box(target, "main form label");
        c.type("label", label, { ...FIXTURE.parts.label, color: t["--ink"] });
        const input = await box(target, "main form input");
        if (input) {
          c.len("field height", input.height, 40).len("field radius", input.radius, FIXTURE.controls.select.radius).len("field text", input.fontSize, 15.5);
          c.color("field fill", input.background, t["--fill-hover"]);
          if (label) c.len("label to field", input.top - label.bottom, 6);
        } else c.ok("no field", false);
        const second = await box(target, "main form input", { nth: 1 });
        const submit = await box(target, "[data-ink]");
        c.ok("no ink submit ([data-ink])", submit !== null);
        if (submit) {
          c.len("submit height", submit.height, 40).len("submit radius", submit.radius, FIXTURE.controls.button.radius);
          if (column) c.len("submit width", submit.width, column.width);
          c.color("submit fill", submit.background, t["--ink"]).color("submit text", submit.color, t["--ink-on-ink"]);
          c.ok("the submit is accent at rest", !closeColor(submit.background, t["--accent"]) && !closeColor(submit.color, t["--accent"]));
          if (second) c.len("last field to submit", submit.top - second.bottom, 24);
        }
        if (input && second) c.len("field to field", second.top - input.bottom - (label?.height ?? 20) - 6, 16);
        const link = await box(target, "main form a");
        if (link && submit && column) {
          c.type("secondary link", link, { fontSize: 14, lineHeight: 20, fontWeight: 450, color: t["--ink-2"] });
          c.len("link under the button", link.top - submit.bottom, 16).len("link centered", (link.left + link.right) / 2, (column.left + column.right) / 2, 1).equal("link underline at rest", link.decoration, "none");
        } else c.ok("no secondary link", false);
        if (submit) {
          await target.locator("[data-ink]").hover();
          await settled(target);
          c.color("submit hover fill", (await box(target, "[data-ink]"))?.background, mix(t["--ink"], t["--bg-page"], 0.86));
        }
        c.ok(`requests to another origin: ${foreign.slice(0, 2).join(", ")}`, foreign.length === 0);
        step(`sign in ${theme}: wordmark, title, 40px fields, an ink submit with no accent, the quiet link, one 360px column, no drawing and no request elsewhere`, c.problems.length === 0, c.text());
        await shot(`sign-in-1440-${theme}`, target);
        await target.close();
      });
    }

    // 2. Pending: the label shimmers and it is the one loop; the button keeps its name and is aria-disabled. Then the
    // failure line, and under reduced motion no loop and no transparent text.
    for (const reducedMotion of ["no-preference", "reduce"]) {
      await part(`pending sign in, motion ${reducedMotion}`, async () => {
        const { target } = await open("sign-in", { reducedMotion });
        let release = () => {};
        const held = new Promise((resolve) => { release = resolve; });
        await target.route("**/api/auth/sign-in/email", async (route) => {
          await held;
          await route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" }) });
        });
        await target.getByLabel("Email", { exact: true }).fill("someone@orbit.local");
        await target.getByLabel("Password", { exact: true }).fill("not-the-password");
        const button = target.getByRole("button", { name: "Sign in", exact: true });
        await button.and(target.locator(":not([disabled])")).waitFor({ timeout: 15_000 });
        await button.click();
        await eventually(() => button.getAttribute("aria-busy"), (value) => value === "true", { timeoutMs: 10_000, what: "Sign in to be busy" });
        const c = checker();
        const running = await target.evaluate(loops);
        c.equal("aria-disabled while pending", await button.getAttribute("aria-disabled"), "true");
        // The wait is also said in words: Enter in the password field leaves focus there, where the button's aria-busy is
        // not announced. One live region is in the page before the submit and says the action while it runs.
        c.equal("status regions in the form", await target.locator("main form [role='status']").count(), 1);
        await eventually(() => statusText(target), (text) => text === "Signing in", { timeoutMs: 10_000, what: "the status region to say Signing in" }).catch((error) => c.ok(String(error.message).split("\n")[0], false));
        if (reducedMotion === "reduce") c.ok(`loops under reduced motion: ${running.join(", ")}`, running.length === 0);
        else c.ok(`loops while pending: ${running.join(", ") || "none"}`, running.length === 1 && running[0].includes("(submit)"));
        const ink = await button.evaluate((el) => [el, ...el.querySelectorAll("*")].map((node) => getComputedStyle(node).color));
        c.ok(`the label is transparent text: ${ink.join(" | ")}`, ink.every((color) => parseColor(color)[3] > 0));
        await shot(`sign-in-pending-${reducedMotion}`, target);
        release();
        await target.locator("main [role='alert']").first().waitFor({ timeout: 15_000 });
        c.equal("the status region after the failure", await statusText(target), "");
        if (reducedMotion === "no-preference") {
          const t = tokens("dark");
          const line = await box(target, "main [role='alert']");
          const submit = await box(target, button);
          const icon = await box(target, "main [role='alert'] svg");
          c.type("failure line", line, { fontSize: 14, lineHeight: 20, fontWeight: 450, color: t["--status-error"] });
          c.equal("failure fill", line?.background.join(","), "0,0,0,0").equal("failure border", line?.borderWidth, 0);
          c.len("failure icon", icon?.width ?? 0, 14).len("failure to submit", (submit?.top ?? 0) - (line?.bottom ?? 0), 12);
          await shot("sign-in-failed", target);
        }
        step(`pending sign in (${reducedMotion}): aria-disabled with its name, ${reducedMotion === "reduce" ? "no loop" : "the label's shimmer the one loop"}, no transparent text${reducedMotion === "reduce" ? "" : ", then a 14/20 failure line with no box 12 above the submit"}`, c.problems.length === 0, c.text());
        await target.close();
      });
    }

    // 3. Invite not valid with signup open: Sign in in ink, Create account neutral, both full width and 12 apart.
    await part("invite not valid", async () => {
      const { target } = await open("invite-not-valid");
      const t = tokens("dark");
      const c = checker();
      const column = await box(target, "[data-entry-column]");
      const signIn = await box(target, "main a[href='/login']");
      const create = await box(target, "main a[href='/signup']");
      c.ok("no column, Sign in or Create account", Boolean(column && signIn && create));
      if (column && signIn && create) {
        c.len("Sign in width", signIn.width, column.width).len("Create account width", create.width, column.width).len("gap", create.top - signIn.bottom, 12);
        c.len("Sign in height", signIn.height, 40).len("Create account height", create.height, 40);
        c.color("Sign in fill", signIn.background, t["--ink"]).color("Create account fill", create.background, entry("dark").btn.background);
      }
      step("invite not valid: Sign in in ink and Create account neutral, full width, 40 high and 12 apart", c.problems.length === 0, c.text());
      await shot("invite-not-valid-1440-dark", target);
      await target.close();
    });

    // 4. First run: the column, the kind rows, then the fields of each kind with "Add a name" behind a button.
    await part("first run", async () => {
      const { target } = await open("first-run");
      const t = tokens("dark");
      const want = entry("dark");
      const c = checker();
      const column = await box(target, "[data-first-run]");
      c.ok("no [data-first-run] column", column !== null);
      if (column) c.len("column width", column.width, 480).len("padding above", column.padding[0], 28);
      c.ok(`a drawing on the first run: ${(await target.evaluate(drawings, "main")).join(", ")}`, (await target.evaluate(drawings, "main")).length === 0);
      c.type("title", await box(target, "main h1"), want.pageTitle);
      const rows = await target.locator("[data-connection-kind]").count();
      c.equal("kind rows", rows, 2);
      const row = await box(target, "[data-connection-kind]");
      if (row) {
        c.ok(`kind row height ${row.height}`, row.height >= want.setRowMin[1440] - 0.5).type("kind name", row, { fontSize: 14, lineHeight: 20, fontWeight: 450, color: t["--ink"] });
        c.ok(`no hairline above the kind row: ${row.boxShadow}`, /inset/.test(row.boxShadow));
        c.ok("a kind row is a boxed button", row.borderWidth === 0 && closeColor(row.background, [0, 0, 0, 0]));
        // The rows can render again as the lazy form takes over, so a read that finds its node gone tries again.
        const caret = await eventually(() => box(target, "[data-connection-kind] svg").catch(() => null), (found) => (found?.width ?? 0) > 0, { timeoutMs: 10_000, what: "the kind row's caret" }).catch(() => null);
        c.len("caret size", caret?.width ?? 0, 12).ok("caret not at the right", caret !== null && row.right - caret.right <= 16);
        await target.locator("[data-connection-kind]").first().hover();
        const hovered = await eventually(async () => (await box(target, "[data-connection-kind]"))?.background, (fill) => closeColor(fill, want.startRow.hoverBackground), { timeoutMs: 5_000, what: "the kind row's hover fill" }).catch(async () => (await box(target, "[data-connection-kind]"))?.background);
        c.color("kind row hover", hovered, want.startRow.hoverBackground);
      }
      c.equal("fields on step one", await target.locator("main input:visible").count(), 0);
      step("first run step one: a 480px column 28 below the header, the title, and two kind rows with a hairline, a caret and the hover fill", c.problems.length === 0, c.text());
      await shot("first-run-1440-dark", target);
      for (const [kind, before] of [["openai-compatible", 2], ["anthropic", 1]]) {
        const k = checker();
        await target.goto(`${origin}/c/${crypto.randomUUID()}?new`);
        await kindRowsSettled(target);
        const form = target.locator(`[data-connection-form="${kind}"]`);
        await clickUntil(target.locator(`[data-connection-kind="${kind}"]`), form);
        k.equal(`${kind} fields before Add a name`, await form.locator("input:visible").count(), before);
        const back = await form.getByRole("button", { name: "Back", exact: true }).boundingBox();
        const first = await form.locator("input:visible").first().boundingBox();
        k.ok("Back is not above the fields", back !== null && first !== null && back.y + back.height <= first.y);
        const add = target.getByRole("button", { name: "Add a name", exact: true });
        k.equal("Add a name buttons", await add.count(), 1);
        if (await add.count()) {
          await add.click();
          const after = await eventually(() => form.locator("input:visible").count(), (count) => count === before + 1, { timeoutMs: 10_000, what: "the name field" }).catch(() => -1);
          k.ok(`${kind} fields after Add a name: not ${before + 1}`, after === before + 1);
        }
        const submit = await form.locator('button[type="submit"]').boundingBox();
        k.ok("Add is not right aligned", submit !== null && column !== null && Math.abs(submit.x + submit.width - column.right + column.padding[1]) <= 1);
        step(`first run step two, ${kind}: Back above ${before} field${before > 1 ? "s" : ""}, one more after Add a name, Add at the right`, k.problems.length === 0, k.text());
        await shot(`first-run-${kind}-1440-dark`, target);
      }
      await target.close();
    });

    // 5. The public share page: the bar, the title and meta, the thread's parts as in the chat, and its hairline.
    await part("share page", async () => {
      const { target, foreign } = await open("share");
      const t = tokens("dark");
      const want = entry("dark");
      const c = checker();
      const bar = await box(target, "[data-share-bar]");
      c.ok("no [data-share-bar]", bar !== null);
      if (bar) c.len("bar height", bar.height, 48).len("bar padding left", bar.padding[3], 16);
      c.type("wordmark", await box(target, "[data-share-bar] [data-entry-wordmark]"), want.wordmark);
      c.equal("Shared chat in the bar", await target.getByText("Shared chat", { exact: true }).count(), 0);
      c.ok(`a drawing in the bar or header: ${(await target.evaluate(drawings, "[data-share-bar]")).join(", ")}`, (await target.evaluate(drawings, "[data-share-bar]")).length === 0);
      const hairline = async () => (await box(target, "[data-share-bar]", { pseudo: "::after" }))?.opacity;
      c.equal("hairline at the top", await hairline(), 0);
      await target.mouse.wheel(0, 40);
      await eventually(hairline, (value) => value === 1, { timeoutMs: 5_000, what: "the bar's hairline after a scroll" }).catch(() => c.ok("the hairline does not show after a scroll", false));
      await target.evaluate(() => window.scrollTo(0, 0));
      const article = await box(target, "article");
      c.len("column width", article?.width ?? 0, want.colW);
      const title = await box(target, "article h1");
      c.type("title", title, want.pageTitle);
      const meta = await box(target, "[data-share-meta]");
      c.type("meta", meta, { fontSize: 12.5, lineHeight: 16, fontWeight: 450, color: t["--ink-3"] });
      const firstTurn = await box(target, "[data-message-role]");
      const secondTurn = await box(target, "[data-message-role]", { nth: 1 });
      if (meta && firstTurn) c.len("meta to thread", firstTurn.top - meta.bottom, 28);
      if (firstTurn && secondTurn) c.len("turn gap", secondTurn.top - firstTurn.bottom, 40);
      const bubble = await box(target, "[data-message-role='user'] .bubble");
      c.ok("no person bubble (.bubble)", bubble !== null);
      if (bubble) {
        c.color("bubble fill", bubble.background, t["--fill-selected"]).len("bubble radius", bubble.radius, 16).len("bubble tail", bubble.radiusBottomRight, 6).len("bubble padding", bubble.padding[0], 10).len("bubble side", bubble.padding[3], 14).equal("bubble border", bubble.borderWidth, 0);
        c.len("bubble text", bubble.fontSize, 15.5);
      }
      const line = await box(target, "[data-shared-line]");
      c.type("file line", line, { fontSize: 14, lineHeight: 22, fontWeight: 450, color: t["--ink-3"] });
      c.ok("the file line is a pill", line !== null && line.borderWidth === 0 && closeColor(line.background, [0, 0, 0, 0]));
      c.len("file line icon", (await box(target, "[data-shared-line] svg"))?.width ?? 0, 14);
      const head = await box(target, ".code-head");
      const lang = await box(target, ".code-head > span");
      c.len("code head height", head?.height ?? 0, 40).len("language size", lang?.fontSize ?? 0, 12.5).color("language color", lang?.color, t["--ink-3"]).ok("the language is mono", lang !== null && !/mono/i.test(lang.fontFamily));
      const lastTurn = await target.evaluate(() => {
        const turns = [...document.querySelectorAll("[data-message-role]")];
        return document.documentElement.scrollHeight - (turns.at(-1).getBoundingClientRect().bottom + scrollY);
      });
      c.len("space under the last turn", lastTurn, 96, 1);
      c.ok(`requests to another origin: ${foreign.slice(0, 2).join(", ")}`, foreign.length === 0);
      step("share page: a 48px bar with the wordmark and a hairline that shows on scroll, a 736px column, the title and meta, the thread's bubble, lines and code head, 96 under the last turn", c.problems.length === 0, c.text());
      await shot("share-1440-dark", target);
      await target.close();
    });

    // 6. The not-found pages: the entry column, the title, no numeral and nothing over 28px.
    for (const [name, title] of [["not-found", "Not found"], ["link-not-available", "Link not available"]]) {
      await part(name, async () => {
        const { target } = await open(name);
        const t = tokens("dark");
        const c = checker();
        const big = await target.evaluate(() => [...document.querySelectorAll("main *")].filter((el) => parseFloat(getComputedStyle(el).fontSize) > 28 || /^\d{3}$/.test(el.textContent.trim())).map((el) => `${el.tagName.toLowerCase()} "${el.textContent.trim().slice(0, 12)}" ${getComputedStyle(el).fontSize}`));
        c.ok(`a numeral or text over 28px: ${big.join(", ")}`, big.length === 0);
        const h1 = await box(target, "main h1");
        c.type("title", h1, entry("dark").pageTitle);
        const column = await box(target, "[data-entry-column]");
        c.ok("no [data-entry-column]", column !== null);
        if (name === "not-found") {
          const back = await box(target, "main a[href='/']");
          c.ok("no Back to chats link", back !== null);
          if (back && h1) c.len("title to Back to chats", back.top - h1.bottom, 24).color("Back to chats fill", back.background, entry("dark").btn.background);
        } else {
          const sentence = await box(target, "[data-entry-column] p");
          c.type("sentence", sentence, { fontSize: 14, lineHeight: 20, fontWeight: 450, color: t["--ink-2"] });
          if (sentence && h1) c.len("title to sentence", sentence.top - h1.bottom, 8).ok(`the sentence has no width limit (max-width ${sentence.maxWidth})`, sentence.maxWidth !== "none" && sentence.width <= parseFloat(sentence.maxWidth) + 0.5);
          c.equal("links or buttons", await target.locator("main a, main button").count(), 0);
        }
        step(`${title}: the entry column, a 22/28 title, no numeral and nothing over 28px`, c.problems.length === 0, c.text());
        await shot(`${name}-1440-dark`, target);
        await target.close();
      });
    }

    // 6b. A link that is not available looks the same for every reason: 404 and the one generic page for a made-up token,
    // a link its owner stopped sharing and a link that ran out, and the page never says which or names the chat.
    await part("links that are not available", async () => {
      const links = await seed.unavailable();
      const reader = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      contexts.push(reader);
      const seen = {};
      for (const [reason, token] of Object.entries(links)) {
        const target = await reader.newPage();
        const response = await target.goto(`${origin}/s/${token}`);
        await target.getByRole("heading", { name: "Link not available", exact: true }).waitFor({ timeout: 15_000 });
        seen[reason] = { status: response?.status(), text: await target.locator("main").innerText(), title: await target.title() };
        await target.close();
      }
      const c = checker();
      for (const [reason, got] of Object.entries(seen)) {
        c.equal(`${reason} link status`, got.status, 404);
        c.ok(`the ${reason} page names the chat: ${got.text}`, !/Revoked link|Expired link|Trip planning/.test(got.text));
        c.equal(`${reason} page text`, got.text, seen.missing.text).equal(`${reason} page title`, got.title, seen.missing.title);
      }
      step("a made-up, a revoked and an expired link each answer 404 with the same Link not available page and never name the chat", c.problems.length === 0, c.text());
    });

    // 6c. The share page's keyboard: the bar is sticky, so a control that scrolls into view from above must stop below it.
    // Shift+Tab from the top walks the page's controls from the last to the first at 375 high.
    await part("share page keyboard", async () => {
      const { target } = await open("share", { viewport: { width: 1440, height: 375 } });
      const c = checker();
      const count = await target.evaluate(() => document.querySelectorAll("article a[href], article button, article [tabindex='0'], article summary").length);
      c.ok("nothing in the thread takes focus, so there is nothing to walk", count > 0);
      const behind = [];
      for (let press = 0; press < count + 1; press += 1) {
        await target.keyboard.press("Shift+Tab");
        // The browser scrolls the control into view as part of the key press; two frames let the scroll land.
        await target.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const read = await target.evaluate(() => {
          const el = document.activeElement;
          if (!el || !el.closest("article")) return null;
          const box = el.getBoundingClientRect();
          const bar = document.querySelector("[data-share-bar]").getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, Math.min(Math.max(box.top + box.height / 2, 0), innerHeight - 1));
          return { name: `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 20)}"`, top: box.top, bar: bar.bottom, covered: !(hit === el || el.contains(hit)) };
        });
        if (read && (read.covered || read.top < read.bar - 0.5)) behind.push(`${read.name} at ${Math.round(read.top)} under the bar's ${Math.round(read.bar)}`);
      }
      c.ok(`a focused control is behind the bar: ${[...new Set(behind)].slice(0, 3).join("; ")}`, behind.length === 0);
      step("share page at 375 high: walking back with Shift+Tab never leaves a focused control behind the sticky bar", c.problems.length === 0, c.text());
      await target.close();
    });

    // 6d. Settings keeps its Add connection dialog: the two kinds side by side as buttons, the Name field first and Back in
    // the footer. The first run's rows, its Back above the fields and its Add a name are the first run's alone.
    await part("settings add connection", async () => {
      const target = await page.context().newPage();
      await target.setViewportSize({ width: 1440, height: 900 });
      await target.goto(`${origin}/settings`);
      const add = target.locator("#connections").getByRole("button", { name: "Add", exact: true });
      const dialog = target.getByRole("dialog", { name: "Add connection" });
      await clickUntil(add, dialog);
      await dialog.locator("[data-connection-kind]").first().waitFor({ timeout: 15_000 });
      const c = checker();
      const kinds = await Promise.all([0, 1].map((nth) => dialog.locator("[data-connection-kind]").nth(nth).boundingBox()));
      c.equal("kind choices", await dialog.locator("[data-connection-kind]").count(), 2);
      c.ok(`the kinds are side by side: ${kinds.map((k) => k && Math.round(k.y)).join(", ")}`, kinds[0] !== null && kinds[1] !== null && Math.abs(kinds[0].y - kinds[1].y) < 1);
      c.equal("kind rows with a caret", await dialog.locator("[data-connection-kind][data-set-row]").count(), 0);
      await dialog.locator('[data-connection-kind="openai-compatible"]').click();
      const form = dialog.locator('[data-connection-form="openai-compatible"]');
      await form.waitFor({ timeout: 15_000 });
      c.equal("visible fields", await form.locator("input:visible").count(), 3);
      c.equal("Add a name buttons", await form.getByRole("button", { name: "Add a name", exact: true }).count(), 0);
      const back = await form.getByRole("button", { name: "Back", exact: true }).boundingBox();
      const last = await form.locator("input:visible").last().boundingBox();
      const submit = await form.locator('button[type="submit"]').boundingBox();
      c.ok("Back is below the fields", back !== null && last !== null && back.y > last.y);
      c.ok("Back is not in the footer row with Add", back !== null && submit !== null && Math.abs(back.y + back.height / 2 - (submit.y + submit.height / 2)) < 4);
      step("Settings' Add connection keeps its layout: two kind buttons side by side, all fields, Back in the footer beside Add", c.problems.length === 0, c.text());
      await shot("settings-add-connection-1440-dark", target);
      await target.close();
    });

    // 6e. The first run's name field belongs to the kind that opened it: Add a name, Back, then the other kind starts
    // again without it.
    await part("first run name after switching kind", async () => {
      const { target } = await open("first-run");
      const form = (kind) => target.locator(`[data-connection-form="${kind}"]`);
      await clickUntil(target.locator('[data-connection-kind="openai-compatible"]'), form("openai-compatible"));
      await form("openai-compatible").getByRole("button", { name: "Add a name", exact: true }).click();
      await eventually(() => form("openai-compatible").locator("input:visible").count(), (count) => count === 3, { timeoutMs: 10_000, what: "the name field" });
      await form("openai-compatible").getByRole("button", { name: "Back", exact: true }).click();
      await target.locator('[data-connection-kind="anthropic"]').click();
      await form("anthropic").waitFor({ timeout: 15_000 });
      const c = checker();
      c.equal("fields of the other kind", await form("anthropic").locator("input:visible").count(), 1);
      c.equal("Add a name buttons of the other kind", await form("anthropic").getByRole("button", { name: "Add a name", exact: true }).count(), 1);
      step("first run: Add a name, Back and the other kind opens with its key alone and Add a name again", c.problems.length === 0, c.text());
      await target.close();
    });

    // 6f. A member who cannot add a connection never sees the add form: Choose a model in a Team (the admin's connection
    // is shared) shows the model step only. A Community member adds their own connection, as docs say, so the first run
    // above shows the form to that member.
    await part("a Team member has no add form", async () => {
      const { target } = await open("choose-a-model");
      const shown = await addFormShown(target);
      const c = checker();
      c.ok(`add-form elements for a Team member: ${shown.join(", ")}`, shown.length === 0);
      c.equal("Choose a model headings", await target.getByRole("heading", { name: "Choose a model", exact: true }).count(), 1);
      step("a Team member with no connection of their own sees Choose a model and no add form", c.problems.length === 0, c.text());
      await target.close();
    });

    // 7. The Share dialog's panel: the status word and dot, the rows, the mono link well and one neutral action. The link
    // is in the code token (13.5/21): the plan's 13/20 has no token.
    await part("share dialog", async () => {
      const target = await page.context().newPage();
      await target.setViewportSize({ width: 1440, height: 900 });
      await target.goto(`${origin}/c/${seed.chatId}`);
      await target.getByRole("button", { name: "Share", exact: true }).click();
      const dialog = target.getByRole("dialog", { name: "Share chat" });
      await dialog.locator('[data-link-status="current"]').waitFor({ timeout: 15_000 });
      await settled(target);
      const t = tokens("dark");
      const c = checker();
      const status = await box(target, "[data-link-status]");
      c.type("status word", status, { fontSize: 14, lineHeight: 20, fontWeight: 550, color: t["--ink"] });
      const dot = await box(target, "[data-link-status] [data-status-dot]");
      c.len("dot", dot?.width ?? 0, 6).len("dot gap", (dot && status) ? (await target.locator("[data-link-status]").evaluate((el) => parseFloat(getComputedStyle(el).columnGap))) : 0, 8);
      c.equal("OrbitMark in the panel", await dialog.locator('svg[viewBox="0 0 24 24"]').count(), 0);
      const well = await box(target, "[role='dialog'] [data-evidence-redact]");
      if (well) c.len("link height", well.height, 32).len("link radius", well.radius, 8).color("link fill", well.background, t["--bg-sunken"]).len("link text", well.fontSize, 13.5).len("link line", well.lineHeight, 21).ok("the link is not mono", /mono/i.test(well.fontFamily));
      else c.ok("no link well", false);
      const stop = await box(target, dialog.getByRole("button", { name: "Stop sharing", exact: true }));
      c.color("Stop sharing text", stop?.color, t["--status-error"]).color("Stop sharing fill", stop?.background, entry("dark").btn.background);
      const accented = await dialog.locator("section[aria-label='Link']").evaluate((section, accent) => [...section.querySelectorAll("*")].filter((el) => {
        const style = getComputedStyle(el);
        return [style.color, style.backgroundColor].some((value) => value.replace(/\s/g, "") === `rgb(${accent.slice(0, 3).map(Math.round).join(",")})`);
      }).map((el) => el.tagName.toLowerCase()), t["--accent"]);
      c.ok(`the accent in the panel: ${accented.join(", ")}`, accented.length === 0);
      step("Share dialog panel: a 6px dot and the word in ink at 550, a 32px mono link well, a neutral Stop sharing in error text, no OrbitMark and no accent", c.problems.length === 0, c.text());
      await shot("share-dialog-1440-dark", target);
      await target.close();
    });
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
    if (seed) {
      const left = await seed.cleanup();
      step("cleanup removed the shared chats and restored Personal mode", left.length === 0, left.join("; "));
    }
  }
}
