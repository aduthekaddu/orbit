#!/usr/bin/env node
// Reads the numbers the app must match from the core prototype and writes them, with the SHA-256 of every prototype
// file the browser read, to .agents/skills/verify-orbit/data/prototype-core.json. The design-tokens and
// design-primitives, design-thread, design-composer and design-entry browse scenarios compare the running app with this file.
//
//   node scripts/parity/extract-prototype.mjs /home/ubuntu/orbit-redesign/proto/core
//
// It serves the prototype on a free loopback port and opens chat.html and settings.html in Chromium at 1440 by 900
// with the default root size, and the shell's phone parts at 375 by 812. Every value is normalized: colors to
// [r, g, b, a], lengths to px, durations to ms, easings to numbers. A color probe sits in a container whose color is
// rgb(255 0 255), so a token that does not resolve comes back as that color and stops the run.
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { ms, parseColor, parseEasing, parseShadow, splitTop } from "./color.mjs";
import { sourceFiles } from "./source-files.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = path.join(REPO, ".agents/skills/verify-orbit/data/prototype-core.json");
const THEMES = ["dark", "dim", "light"];
const ACCENTS = ["pear", "cobalt", "ink"];
const VIEWPORT = { width: 1440, height: 900 };
const SENTINEL = [255, 0, 255, 1];
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json" };

const protoDir = process.argv[2];
if (!protoDir) {
  console.error("usage: node scripts/parity/extract-prototype.mjs <prototype-dir>");
  process.exit(2);
}
const root = path.resolve(protoDir);
const read = new Map();

// Token names and kinds, from the first :root block of tokens.css. Fonts are checked as families, not as tokens.
function tokenSpecs() {
  const css = fs.readFileSync(path.join(root, "tokens.css"), "utf8");
  const block = /:root\s*\{([\s\S]*?)\n\}/.exec(css)[1];
  const names = [...new Set([...block.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((match) => match[1]))];
  const kind = (name) => {
    if (/^--font-/.test(name)) return null;
    if (/^--(shadow-|seg-thumb-shadow)/.test(name)) return "shadow";
    if (/^--(bg-|scrim|ink|line|fill-|accent|status-|data-|syn-|switch-|seg-)/.test(name)) return "color";
    if (/^--w-/.test(name)) return "weight";
    if (/^--(ease-|spring-)/.test(name)) return "easing";
    if (/^--(dur-|delay-|warm-|hold-|stagger)/.test(name)) return "time";
    if (name === "--press-scale") return "number";
    if (name === "--track-heading") return "em";
    return "length";
  };
  return names.map((name) => ({ name, kind: kind(name) })).filter((spec) => spec.kind);
}

// Runs in the page: each token through a probe, as the computed text of the property that resolves it.
function probeTokens(specs) {
  const host = document.createElement("div");
  host.style.cssText = "position:absolute;visibility:hidden;color:rgb(255 0 255);font-size:100px";
  document.body.append(host);
  const property = { color: "color", shadow: "box-shadow", weight: "font-weight", easing: "transition-timing-function", time: "transition-duration", number: "scale", em: "letter-spacing", length: "width" };
  const out = {};
  for (const { name, kind } of specs) {
    const probe = document.createElement("div");
    probe.style.setProperty(property[kind], `var(${name})`);
    host.append(probe);
    out[name] = getComputedStyle(probe).getPropertyValue(property[kind]);
  }
  host.remove();
  return out;
}

function normalizeTokens(specs, raw, where) {
  const out = {};
  for (const { name, kind } of specs) {
    const text = raw[name];
    if (kind === "color") {
      const rgba = parseColor(text);
      if (rgba.every((value, i) => value === SENTINEL[i])) throw new Error(`${where}: ${name} did not resolve`);
      out[name] = rgba;
    } else if (kind === "shadow") out[name] = parseShadow(text);
    else if (kind === "time") out[name] = ms(text);
    else if (kind === "easing") out[name] = parseEasing(text);
    else if (kind === "em") out[name] = Math.round((parseFloat(text) / 100) * 10000) / 10000;
    else out[name] = parseFloat(text);
  }
  return out;
}

// Runs in the page: the transitions or animations that started on `selector` since `window.__known` was taken. It keeps
// every one it sees across frames, because an animation that ends before a later effect starts (the panel's before its
// backdrop's) is gone from `document.getAnimations()` by then. It waits until every effect in `pseudos` (null is the
// element itself, "::backdrop" a dialog's scrim) has one, and throws at the deadline if one never came.
async function newMotion([selector, pseudos]) {
  const seen = new Set(window.__known ?? []);
  const found = [];
  const deadline = performance.now() + 2000;
  const describe = (animation) => ({
    property: animation.transitionProperty ?? animation.animationName,
    pseudo: animation.effect.pseudoElement ?? null,
    duration: animation.effect.getTiming().duration,
    easing: animation.effect.getTiming().easing,
  });
  const missing = () => pseudos.filter((pseudo) => !found.some((animation) => (animation.effect.pseudoElement ?? null) === pseudo));
  for (;;) {
    const target = document.querySelector(selector);
    for (const animation of document.getAnimations()) {
      if (!seen.has(animation) && animation.effect?.target === target) {
        seen.add(animation);
        found.push(animation);
      }
    }
    if (found.length > 0 && missing().length === 0) return found.map(describe);
    if (performance.now() > deadline) throw new Error(`no animation on ${selector}${missing().map((pseudo) => pseudo ?? " itself").join(", ")} within 2s`);
    await new Promise(requestAnimationFrame);
  }
}

// Runs in the page: waits for every animation with an end. A loop (a live dot, a shimmer) never finishes.
function settled() {
  const finite = document.getAnimations().filter((animation) => animation.playState === "running" && animation.effect?.getComputedTiming().activeDuration !== Infinity);
  const limit = new Promise((resolve) => setTimeout(resolve, 3000));
  return Promise.race([Promise.all(finite.map((animation) => animation.finished.catch(() => {}))), limit]);
}

const VISUAL = new Set(["opacity", "scale", "transform", "translate"]);
const motionOf = (records, pseudo = null) =>
  Object.fromEntries(
    records
      .filter((record) => VISUAL.has(record.property) && record.pseudo === pseudo)
      .sort((a, b) => a.property.localeCompare(b.property))
      .map((record) => [record.property, { duration: record.duration, easing: parseEasing(record.easing) }]),
  );

// A transition list from computed style, for parts whose motion runs on a state change: property to duration and easing.
function transitionsOf(style) {
  const list = (value) => splitTop(value);
  const properties = list(style.transitionProperty);
  const durations = list(style.transitionDuration);
  const easings = list(style.transitionTimingFunction);
  return Object.fromEntries(properties.map((property, i) => [property, { duration: ms(durations[i % durations.length]), easing: parseEasing(easings[i % easings.length]) }]));
}

async function boxOf(page, selector, pseudo) {
  return page.evaluate(
    ({ selector, pseudo }) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const style = getComputedStyle(el, pseudo ?? null);
      const rect = el.getBoundingClientRect();
      return {
        width: pseudo ? parseFloat(style.width) : rect.width,
        height: pseudo ? parseFloat(style.height) : rect.height,
        radius: parseFloat(style.borderTopLeftRadius),
        padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(parseFloat),
        fontSize: parseFloat(style.fontSize),
        lineHeight: parseFloat(style.lineHeight),
        fontWeight: Number(style.fontWeight),
        minWidth: parseFloat(style.minWidth) || 0,
        boxShadow: style.boxShadow,
        transition: { property: style.transitionProperty, duration: style.transitionDuration, easing: style.transitionTimingFunction },
      };
    },
    { selector, pseudo },
  );
}

function withTransitions(box) {
  const { transition, boxShadow, ...rest } = box;
  return { ...rest, shadow: parseShadow(boxShadow).length > 0, transitions: transitionsOf({ transitionProperty: transition.property, transitionDuration: transition.duration, transitionTimingFunction: transition.easing }) };
}

// Runs in the page: the style a primitive check compares, for the first element that matches.
function styleOf({ selector, pseudo }) {
  const el = document.querySelector(selector);
  if (!el) return null;
  const style = getComputedStyle(el, pseudo ?? null);
  const rect = el.getBoundingClientRect();
  const px = (value) => parseFloat(value) || 0;
  return {
    width: pseudo ? px(style.width) : rect.width,
    height: pseudo ? px(style.height) : rect.height,
    minHeight: px(style.minHeight),
    maxWidth: px(style.maxWidth),
    radius: px(style.borderTopLeftRadius),
    padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(px),
    margin: [style.marginTop, style.marginRight, style.marginBottom, style.marginLeft].map(px),
    gap: px(style.columnGap),
    fontSize: px(style.fontSize),
    lineHeight: px(style.lineHeight),
    fontWeight: Number(style.fontWeight),
    textTransform: style.textTransform,
    letterSpacing: style.letterSpacing,
    justify: style.justifyContent,
    translate: style.translate,
    color: style.color,
    background: style.backgroundColor,
    boxShadow: style.boxShadow,
  };
}

async function partOf(page, selector, pseudo) {
  const part = await page.evaluate(styleOf, { selector, pseudo });
  if (!part) throw new Error(`no ${selector}${pseudo ?? ""} in the prototype`);
  return { ...part, color: parseColor(part.color), background: parseColor(part.background), boxShadow: parseShadow(part.boxShadow) };
}


// Runs in the page: the box and type of one page part (the frame, a section, a row, a status), as numbers.
function pagePart({ selector, pseudo }) {
  const el = typeof selector === "string" ? document.querySelector(selector) : null;
  if (!el) return null;
  const style = getComputedStyle(el, pseudo ?? null);
  const rect = el.getBoundingClientRect();
  const px = (value) => parseFloat(value) || 0;
  return {
    width: pseudo ? px(style.width) : rect.width,
    height: pseudo ? px(style.height) : rect.height,
    minHeight: px(style.minHeight),
    padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(px),
    margin: [style.marginTop, style.marginRight, style.marginBottom, style.marginLeft].map(px),
    columnGap: px(style.columnGap),
    rowGap: px(style.rowGap),
    radius: px(style.borderTopLeftRadius),
    fontSize: px(style.fontSize),
    lineHeight: px(style.lineHeight),
    fontWeight: Number(style.fontWeight),
    letterSpacing: style.letterSpacing,
    display: style.display,
    color: style.color,
    background: style.backgroundColor,
    boxShadow: style.boxShadow,
    textDecorationColor: style.textDecorationColor,
    textDecorationThickness: px(style.textDecorationThickness),
    textUnderlineOffset: px(style.textUnderlineOffset),
    transition: [style.transitionProperty, style.transitionDuration, style.transitionTimingFunction],
    animation: [style.animationName, style.animationDuration, style.animationTimingFunction, style.animationIterationCount, style.animationDirection],
  };
}

async function pageOf(page, selector, pseudo) {
  const raw = await page.evaluate(pagePart, { selector, pseudo });
  if (!raw) throw new Error(`no ${selector}${pseudo ?? ""} in the prototype`);
  const [properties, durations, easings] = raw.transition.map((list) => splitTop(list));
  const transitions = Object.fromEntries(properties.map((property, i) => [property, { duration: ms(durations[i % durations.length]), easing: parseEasing(easings[i % easings.length]) }]));
  const { transition, animation, ...rest } = raw;
  const animated = animation[0] !== "none" ? { name: animation[0], duration: ms(animation[1]), easing: parseEasing(animation[2]), iterations: animation[3], direction: animation[4] } : null;
  return { ...rest, color: parseColor(raw.color), background: parseColor(raw.background), boxShadow: parseShadow(raw.boxShadow), textDecorationColor: parseColor(raw.textDecorationColor), transitions, animation: animated };
}

// The page frame, sections and rows of settings.html at one width and theme: what every page of the app is built from.
async function pageParts(browser, width, theme) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1, reducedMotion: "no-preference" });
  const page = await context.newPage();
  await page.goto(`${origin}/settings.html?${new URLSearchParams({ theme, accent: "pear" })}`);
  await page.evaluate(() => document.fonts.ready);
  // A status in each state and a running test, made from the markup the prototype's script writes.
  await page.evaluate(() => {
    const host = document.createElement("div");
    host.id = "probe";
    host.className = "set-row";
    host.innerHTML = '<span class="status" id="probe-default"><span class="status-word">Not tested</span></span><span class="status" id="probe-working" data-status="working"><span class="status-word">Working</span></span><span class="status" id="probe-unreachable" data-status="unreachable"><span class="status-word">Unreachable</span></span>';
    document.querySelector("#connections").append(host);
    const busy = document.createElement("div");
    busy.className = "set-row";
    busy.id = "probe-busy";
    busy.setAttribute("aria-busy", "true");
    busy.innerHTML = '<span class="status" data-status="working"><span class="status-word">Testing</span></span><button class="btn set-test" type="button"><span class="t-idle">Test</span><span class="t-busy" aria-hidden="true">Testing…</span></button>';
    document.querySelector("#connections").append(busy);
  });
  const sections = await page.evaluate(() => [...document.querySelectorAll(".page-col > .set-section")].map((el) => el.getBoundingClientRect().top));
  const title = await page.evaluate(() => document.querySelector(".page-title").getBoundingClientRect().bottom);
  const firstRow = await page.evaluate(() => document.querySelector("#connections .set-row").getBoundingClientRect().top - document.querySelector("#connections .set-heading").getBoundingClientRect().bottom);
  const link = await pageOf(page, ".set-link");
  await page.locator(".set-link").hover();
  await page.evaluate(settled);
  const hoverColor = parseColor(await page.evaluate(() => getComputedStyle(document.querySelector(".set-link")).textDecorationColor));
  const parts = {
    pageCol: await pageOf(page, ".page-col"),
    pageTitle: await pageOf(page, ".page-title"),
    setSection: await pageOf(page, ".page-col > .set-section + .set-section"),
    firstSection: await pageOf(page, ".page-title + .set-section"),
    setHeading: await pageOf(page, ".set-heading"),
    setRow: await pageOf(page, "#connections .set-row"),
    setNoteRow: await pageOf(page, '.set-row[data-test="ollama"]'),
    setLabel: await pageOf(page, ".set-label"),
    setNote: await pageOf(page, ".set-note"),
    status: await pageOf(page, "#probe-default"),
    statusDot: await pageOf(page, "#probe-default", "::before"),
    statusDotWorking: await pageOf(page, "#probe-working", "::before"),
    statusDotUnreachable: await pageOf(page, "#probe-unreachable", "::before"),
    statusDotBusy: await pageOf(page, "#probe-busy .status", "::before"),
    setTest: await pageOf(page, ".set-test"),
    setCtl: await pageOf(page, ".set-ctl"),
    setLink: { ...link, hoverDecorationColor: hoverColor },
  };
  const layout = {
    sectionPitch: sections.slice(1).map((top, i) => top - sections[i]),
    titleToFirstSection: sections[0] - title,
    headingToFirstRow: firstRow,
  };
  await context.close();
  return { parts, layout };
}

async function open(browser, file, query, options = {}) {
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1, reducedMotion: options.reduced ? "reduce" : "no-preference" });
  const page = await context.newPage();
  await page.goto(`${origin}/${file}?${new URLSearchParams(query)}`);
  await page.evaluate(() => document.fonts.ready);
  return { context, page };
}

// The parts the entry pages (sign in, first run, the share page; slice 32) are built from, in one theme: the wordmark,
// the page title, a settings row's least height on a desktop and a phone, the neutral button at rest and on hover, an
// empty-chat start row at rest and on hover (the first run's kind rows), a sidebar row's hover fill, and --col-w.
async function entryParts(browser, theme) {
  const chat = await open(browser, "chat.html", { theme, accent: "pear" });
  const wordmark = await pageOf(chat.page, ".wordmark");
  await chat.page.locator(".sb-search").hover();
  await chat.page.evaluate(settled);
  const sbRowHover = await partOf(chat.page, ".sb-search", "::before");
  const colW = await chat.page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--col-w")));
  await chat.context.close();
  if (!(colW > 0)) throw new Error("--col-w did not resolve");

  const settings = await open(browser, "settings.html", { theme, accent: "pear" });
  const pageTitle = await pageOf(settings.page, ".page-title");
  const setRowMin = { 1440: (await pageOf(settings.page, "#connections .set-row")).minHeight };
  const btn = await pageOf(settings.page, ".btn.set-test");
  await settings.page.locator(".btn.set-test").first().hover();
  await settings.page.evaluate(settled);
  const btnHover = await pageOf(settings.page, ".btn.set-test");
  await settings.page.setViewportSize({ width: 375, height: 812 });
  await settings.page.evaluate(settled);
  setRowMin[375] = (await pageOf(settings.page, "#connections .set-row")).minHeight;
  await settings.context.close();

  const empty = await open(browser, "empty.html", { theme, accent: "pear" });
  await empty.page.mouse.move(0, 0);
  await empty.page.evaluate(settled);
  const startRow = await pageOf(empty.page, "#recents .start-row");
  await empty.page.locator("#recents .start-row").first().hover();
  await empty.page.evaluate(settled);
  const startRowHover = await pageOf(empty.page, "#recents .start-row");
  await empty.context.close();
  return {
    wordmark,
    pageTitle,
    setRowMin,
    btn: { ...btn, hoverBackground: btnHover.background },
    startRow: { ...startRow, hoverBackground: startRowHover.background },
    sbRowHover: sbRowHover.background,
    colW,
  };
}

// Opens a part, reads its motion in and out, and returns both with the part's box while open.
async function overlayMotion(page, selector, openIt, closeIt, readOpen = async () => null, pseudos = [null]) {
  const known = () => page.evaluate(() => { window.__known = document.getAnimations(); });
  // Where the part starts from and returns to: its closed opacity and scale.
  const restOf = () =>
    page.evaluate((selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const style = getComputedStyle(el);
      return { opacity: Number(style.opacity), scale: Number(style.scale) };
    }, selector);
  let rest = await restOf();
  await known();
  await openIt();
  const enter = await page.evaluate(newMotion, [selector, pseudos]);
  await page.evaluate(settled);
  const box = await boxOf(page, selector);
  const parts = await readOpen();
  await known();
  await closeIt();
  const exit = await page.evaluate(newMotion, [selector, pseudos]);
  await page.evaluate(settled);
  rest ??= await restOf();
  if (!rest) throw new Error(`${selector} has no closed state to read`);
  return { box, parts, rest, enter: motionOf(enter), exit: motionOf(exit), backdrop: { enter: motionOf(enter, "::backdrop"), exit: motionOf(exit, "::backdrop") } };
}

async function overlays(browser, reduced) {
  const { context, page } = await open(browser, "chat.html", { theme: "dark", accent: "pear" }, { reduced });
  const menu = await overlayMotion(
    page,
    "#menu-row",
    () => page.locator(".sb-menu-btn").first().click(),
    () => page.keyboard.press("Escape"),
    async () => ({
      // How far the menu opens from its trigger.
      gap: await page.evaluate(() => document.querySelector("#menu-row").getBoundingClientRect().top - document.querySelector('.sb-menu-btn[aria-expanded="true"]').getBoundingClientRect().bottom),
      surface: await partOf(page, "#menu-row"),
      item: await partOf(page, "#menu-row .menu-item"),
      icon: await partOf(page, "#menu-row .menu-item > .ico"),
      separator: await partOf(page, "#menu-row .menu-sep"),
      danger: await partOf(page, "#menu-row .menu-item.danger"),
    }),
  );
  await page.locator("#model-btn").click();
  await page.waitForSelector("#menu-model:popover-open");
  await page.evaluate(settled);
  const menuLabel = await partOf(page, "#menu-model .menu-label");
  await page.keyboard.press("Escape");
  await page.evaluate(settled);
  await page.locator(".sb-search").click();
  await page.waitForSelector(".palette[open]");
  await page.evaluate(settled);
  const palette = { kbd: await partOf(page, ".pal-input kbd"), field: await partOf(page, ".pal-input input"), placeholder: await partOf(page, ".pal-input input", "::placeholder") };
  await page.keyboard.press("Escape");
  await page.evaluate(settled);
  await page.evaluate(() => import("./js/confirm.js").then((module) => { window.__confirm = module.confirmDialog; }));
  const calm = await overlayMotion(
    page,
    "dialog.dlg-confirm",
    () => page.evaluate(() => { window.__confirm({ title: "Delete chat?", body: "This removes the chat." }); }),
    () => page.evaluate(() => document.querySelector("dialog.dlg-confirm").close()),
    async () => ({
      title: await partOf(page, ".cf-title"),
      body: await partOf(page, ".cf-body"),
      actions: await partOf(page, ".cf-actions"),
      button: await partOf(page, ".cf-actions .btn"),
      danger: await partOf(page, ".cf-actions .btn.danger"),
      firstFocus: await page.evaluate(() => document.activeElement?.textContent?.trim() ?? null),
    }),
    [null, "::backdrop"],
  );
  const large = await overlayMotion(
    page,
    "dialog.dlg:not(.dlg-confirm)",
    () => page.locator('[data-act="expand"]').first().click(),
    () => page.evaluate(() => document.querySelector("dialog.dlg:not(.dlg-confirm)").close()),
    async () => ({ title: await partOf(page, "dialog.dlg:not(.dlg-confirm) .dlg-title") }),
    [null, "::backdrop"],
  );
  await context.close();
  return { menu, menuLabel, palette, calm, large };
}

// The parts the artifact screens follow (slice 30): the header and its two lines, the selected sidebar row, the code
// surface, and the settings page's title and status word.
async function artifactParts(browser) {
  const chat = await open(browser, "chat.html", { theme: "dark", accent: "pear" });
  const parts = {
    header: await partOf(chat.page, ".header"),
    hdTitle: await partOf(chat.page, ".hd-title"),
    hdModel: await partOf(chat.page, ".hd-model"),
    hdIcon: await partOf(chat.page, ".hd-right .icon-btn .ico"),
    sbChatSelected: await partOf(chat.page, '.sb-chat[aria-current="page"]'),
    sbIndicator: await partOf(chat.page, ".sb-indicator"),
    codeSurface: await partOf(chat.page, ".code"),
    codePre: await partOf(chat.page, ".code pre"),
  };
  await chat.context.close();
  const phone = await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 1 });
  const phonePage = await phone.newPage();
  await phonePage.goto(`${origin}/chat.html?${new URLSearchParams({ theme: "dark", accent: "pear" })}`);
  await phonePage.evaluate(() => document.fonts.ready);
  parts.headerPhone = await partOf(phonePage, ".header");
  parts.hdTitlePhone = await partOf(phonePage, ".hd-title");
  parts.hdPhoneButton = await partOf(phonePage, ".hd-phone");
  await phone.close();
  const settings = await open(browser, "settings.html", { theme: "dark", accent: "pear" });
  parts.pageTitle = await partOf(settings.page, ".page-title");
  parts.status = await partOf(settings.page, ".status");
  parts.statusDot = await partOf(settings.page, ".status", "::before");
  await settings.context.close();
  return parts;
}

// Runs in the page: the animation, background and opacity of the label's ::after copy.
function copyOf(selector) {
  const style = getComputedStyle(document.querySelector(selector), "::after");
  return {
    name: style.animationName,
    duration: style.animationDuration,
    easing: style.animationTimingFunction,
    iterations: style.animationIterationCount,
    image: style.backgroundImage,
    size: style.backgroundSize,
    opacity: Number(style.opacity),
    transition: { property: style.transitionProperty, duration: style.transitionDuration, easing: style.transitionTimingFunction },
  };
}

// The activity line and the source list (slice 29), read from chat.html: the second activity (the web search) at rest,
// hovered and opened by a click, and the first one set to running the way the page's
// own script does.
async function activity(browser, theme) {
  const { context, page } = await open(browser, "chat.html", { theme, accent: "pear" });
  const act = (n, rest) => `#reply-1 .activity > .act:nth-of-type(${n})${rest ? ` ${rest}` : ""}`;
  const line = act(2, ".act-line");
  const withMotion = async (selector, pseudo) => withTransitions(await boxOf(page, selector, pseudo));
  const rest = {
    line: { ...(await partOf(page, line)), transitions: (await withMotion(line)).transitions },
    count: await partOf(page, act(2, ".act-count")),
    countMark: await partOf(page, act(2, ".act-count"), "::before"),
    caret: { ...(await partOf(page, act(2, ".act-caret"))), transitions: (await withMotion(act(2, ".act-caret"))).transitions },
    icon: await partOf(page, act(2, ".ico")),
    body: await withMotion(act(2, ".act-body")),
    content: await withMotion(act(2, ".act-content")),
    caretRotate: await page.evaluate((selector) => getComputedStyle(document.querySelector(selector)).rotate, act(2, ".act-caret")),
  };
  await page.locator(line).hover();
  await page.evaluate(settled);
  const hover = { line: await partOf(page, line), count: await partOf(page, act(2, ".act-count")), caret: await partOf(page, act(2, ".act-caret")) };
  await page.locator(line).click();
  await page.waitForSelector(`${act(2, "")}[data-open]`);
  await page.evaluate(settled);
  await page.mouse.move(0, 0);
  await page.evaluate(settled);
  const opened = {
    line: await partOf(page, line),
    count: await partOf(page, act(2, ".act-count")),
    caret: await partOf(page, act(2, ".act-caret")),
    caretRotate: await page.evaluate((selector) => getComputedStyle(document.querySelector(selector)).rotate, act(2, ".act-caret")),
    content: await partOf(page, act(2, ".act-content")),
    contentOpacity: await page.evaluate((selector) => Number(getComputedStyle(document.querySelector(selector)).opacity), act(2, ".act-content")),
    rows: await page.evaluate((selector) => getComputedStyle(document.querySelector(selector)).gridTemplateRows, act(2, ".act-body")),
  };
  const sources = {
    list: await partOf(page, act(2, ".sources")),
    row: await partOf(page, act(2, ".source")),
    title: await partOf(page, act(2, ".src-title")),
    domain: await partOf(page, act(2, ".src-domain")),
    favicon: await partOf(page, act(2, ".source img")),
    motion: await withMotion(act(2, ".source")),
  };
  await page.locator(act(2, ".source")).first().hover();
  await page.evaluate(settled);
  sources.hover = await partOf(page, act(2, ".source"));
  await page.mouse.move(0, 0);
  await page.evaluate((selector) => document.querySelector(selector).setAttribute("data-state", "running"), act(1, ""));
  await page.mouse.move(0, 0);
  await page.waitForFunction((selector) => getComputedStyle(document.querySelector(selector), "::after").opacity === "1", act(1, ".act-label"));
  const running = { line: await partOf(page, act(1, ".act-line")), copy: await page.evaluate(copyOf, act(1, ".act-label")) };
  const code = { head: await partOf(page, ".code-head"), lang: await partOf(page, ".code-lang"), card: await partOf(page, ".code"), pre: await partOf(page, ".code pre") };
  await context.close();
  return { rest, hover, open: opened, sources, running, code };
}

// The settings page's status word and its dot, the pattern the code and MCP cards reuse.
async function statusWord(browser, theme) {
  const { context, page } = await open(browser, "settings.html", { theme, accent: "pear" });
  const word = await partOf(page, '.status[data-status="working"]');
  const dot = await partOf(page, '.status[data-status="working"]', "::before");
  const dotError = await partOf(page, '.status[data-status="unreachable"]', "::before");
  await context.close();
  return { word, dot, dotError };
}

// Runs in the page: the transitions an element runs in its current state, from computed style.
function transitionsIn({ selector, pseudo }) {
  const el = document.querySelector(selector);
  if (!el) return null;
  const style = getComputedStyle(el, pseudo ?? null);
  return { property: style.transitionProperty, duration: style.transitionDuration, easing: style.transitionTimingFunction };
}

async function transitionsAt(page, selector, pseudo) {
  const raw = await page.evaluate(transitionsIn, { selector, pseudo });
  if (!raw) throw new Error(`no ${selector}${pseudo ?? ""} in the prototype`);
  return transitionsOf({ transitionProperty: raw.property, transitionDuration: raw.duration, transitionTimingFunction: raw.easing });
}

// Runs in the page: where a part sits, against the window and against another part.
function rectsOf({ selector, against }) {
  const box = (node) => {
    const rect = node.getBoundingClientRect();
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
  };
  const el = document.querySelector(selector);
  const other = against ? document.querySelector(against) : null;
  if (!el || (against && !other)) return null;
  return { ...box(el), against: other ? box(other) : null, window: { width: innerWidth, height: innerHeight } };
}

async function rectOf(page, selector, against) {
  const rect = await page.evaluate(rectsOf, { selector, against });
  if (!rect) throw new Error(`no ${selector}${against ? ` or ${against}` : ""} in the prototype`);
  return rect;
}

// Stage 26, the app shell: the sidebar, its rail, the header, the phone drawer, the command palette and the toast, read
// from chat.html at 1440 by 900 in Dark, and the phone parts at 375 by 812.
async function shell(browser) {
  const { context, page } = await open(browser, "chat.html", { theme: "dark", accent: "pear" });
  await page.mouse.move(1300, 880);
  await page.evaluate(settled);
  const out = {
    sidebar: await partOf(page, ".sidebar"),
    panel: await partOf(page, ".sb-panel"),
    panelMotion: await transitionsAt(page, ".sb-panel"),
    top: await partOf(page, ".sb-top"),
    wordmark: await partOf(page, ".wordmark"),
    collapse: await partOf(page, ".sb-collapse"),
    row: await partOf(page, ".sb-search"),
    rowIcon: await partOf(page, ".sb-search .ico"),
    rowMotion: await transitionsAt(page, ".sb-search"),
    rowFillMotion: await transitionsAt(page, ".sb-search", "::before"),
    rowFill: await partOf(page, ".sb-search", "::before"),
    hint: { ...(await partOf(page, ".sb-search .hint")), opacity: await page.evaluate(() => Number(getComputedStyle(document.querySelector(".sb-search .hint")).opacity)) },
    hintMotion: await transitionsAt(page, ".sb-search .hint"),
    label: await partOf(page, ".sb-label"),
    chat: await partOf(page, ".sb-chat:not([aria-current])"),
    current: await partOf(page, '.sb-chat[aria-current="page"]'),
    indicator: await partOf(page, ".sb-indicator"),
    indicatorMotion: await transitionsAt(page, ".sb-indicator"),
    list: await partOf(page, ".sb-list"),
    bottom: await partOf(page, ".sb-bottom"),
    destination: await partOf(page, '.sb-bottom .sb-rail-item[href="settings.html"]'),
    account: await partOf(page, ".sb-account"),
    accountLabel: await partOf(page, ".sb-account .label"),
    avatar: await partOf(page, ".avatar"),
    header: await partOf(page, ".header"),
    headerLine: { ...(await partOf(page, ".header", "::after")), opacity: await page.evaluate(() => Number(getComputedStyle(document.querySelector(".header"), "::after").opacity)) },
    title: await partOf(page, ".hd-title"),
    model: await partOf(page, ".hd-model"),
    headerActions: await partOf(page, ".hd-right"),
    headerButton: await partOf(page, ".hd-right .icon-btn"),
    headerIcon: await partOf(page, ".hd-right .icon-btn .ico"),
  };
  // The drawings of the header's chat files button, the sidebar's library row and the composer's attach button.
  out.icons = await page.evaluate(() => Object.fromEntries(["files", "library", "attach"].map((name) => [name, document.querySelector(`symbol#i-${name} path`).getAttribute("d")])));
  // A row's menu button and the live dot, against their row.
  const menuButton = await partOf(page, ".sb-item .sb-menu-btn");
  const menuPlace = await rectOf(page, ".sb-item .sb-menu-btn", ".sb-item");
  out.menuButton = { ...menuButton, right: menuPlace.against.right - menuPlace.right, opacity: await page.evaluate(() => Number(getComputedStyle(document.querySelector(".sb-item .sb-menu-btn")).opacity)) };
  const live = await partOf(page, ".sb-live");
  const livePlace = await rectOf(page, ".sb-live", ".sb-item:has(.sb-live)");
  out.live = { ...live, right: livePlace.against.right - livePlace.right };
  // The hover and press fills, on the Search row.
  await page.locator(".sb-search").hover();
  await page.evaluate(settled);
  out.rowHover = { fill: await partOf(page, ".sb-search", "::before"), row: await partOf(page, ".sb-search"), hintOpacity: await page.evaluate(() => Number(getComputedStyle(document.querySelector(".sb-search .hint")).opacity)) };
  await page.mouse.down();
  await page.evaluate(settled);
  out.rowPress = { fill: await partOf(page, ".sb-search", "::before") };
  await page.mouse.move(1300, 880);
  await page.mouse.up();
  await page.evaluate(settled);
  // The selected fill sits on the open chat's row.
  const indicatorPlace = await rectOf(page, ".sb-indicator", '.sb-chat[aria-current="page"]');
  out.indicatorOverlap = indicatorPlace.top - indicatorPlace.against.top;
  // The collapse: the panel slides, and the pane's parts move by WAAPI transform (sidebar.js movePane).
  const paneMove = await page.evaluate(() => {
    const before = new Set(document.getAnimations());
    document.querySelector(".sb-collapse").click();
    return document
      .getAnimations()
      .filter((animation) => !before.has(animation) && !animation.transitionProperty)
      .map((animation) => {
        const target = animation.effect.target;
        const frames = animation.effect.getKeyframes();
        return { target: target.id || target.className, to: frames.at(-1).transform, duration: animation.effect.getTiming().duration, easing: animation.effect.getTiming().easing };
      });
  });
  out.paneMove = paneMove.map((move) => ({ ...move, easing: parseEasing(move.easing), dx: parseFloat(/translateX\(([-\d.]+)px\)/.exec(move.to)?.[1] ?? "NaN") }));
  await page.evaluate(settled);
  const railPanel = await rectOf(page, ".sb-panel");
  out.rail = {
    width: railPanel.right,
    collapse: await partOf(page, ".sb-collapse"),
    collapsePlace: await rectOf(page, ".sb-collapse"),
    item: await partOf(page, '.sb-bottom .sb-rail-item[href="settings.html"]', "::before"),
    itemPlace: await rectOf(page, '.sb-bottom .sb-rail-item[href="settings.html"]'),
    listOpacity: await page.evaluate(() => Number(getComputedStyle(document.querySelector(".sb-list")).opacity)),
    titleLeft: (await rectOf(page, ".hd-title")).left,
    tooltipGap: railTooltipGap(),
  };
  await context.close();

  // The palette.
  const pal = await open(browser, "chat.html", { theme: "dark", accent: "pear" });
  const palette = await overlayMotion(
    pal.page,
    ".palette",
    () => pal.page.locator(".sb-search").click(),
    () => pal.page.keyboard.press("Escape"),
    async () => ({
      place: await rectOf(pal.page, ".palette"),
      surface: await partOf(pal.page, ".palette"),
      input: await partOf(pal.page, ".pal-input"),
      icon: await partOf(pal.page, ".pal-input .ico"),
      caret: await pal.page.evaluate(() => getComputedStyle(document.querySelector(".pal-input input")).caretColor).then(parseColor),
      list: await partOf(pal.page, ".pal-list"),
      label: await partOf(pal.page, ".pal-label"),
      row: await partOf(pal.page, ".pal-row"),
      selected: await partOf(pal.page, '.pal-row[aria-selected="true"]'),
      rowIcon: await partOf(pal.page, ".pal-row .ico"),
    }),
    [null, "::backdrop"],
  );
  await pal.page.locator(".sb-search").click();
  await pal.page.waitForSelector(".palette[open]");
  await pal.page.keyboard.type("zzzzqqq");
  out.paletteEmpty = await partOf(pal.page, ".pal-empty");
  await pal.page.keyboard.press("Escape");
  await pal.page.evaluate(settled);
  out.palette = { ...withTransitions(palette.box), rest: palette.rest, enter: palette.enter, exit: palette.exit, backdrop: palette.backdrop, parts: palette.parts };

  // The toast: placed 12px over the composer, rising 60% of its height.
  await pal.page.evaluate(() => import("./js/toast.js").then((module) => { window.__toast = module.toast({ text: "Chat deleted", action: "Undo", duration: 60_000 }); }));
  await pal.page.waitForSelector(".toast.shown");
  await pal.page.evaluate(settled);
  const toastPlace = await rectOf(pal.page, ".toast", ".composer");
  out.toast = {
    surface: await partOf(pal.page, ".toast"),
    action: await partOf(pal.page, ".toast-action"),
    motion: await transitionsAt(pal.page, ".toast"),
    gap: toastPlace.against.top - toastPlace.bottom,
    centerOff: toastPlace.left + toastPlace.width / 2 - (toastPlace.against.left + toastPlace.against.width / 2),
    rise: await pal.page.evaluate(() => {
      // With its transition off, the toast's resting transform reads at once.
      const el = document.querySelector(".toast");
      el.style.transition = "none";
      el.classList.remove("shown");
      const transform = getComputedStyle(el).transform;
      el.classList.add("shown");
      void el.offsetHeight;
      el.style.transition = "";
      return parseFloat(/matrix\(([^)]*)\)/.exec(transform)?.[1].split(",")[5] ?? "NaN") / el.offsetHeight;
    }),
    leaving: await pal.page.evaluate(() => {
      const el = document.querySelector(".toast");
      window.__toast.dismiss();
      const style = getComputedStyle(el);
      return { property: style.transitionProperty, duration: style.transitionDuration, easing: style.transitionTimingFunction };
    }).then((raw) => transitionsOf({ transitionProperty: raw.property, transitionDuration: raw.duration, transitionTimingFunction: raw.easing })),
  };
  await pal.context.close();

  // The phone: the 48px header, the drawer over its scrim, the palette 8px from the top, the toast under the header.
  const phoneContext = await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 1 });
  const phone = await phoneContext.newPage();
  await phone.goto(`${origin}/chat.html?${new URLSearchParams({ theme: "dark", accent: "pear" })}`);
  await phone.evaluate(() => document.fonts.ready);
  await phone.evaluate(settled);
  const closedPanel = await transitionsAt(phone, ".sb-panel");
  const closedScrim = await transitionsAt(phone, ".scrim");
  out.phone = {
    header: await partOf(phone, ".header"),
    title: await partOf(phone, ".hd-title"),
    button: await partOf(phone, ".hd-phone"),
  };
  await phone.locator("#drawer-btn").click();
  await phone.waitForSelector('.app[data-drawer="open"]');
  const openPanel = await transitionsAt(phone, ".sb-panel");
  const openScrim = await transitionsAt(phone, ".scrim");
  await phone.evaluate(settled);
  out.phone.drawer = {
    sidebar: await partOf(phone, ".sidebar"),
    top: await partOf(phone, ".sb-top"),
    scrim: await partOf(phone, ".scrim"),
    panelShadow: await partOf(phone, ".sb-panel"),
    enter: openPanel,
    exit: closedPanel,
    scrimEnter: openScrim,
    scrimExit: closedScrim,
  };
  await phone.keyboard.press("Escape");
  await phone.evaluate(settled);
  await phone.locator("#drawer-btn").click();
  await phone.waitForSelector('.app[data-drawer="open"]');
  await phone.evaluate(settled);
  await phone.locator(".sb-search").click();
  await phone.waitForSelector(".palette[open]");
  await phone.evaluate(settled);
  out.phone.palette = await rectOf(phone, ".palette");
  await phone.keyboard.press("Escape");
  await phone.evaluate(settled);
  await phone.evaluate(() => import("./js/toast.js").then((module) => { window.__toast = module.toast({ text: "Chat deleted", action: "Undo", duration: 60_000 }); }));
  await phone.waitForSelector(".toast.shown");
  await phone.evaluate(settled);
  out.phone.toast = { place: await rectOf(phone, ".toast"), edge: await phone.evaluate(() => document.querySelector(".toast").dataset.edge) };
  await phoneContext.close();
  return out;
}

// Runs in the page: what a thread check compares beyond styleOf, for the first element that matches.
function threadStyleOf({ selector, pseudo }) {
  const el = document.querySelector(selector);
  if (!el) return null;
  const style = getComputedStyle(el, pseudo ?? null);
  const px = (value) => parseFloat(value) || 0;
  return {
    radii: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius].map(px),
    fontFamily: style.fontFamily,
    opacity: Number(style.opacity),
    left: px(style.left),
    top: px(style.top),
    minWidth: px(style.minWidth),
    paddingLeft: px(style.paddingLeft),
    decorationColor: style.textDecorationColor,
    decorationThickness: px(style.textDecorationThickness),
    underlineOffset: px(style.textUnderlineOffset),
    whiteSpace: style.whiteSpace,
    fontVariantNumeric: style.fontVariantNumeric,
    textAlign: style.textAlign,
    position: style.position,
    transitions: { property: style.transitionProperty, duration: style.transitionDuration, easing: style.transitionTimingFunction },
  };
}

// The thread's parts (thread.css, message.css, reply.css, activity.css, table.css, empty.css) at 1440 by 900 in Dark,
// and the parts that change on a phone at 375 by 812.
async function threadParts(browser) {
  const read = async (page, selector, pseudo) => {
    const part = await partOf(page, selector, pseudo);
    const more = await page.evaluate(threadStyleOf, { selector, pseudo });
    const { transitions, decorationColor, ...rest } = more;
    return { ...part, ...rest, decorationColor: parseColor(decorationColor), transitions: transitionsOf({ transitionProperty: transitions.property, transitionDuration: transitions.duration, transitionTimingFunction: transitions.easing }) };
  };
  const { context, page } = await open(browser, "chat.html", { theme: "dark", accent: "pear" });
  await page.mouse.move(0, 0);
  // The second reply streams words in; it is not read, so the replay is stopped where it is.
  await page.evaluate(settled);
  const out = {};
  out.thread = await read(page, ".thread");
  out.bubble = await read(page, ".turn-person .bubble");
  out.bubbleText = await read(page, ".turn-person .bubble p");
  out.turnReply = await read(page, ".turn-person + .turn-reply");
  out.turnPerson = await read(page, ".turn-reply + .turn-person");
  out.activity = await read(page, "#reply-1 .activity");
  out.reply = await read(page, "#reply-1 .reply");
  out.paragraph = await read(page, "#reply-1 .reply > p + p, #reply-1 .reply > * + p");
  out.strong = await read(page, "#reply-1 .reply strong");
  out.h2 = await read(page, "#reply-1 .reply > h2");
  out.afterH2 = await read(page, "#reply-1 .reply > h2 + *");
  out.ul = await read(page, "#reply-1 .reply > ul");
  out.liNext = await read(page, "#reply-1 .reply li + li");
  out.bullet = await read(page, "#reply-1 .reply ul > li", "::before");
  out.link = await read(page, "#reply-1 .reply a:not([class])");
  out.inlineCode = await read(page, "#reply-1 .reply p code");
  out.inlineCodeParent = await read(page, "#reply-1 .reply p:has(> code)");
  out.callout = await read(page, "#reply-1 .reply > .callout");
  out.code = await read(page, "#reply-1 .reply > .code");
  out.codeHead = await read(page, "#reply-1 .code-head");
  out.codeLang = await read(page, "#reply-1 .code-lang");
  out.codePre = await read(page, "#reply-1 .code pre");
  out.copyIcon = await read(page, "#reply-1 .copy-btn .copy-idle .ico");
  out.tableBlock = await read(page, "#reply-1 .reply > .table-block");
  out.th = await read(page, "#reply-1 .dtable thead th:nth-child(2)");
  out.thFirst = await read(page, "#reply-1 .dtable thead th:first-child");
  out.td = await read(page, "#reply-1 .dtable tbody td");
  out.rowHead = await read(page, "#reply-1 .dtable tbody th");
  out.tableScrollFocusOffset = await page.evaluate(() => {
    for (const sheet of document.styleSheets) {
      for (const rule of sheet.cssRules) if (rule.selectorText === ".tb-scroll:focus-visible") return parseFloat(rule.style.outlineOffset);
    }
    return null;
  });
  if (out.tableScrollFocusOffset === null) throw new Error("no .tb-scroll:focus-visible rule in the prototype");
  // The space a reader sees between two blocks, margins collapsed: each part is copied between two plain paragraphs
  // in the middle of the reply, so no first-child or last-child rule applies.
  out.gaps = await page.evaluate(() => {
    const reply = document.querySelector("#reply-1 .reply");
    const anchor = reply.querySelector(":scope > h2");
    const between = (part) => {
      const before = document.createElement("p");
      const after = document.createElement("p");
      before.textContent = after.textContent = "Text";
      const node = part.cloneNode(true);
      reply.insertBefore(before, anchor);
      reply.insertBefore(node, anchor);
      reply.insertBefore(after, anchor);
      const box = node.getBoundingClientRect();
      const gaps = { above: box.top - before.getBoundingClientRect().bottom, below: after.getBoundingClientRect().top - box.bottom };
      before.remove();
      node.remove();
      after.remove();
      return gaps;
    };
    const paragraph = document.createElement("p");
    paragraph.textContent = "Text";
    return {
      paragraph: between(paragraph),
      heading: between(reply.querySelector(":scope > h2")),
      code: between(reply.querySelector(":scope > .code")),
      table: between(reply.querySelector(":scope > .table-block")),
      callout: between(reply.querySelector(":scope > .callout")),
    };
  });
  out.footLast = await read(page, "#reply-1 .reply-foot");
  out.footButton = await read(page, "#reply-1 .reply-foot .icon-btn");
  out.footIcon = await read(page, "#reply-1 .reply-foot .icon-btn .ico");
  out.branchCount = await read(page, "#reply-1 .branch-n");
  out.modelAtRest = await read(page, "#reply-1 .reply-model");
  await page.locator("#reply-1 .reply").hover();
  await page.evaluate(settled);
  out.modelOnHover = await read(page, "#reply-1 .reply-model");
  out.footOnHover = await read(page, "#reply-1 .reply-foot");
  await page.mouse.move(0, 0);
  // An older reply: the same footer without .is-last waits at no strength.
  await page.evaluate(() => document.querySelector("#reply-1").classList.remove("is-last"));
  await page.evaluate(settled);
  out.footOlder = await read(page, "#reply-1 .reply-foot");
  out.actLine = await read(page, "#reply-1 .act-line");
  out.actIcon = await read(page, "#reply-1 .act-line > .ico:first-child");
  out.actCaret = await read(page, "#reply-1 .act-caret");
  out.actBody = await read(page, "#reply-1 .act-body");
  out.actContent = await read(page, "#reply-1 .act-content");
  out.actReason = await read(page, "#reply-1 .act-reason");
  // A running line: the label's sweep.
  await page.evaluate(() => document.querySelector("#reply-1 .act").setAttribute("data-state", "running"));
  // The line's color moves to secondary over the settle time; the sweep loops and is not waited for.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.evaluate(settled);
  out.actRunning = await read(page, "#reply-1 .act-line");
  out.shimmer = await page.evaluate(() => {
    const animation = document.getAnimations().find((a) => a.animationName && a.effect?.target?.closest?.("#reply-1 .act") && a.effect.pseudoElement === "::after");
    if (!animation) return null;
    const timing = animation.effect.getComputedTiming();
    return { name: animation.animationName, duration: timing.duration, iterations: timing.iterations, easing: getComputedStyle(animation.effect.target, "::after").animationTimingFunction };
  });
  if (!out.shimmer) throw new Error("the running activity label has no sweep in the prototype");
  out.shimmer.easing = parseEasing(out.shimmer.easing);
  // The landing of the person's bubble.
  out.landing = await page.evaluate(() => {
    const bubble = document.querySelector(".turn-person .bubble");
    bubble.classList.remove("landing");
    void bubble.offsetWidth;
    bubble.classList.add("landing");
    const animation = bubble.getAnimations().find((a) => a.animationName);
    const timing = animation.effect.getComputedTiming();
    const [from] = animation.effect.getKeyframes();
    return { name: animation.animationName, duration: timing.duration, easing: getComputedStyle(bubble).animationTimingFunction, fromOpacity: Number(from.opacity), fromTransform: from.transform, origin: getComputedStyle(bubble).transformOrigin };
  });
  out.landing.easing = parseEasing(out.landing.easing);
  await context.close();

  const phone = await open(browser, "chat.html", { theme: "dark", accent: "pear" });
  await phone.page.setViewportSize({ width: 375, height: 812 });
  await phone.page.evaluate(settled);
  const phoneParts = {
    thread: await read(phone.page, ".thread"),
    codeHead: await read(phone.page, "#reply-1 .code-head"),
    footLast: await read(phone.page, "#reply-1 .reply-foot"),
    footButton: await read(phone.page, "#reply-1 .reply-foot .icon-btn"),
    actLine: await read(phone.page, "#reply-1 .act-line"),
  };
  await phone.context.close();

  const empty = await open(browser, "empty.html", { theme: "dark", accent: "pear" });
  await empty.page.mouse.move(0, 0);
  await empty.page.evaluate(settled);
  const emptyParts = {
    row: await read(empty.page, "#recents .start-row"),
    rowTitle: await read(empty.page, "#recents .sr-title"),
    rowTime: await read(empty.page, "#recents .sr-time"),
    rows: await empty.page.evaluate(() => document.querySelectorAll("#recents .start-row").length),
    gap: await empty.page.evaluate(() => document.querySelector("#recents").getBoundingClientRect().top - document.querySelector("#composer").getBoundingClientRect().bottom),
    recents: await read(empty.page, "#recents"),
  };
  await empty.page.setViewportSize({ width: 375, height: 812 });
  await empty.page.evaluate(settled);
  emptyParts.phoneRow = await read(empty.page, "#recents .start-row");
  await empty.context.close();
  return { ...out, phone: phoneParts, empty: emptyParts };
}

// Runs in the page: what a composer check compares, for the first element that matches.
function composerStyleOf({ selector, pseudo }) {
  const el = document.querySelector(selector);
  if (!el) return null;
  const style = getComputedStyle(el, pseudo ?? null);
  const rect = el.getBoundingClientRect();
  const px = (value) => parseFloat(value) || 0;
  return {
    width: pseudo ? px(style.width) : rect.width,
    height: pseudo ? px(style.height) : rect.height,
    minHeight: px(style.minHeight),
    maxHeight: px(style.maxHeight),
    maxWidth: px(style.maxWidth),
    padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(px),
    margin: [style.marginTop, style.marginRight, style.marginBottom, style.marginLeft].map(px),
    gap: px(style.columnGap),
    radius: px(style.borderTopLeftRadius),
    fontSize: px(style.fontSize),
    lineHeight: px(style.lineHeight),
    fontWeight: Number(style.fontWeight),
    display: style.display,
    bottom: px(style.bottom),
    zIndex: style.zIndex,
    translate: style.translate,
    color: style.color,
    caretColor: style.caretColor,
    background: style.backgroundColor,
    boxShadow: style.boxShadow,
    opacity: Number(style.opacity),
    scale: style.scale,
    textDecorationColor: style.textDecorationColor,
    transition: [style.transitionProperty, style.transitionDuration, style.transitionTimingFunction],
    animation: [style.animationName, style.animationDuration, style.animationTimingFunction],
  };
}

async function composerPart(page, selector, pseudo) {
  const raw = await page.evaluate(composerStyleOf, { selector, pseudo });
  if (!raw) throw new Error(`no ${selector}${pseudo ?? ""} in the prototype`);
  const [properties, durations, easings] = raw.transition.map((list) => splitTop(list));
  const transitions = Object.fromEntries(properties.map((property, i) => [property, { duration: ms(durations[i % durations.length]), easing: parseEasing(easings[i % easings.length]) }]));
  const { transition, animation, ...rest } = raw;
  const animated = animation[0] !== "none" ? { name: animation[0], duration: ms(animation[1]), easing: parseEasing(animation[2]) } : null;
  return { ...rest, color: parseColor(raw.color), caretColor: parseColor(raw.caretColor), background: parseColor(raw.background), textDecorationColor: parseColor(raw.textDecorationColor), boxShadow: parseShadow(raw.boxShadow), transitions, animation: animated };
}

async function atRest(page) {
  await page.waitForSelector("#send");
  if ((await page.getAttribute("#send", "data-mode")) === "stop") await page.locator("#send").click();
  await page.waitForSelector('#send[data-mode="send"]');
  await page.evaluate(() => document.activeElement?.blur());
  await page.mouse.move(0, 0);
}

// The composer (composer.css), its dock, its menus (#menu-model and #menu-tools) and the lift on empty.html (empty.css),
// at 1440 by 900 in Dark, with the parts that change on a phone at 375 by 812.
async function composerParts(browser) {
  const { context, page } = await open(browser, "chat.html", { theme: "dark", accent: "pear" });
  // The second reply streams in; Stop ends it, so the composer is at rest in its Send state.
  await atRest(page);
  await page.evaluate(settled);
  const out = {};
  out.dock = await composerPart(page, ".composer-dock");
  out.column = await composerPart(page, ".dock-col");
  out.composer = await composerPart(page, ".composer");
  out.input = await composerPart(page, ".cmp-input");
  out.placeholder = await composerPart(page, ".cmp-input", "::placeholder");
  out.files = await composerPart(page, ".cmp-files");
  out.chip = await composerPart(page, ".file-chip");
  out.badge = await composerPart(page, ".file-chip .file-badge");
  out.badgeIcon = await composerPart(page, ".file-chip .file-badge .ico");
  out.name = await composerPart(page, ".file-chip .file-name");
  out.meta = await composerPart(page, ".file-chip .file-meta");
  out.remove = await composerPart(page, ".file-chip .chip-x");
  out.removeIcon = await composerPart(page, ".file-chip .chip-x .ico");
  out.bar = await composerPart(page, ".cmp-bar");
  out.left = await composerPart(page, ".cmp-left");
  out.right = await composerPart(page, ".cmp-right");
  out.button = await composerPart(page, "#attach-btn");
  out.buttonIcon = await composerPart(page, "#attach-btn .ico");
  out.model = await composerPart(page, "#model-btn");
  out.modelName = await composerPart(page, "#model-btn .model-name");
  out.modelDot = await composerPart(page, "#model-btn .dot");
  out.modelCaret = await composerPart(page, "#model-btn .ico");
  // The chip in chat.html enables Send, so the empty state is set on the button itself.
  await page.evaluate(() => {
    document.querySelector("#send").disabled = true;
  });
  await page.evaluate(settled);
  out.sendDisabled = await composerPart(page, "#send");
  await page.locator("#prompt").fill("A question");
  await page.waitForSelector("#send:not(:disabled)");
  await page.evaluate(settled);
  out.send = await composerPart(page, "#send");
  out.sendIcon = await composerPart(page, "#send .ico");
  out.focused = await composerPart(page, ".composer");
  await page.locator("#attach-btn").hover();
  await page.evaluate(settled);
  out.buttonHover = await composerPart(page, "#attach-btn");
  await page.locator("#send").hover();
  await page.evaluate(settled);
  out.sendHover = await composerPart(page, "#send");
  await page.mouse.move(0, 0);
  // Stop: the same button in its stop mode.
  await page.evaluate(() => {
    const send = document.querySelector("#send");
    send.dataset.mode = "stop";
    send.disabled = false;
  });
  await page.evaluate(settled);
  out.stop = await composerPart(page, "#send");
  out.stopSquare = await composerPart(page, "#send .stop-sq");
  await page.locator("#send").hover();
  await page.evaluate(settled);
  out.stopHover = await composerPart(page, "#send");
  await page.mouse.move(0, 0);
  await page.evaluate(() => {
    document.querySelector("#send").dataset.mode = "send";
  });
  // A chip arriving.
  out.chipIn = await page.evaluate(() => {
    const chip = document.querySelector(".file-chip").cloneNode(true);
    chip.classList.add("arriving");
    document.querySelector("#cmp-files").append(chip);
    const animation = chip.getAnimations().find((a) => a.animationName);
    const [from] = animation.effect.getKeyframes();
    const result = { name: animation.animationName, duration: animation.effect.getComputedTiming().duration, easing: getComputedStyle(chip).animationTimingFunction, fromOpacity: Number(from.opacity), fromScale: from.scale };
    chip.remove();
    return result;
  });
  out.chipIn.easing = parseEasing(out.chipIn.easing);
  // Over the limit: the warning ring and the line under the text.
  await page.evaluate(() => {
    const input = document.querySelector("#prompt");
    input.value = "x".repeat(100_001);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.waitForSelector(".composer.over-limit");
  await page.evaluate(settled);
  out.overLimit = await composerPart(page, ".composer");
  out.warn = await composerPart(page, ".cmp-warn");
  out.warnIcon = await composerPart(page, ".cmp-warn .ico");
  await page.locator("#prompt").fill("");
  await page.evaluate(() => document.activeElement?.blur());
  await page.evaluate(settled);
  // The field's height limit: 8 lines, fewer on a short screen.
  out.inputMax = {};
  for (const height of [900, 560, 420]) {
    await page.setViewportSize({ width: 1440, height });
    out.inputMax[height] = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector("#prompt")).maxHeight));
  }
  await page.setViewportSize(VIEWPORT);
  // The bottom row giving way by the composer's own width.
  out.steps = {};
  for (const width of [736, 499, 399]) {
    out.steps[width] = await page.evaluate((width) => {
      const column = document.querySelector(".dock-col");
      column.style.width = `${width}px`;
      const shown = (selector) => getComputedStyle(document.querySelector(selector)).display !== "none";
      return { composer: document.querySelector(".composer").getBoundingClientRect().width, words: shown("#attach-btn .cmp-word"), effort: shown("#model-btn .model-effort"), attachWidth: document.querySelector("#attach-btn").getBoundingClientRect().width };
    }, width);
  }
  await page.evaluate(() => document.querySelector(".dock-col").style.removeProperty("width"));
  // The open state of a composer button, and the two menus.
  await page.locator("#tools-btn").click();
  await page.waitForSelector("#menu-tools:popover-open");
  await page.mouse.move(0, 0);
  await page.evaluate(settled);
  out.buttonOpen = await composerPart(page, "#tools-btn");
  out.toolsRow = await composerPart(page, "#menu-tools .menu-item");
  out.toolsIcon = await composerPart(page, "#menu-tools .menu-item > .ico");
  out.toolsNote = await composerPart(page, "#menu-tools .mi-note");
  out.toolsSwitch = await composerPart(page, "#menu-tools .switch");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#menu-tools:not(:popover-open)");
  await page.locator("#model-btn").click();
  await page.waitForSelector("#menu-model:popover-open");
  await page.mouse.move(0, 0);
  await page.evaluate(settled);
  out.menu = await composerPart(page, "#menu-model");
  out.menuLabel = await composerPart(page, "#menu-model .menu-label");
  out.modelRow = await composerPart(page, "#menu-model .menu-item");
  out.modelSide = await composerPart(page, "#menu-model .menu-item:not([aria-checked='true']) .mi-side");
  out.modelCheck = await composerPart(page, "#menu-model .menu-item[aria-checked='true'] .mi-check");
  out.menuSep = await composerPart(page, "#menu-model .menu-sep");
  out.menuRow = await composerPart(page, "#menu-model .menu-row");
  await page.locator("#menu-model .menu-item:not([aria-checked='true'])").first().hover();
  await page.evaluate(settled);
  out.modelRowHover = await composerPart(page, "#menu-model .menu-item:not([aria-checked='true'])");
  out.modelSideHover = await composerPart(page, "#menu-model .menu-item:not([aria-checked='true']) .mi-side");
  await page.keyboard.press("Escape");
  await context.close();

  const phone = await open(browser, "chat.html", { theme: "dark", accent: "pear" });
  await phone.page.setViewportSize({ width: 375, height: 812 });
  await atRest(phone.page);
  await phone.page.evaluate(settled);
  out.phone = {
    dock: await composerPart(phone.page, ".composer-dock"),
    column: await composerPart(phone.page, ".dock-col"),
    composer: await composerPart(phone.page, ".composer"),
    input: await composerPart(phone.page, ".cmp-input"),
    bar: await composerPart(phone.page, ".cmp-bar"),
    button: await composerPart(phone.page, "#attach-btn"),
    send: await composerPart(phone.page, "#send"),
    remove: await composerPart(phone.page, ".file-chip .chip-x", "::after"),
  };
  await phone.context.close();

  // The lift: the empty composer's middle at the middle of the pane, or higher on a short pane.
  out.lift = {};
  for (const height of [900, 560]) {
    const empty = await open(browser, "empty.html", { theme: "dark", accent: "pear" });
    await empty.page.setViewportSize({ width: 1440, height });
    await empty.page.evaluate(settled);
    out.lift[height] = await empty.page.evaluate(() => {
      const dock = document.querySelector("#dock");
      const pane = getComputedStyle(document.querySelector("#pane"));
      return { translate: parseFloat(getComputedStyle(dock).translate.split(" ")[1] ?? "0"), cmpRest: parseFloat(pane.getPropertyValue("--cmp-rest")), composer: document.querySelector("#composer").getBoundingClientRect().height };
    });
    await empty.context.close();
  }
  return out;
}

const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(new URL(req.url, "http://localhost").pathname).replace(/^\/+/, "");
  const file = path.resolve(root, rel);
  if (!file.startsWith(root + path.sep)) {
    res.writeHead(404).end();
    return;
  }
  let body;
  try {
    body = fs.readFileSync(file);
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "EISDIR" && error.code !== "ENOTDIR") throw error;
    res.writeHead(404).end();
    return;
  }
  read.set(rel, createHash("sha256").update(body).digest("hex"));
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" }).end(body);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
const say = (...parts) => process.env.EXTRACT_DEBUG && console.error(new Date().toISOString().slice(11, 19), ...parts);

try {
  const specs = tokenSpecs();
  const tokens = {};
  const body = {};
  const focusRing = {};
  for (const theme of THEMES) {
    tokens[theme] = {};
    focusRing[theme] = {};
    for (const accent of ACCENTS) {
      say("tokens", theme, accent);
      const { context, page } = await open(browser, "settings.html", { theme, accent });
      tokens[theme][accent] = normalizeTokens(specs, await page.evaluate(probeTokens, specs), `${theme}/${accent}`);
      if (accent === "pear") {
        body[theme] = await page.evaluate(() => {
          const style = getComputedStyle(document.body);
          return { family: style.fontFamily, size: parseFloat(style.fontSize), lineHeight: parseFloat(style.lineHeight), weight: Number(style.fontWeight), color: style.color, background: style.backgroundColor };
        });
        body[theme].color = parseColor(body[theme].color);
        body[theme].background = parseColor(body[theme].background);
      }
      await page.locator(".btn.set-test").first().focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      const ring = await page.evaluate(() => {
        const style = getComputedStyle(document.activeElement);
        return { on: document.activeElement.className, style: style.outlineStyle, width: parseFloat(style.outlineWidth), offset: parseFloat(style.outlineOffset), color: style.outlineColor };
      });
      focusRing[theme][accent] = { ...ring, color: parseColor(ring.color) };
      await context.close();
    }
  }

  say("chat");
  const chat = await open(browser, "chat.html", { theme: "dark", accent: "pear" });
  const code = await chat.page.evaluate(() => {
    const style = getComputedStyle(document.querySelector(".code pre code, .code pre, pre"));
    return { family: style.fontFamily, size: parseFloat(style.fontSize), lineHeight: parseFloat(style.lineHeight) };
  });
  const reading = await chat.page.evaluate(() => {
    const style = getComputedStyle(document.querySelector(".reply p"));
    return { family: style.fontFamily, size: parseFloat(style.fontSize), lineHeight: parseFloat(style.lineHeight), weight: Number(style.fontWeight) };
  });
  const tableFade = await chat.page.evaluate(() => parseFloat(getComputedStyle(document.querySelector(".tb-scroll")).getPropertyValue("--fade")));
  if (!(tableFade > 0)) throw new Error("the table's edge fade width did not resolve");
  const columnNormal = await chat.page.evaluate(() => document.querySelector(".column").getBoundingClientRect().width);
  await chat.context.close();
  const wideChat = await open(browser, "chat.html", { theme: "dark", accent: "pear", width: "wide" });
  const columnWide = await wideChat.page.evaluate(() => document.querySelector(".column").getBoundingClientRect().width);
  await wideChat.context.close();

  say("controls");
  const settings = await open(browser, "settings.html", { theme: "dark", accent: "pear" });
  const controls = {
    button: withTransitions(await boxOf(settings.page, ".btn.set-test")),
    iconButton: withTransitions(await boxOf(settings.page, ".icon-btn.sb-collapse")),
    segmented: withTransitions(await boxOf(settings.page, '.seg[data-pref="theme"]')),
    segmentedItem: withTransitions(await boxOf(settings.page, '.seg[data-pref="theme"] button')),
    segmentedThumb: withTransitions(await boxOf(settings.page, '.seg[data-pref="theme"] .seg-thumb')),
    switch: withTransitions(await boxOf(settings.page, ".switch")),
    switchKnob: withTransitions(await boxOf(settings.page, ".switch", "::after")),
    select: withTransitions(await boxOf(settings.page, ".sel")),
  };
  const parts = { label: await partOf(settings.page, ".set-label"), selectList: await partOf(settings.page, "#s-model", "::picker(select)") };
  // The Memory switch starts on; a click turns it off.
  const switchState = async () => ({ track: await partOf(settings.page, "#s-memory > .switch"), knob: await partOf(settings.page, "#s-memory > .switch", "::after") });
  parts.switchOn = await switchState();
  await settings.page.locator("#s-memory").click();
  await settings.page.waitForSelector('#s-memory[aria-checked="false"]');
  // The pointer leaves the switch, so the off track is read without its hover fill.
  await settings.page.mouse.move(0, 0);
  await settings.page.evaluate(settled);
  parts.switchOff = await switchState();
  await settings.page.locator("[data-tip]").first().hover();
  await settings.page.waitForSelector(".tip.on");
  controls.tooltip = withTransitions(await boxOf(settings.page, ".tip"));
  parts.tooltipKbd = await partOf(settings.page, ".tip kbd");
  await settings.context.close();
  // The prototype bar's own text button is shorter, so the code block's Copy stands for the part.
  const chatControls = await open(browser, "chat.html", { theme: "dark", accent: "pear" });
  controls.textButton = withTransitions(await boxOf(chatControls.page, ".text-btn.copy-btn"));
  await chatControls.context.close();

  const reducedSettings = await open(browser, "settings.html", { theme: "dark", accent: "pear" }, { reduced: true });
  const reducedControls = {
    segmentedThumb: withTransitions(await boxOf(reducedSettings.page, '.seg[data-pref="theme"] .seg-thumb')),
    switchKnob: withTransitions(await boxOf(reducedSettings.page, ".switch", "::after")),
    button: withTransitions(await boxOf(reducedSettings.page, ".btn.set-test")),
  };
  await reducedSettings.context.close();

  say("artifact parts");
  const artifact = await artifactParts(browser);

  say("pages");
  const pages = {};
  for (const width of [1440, 375]) {
    pages[width] = {};
    for (const theme of ["dark", "light"]) pages[width][theme] = await pageParts(browser, width, theme);
  }

  say("overlays");
  const motion = await overlays(browser, false);
  say("reduced overlays");
  const reducedMotion = await overlays(browser, true);
  say("thread");
  const thread = await threadParts(browser);
  const summarize = ({ box, rest, enter, exit, backdrop }) => ({ ...withTransitions(box), rest, enter, exit, backdrop });
  say("shell");
  const shellParts = await shell(browser);
  say("entry");
  const entry = { dark: await entryParts(browser, "dark"), light: await entryParts(browser, "light") };
  say("composer");
  const composer = await composerParts(browser);

  const data = {
    source: {
      script: "scripts/parity/extract-prototype.mjs",
      viewport: VIEWPORT,
      rootFontSize: 16,
      files: sourceFiles(read),
    },
    tokens,
    body,
    code,
    reading,
    column: { normal: columnNormal, wide: columnWide },
    pages,
    thread,
    focusRing,
    controls,
    parts: { ...parts, ...artifact, tableFade, menu: motion.menu.parts, menuLabel: motion.menuLabel, palette: motion.palette, calmDialog: motion.calm.parts, largeDialog: motion.large.parts },
    menu: summarize(motion.menu),
    calmDialog: summarize(motion.calm),
    largeDialog: summarize(motion.large),
    activity: { dark: await activity(browser, "dark"), light: await activity(browser, "light") },
    status: { dark: await statusWord(browser, "dark"), light: await statusWord(browser, "light") },
    reducedMotion: {
      menu: { enter: reducedMotion.menu.enter, exit: reducedMotion.menu.exit },
      calmDialog: { enter: reducedMotion.calm.enter, exit: reducedMotion.calm.exit, backdrop: reducedMotion.calm.backdrop },
      largeDialog: { enter: reducedMotion.large.enter, exit: reducedMotion.large.exit, backdrop: reducedMotion.large.backdrop },
      controls: reducedControls,
    },
    shell: shellParts,
    entry,
    composer,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, `${JSON.stringify(data, null, 2)}\n`);
  const colorCount = Object.values(tokens.dark.pear).filter(Array.isArray).length;
  console.log(`wrote ${path.relative(REPO, OUT)}: ${THEMES.length} themes x ${ACCENTS.length} accents, ${Object.keys(tokens.dark.pear).length} tokens each (${colorCount} colors), ${read.size} prototype files hashed`);
} finally {
  await browser.close();
  server.close();
}

// The space between a rail row's icon and its tooltip, as js/tooltip.js sets it: `left = r.right + <gap>`, where r is the icon.
function railTooltipGap() {
  const source = fs.readFileSync(path.join(protoDir, "js/tooltip.js"), "utf8");
  const gap = /side === 'right'\)\s*\{\s*left = r\.right \+ (\d+)/.exec(source)?.[1];
  if (gap === undefined) throw new Error("js/tooltip.js no longer places a rail tooltip as `left = r.right + <gap>`");
  return Number(gap);
}
