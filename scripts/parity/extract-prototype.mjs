#!/usr/bin/env node
// Reads the numbers the app must match from the core prototype and writes them, with the SHA-256 of every prototype
// file the browser read, to .agents/skills/verify-orbit/data/prototype-core.json. The design-tokens and
// design-primitives browse scenarios compare the running app with this file.
//
//   node scripts/parity/extract-prototype.mjs /home/ubuntu/orbit-redesign/proto/core
//
// It serves the prototype on a free loopback port and opens chat.html and settings.html in Chromium at 1440 by 900
// with the default root size. Every value is normalized: colors to [r, g, b, a], lengths to px, durations to ms,
// easings to numbers. A color probe sits in a container whose color is rgb(255 0 255), so a token that does not
// resolve comes back as that color and stops the run.
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { ms, parseColor, parseEasing, parseShadow, splitTop } from "./color.mjs";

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

// Runs in the page: the transitions or animations that started on `selector` since `window.__known` was taken.
async function newMotion(selector) {
  const seen = new Set(window.__known ?? []);
  const deadline = performance.now() + 2000;
  for (;;) {
    const target = document.querySelector(selector);
    const found = document.getAnimations().filter((animation) => !seen.has(animation) && animation.effect?.target === target);
    if (found.length) {
      return found.map((animation) => ({
        property: animation.transitionProperty ?? animation.animationName,
        duration: animation.effect.getTiming().duration,
        easing: animation.effect.getTiming().easing,
      }));
    }
    if (performance.now() > deadline) return [];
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
const motionOf = (records) =>
  Object.fromEntries(
    records
      .filter((record) => VISUAL.has(record.property))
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

async function open(browser, file, query, options = {}) {
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1, reducedMotion: options.reduced ? "reduce" : "no-preference" });
  const page = await context.newPage();
  await page.goto(`${origin}/${file}?${new URLSearchParams(query)}`);
  await page.evaluate(() => document.fonts.ready);
  return { context, page };
}

// Opens a part, reads its motion in and out, and returns both with the part's box while open.
async function overlayMotion(page, selector, openIt, closeIt) {
  const known = () => page.evaluate(() => { window.__known = document.getAnimations(); });
  await known();
  await openIt();
  const enter = await page.evaluate(newMotion, selector);
  await page.evaluate(settled);
  const box = await boxOf(page, selector);
  await known();
  await closeIt();
  const exit = await page.evaluate(newMotion, selector);
  await page.evaluate(settled);
  return { box, enter: motionOf(enter), exit: motionOf(exit) };
}

async function overlays(browser, reduced) {
  const { context, page } = await open(browser, "chat.html", { theme: "dark", accent: "pear" }, { reduced });
  const menu = await overlayMotion(
    page,
    "#menu-row",
    () => page.locator(".sb-menu-btn").first().click(),
    () => page.keyboard.press("Escape"),
  );
  const item = await boxOf(page, "#menu-row .menu-item");
  await page.evaluate(() => import("./js/confirm.js").then((module) => { window.__confirm = module.confirmDialog; }));
  const calm = await overlayMotion(
    page,
    "dialog.dlg-confirm",
    () => page.evaluate(() => { window.__confirm({ title: "Delete chat?", body: "This removes the chat." }); }),
    () => page.evaluate(() => document.querySelector("dialog.dlg-confirm").close()),
  );
  const large = await overlayMotion(
    page,
    "dialog.dlg:not(.dlg-confirm)",
    () => page.locator('[data-act="expand"]').first().click(),
    () => page.evaluate(() => document.querySelector("dialog.dlg:not(.dlg-confirm)").close()),
  );
  await context.close();
  return { menu, item, calm, large };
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
    textButton: withTransitions(await boxOf(settings.page, ".text-btn")),
    segmented: withTransitions(await boxOf(settings.page, '.seg[data-pref="theme"]')),
    segmentedItem: withTransitions(await boxOf(settings.page, '.seg[data-pref="theme"] button')),
    segmentedThumb: withTransitions(await boxOf(settings.page, '.seg[data-pref="theme"] .seg-thumb')),
    switch: withTransitions(await boxOf(settings.page, ".switch")),
    switchKnob: withTransitions(await boxOf(settings.page, ".switch", "::after")),
    select: withTransitions(await boxOf(settings.page, ".sel")),
  };
  await settings.page.locator("[data-tip]").first().hover();
  await settings.page.waitForSelector(".tip.on");
  controls.tooltip = withTransitions(await boxOf(settings.page, ".tip"));
  await settings.context.close();

  const reducedSettings = await open(browser, "settings.html", { theme: "dark", accent: "pear" }, { reduced: true });
  const reducedControls = {
    segmentedThumb: withTransitions(await boxOf(reducedSettings.page, '.seg[data-pref="theme"] .seg-thumb')),
    switchKnob: withTransitions(await boxOf(reducedSettings.page, ".switch", "::after")),
    button: withTransitions(await boxOf(reducedSettings.page, ".btn.set-test")),
  };
  await reducedSettings.context.close();

  say("overlays");
  const motion = await overlays(browser, false);
  say("reduced overlays");
  const reducedMotion = await overlays(browser, true);
  const summarize = ({ box, enter, exit }) => ({ ...withTransitions(box), enter, exit });

  const data = {
    source: {
      script: "scripts/parity/extract-prototype.mjs",
      viewport: VIEWPORT,
      rootFontSize: 16,
      files: [...read.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([file, sha256]) => ({ path: file, sha256 })),
    },
    tokens,
    body,
    code,
    reading,
    column: { normal: columnNormal, wide: columnWide },
    focusRing,
    controls,
    menu: { ...summarize(motion.menu), item: withTransitions(motion.item) },
    calmDialog: summarize(motion.calm),
    largeDialog: summarize(motion.large),
    reducedMotion: {
      menu: { enter: reducedMotion.menu.enter, exit: reducedMotion.menu.exit },
      calmDialog: { enter: reducedMotion.calm.enter, exit: reducedMotion.calm.exit },
      largeDialog: { enter: reducedMotion.large.enter, exit: reducedMotion.large.exit },
      controls: reducedControls,
    },
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, `${JSON.stringify(data, null, 2)}\n`);
  const colorCount = Object.values(tokens.dark.pear).filter(Array.isArray).length;
  console.log(`wrote ${path.relative(REPO, OUT)}: ${THEMES.length} themes x ${ACCENTS.length} accents, ${Object.keys(tokens.dark.pear).length} tokens each (${colorCount} colors), ${read.size} prototype files hashed`);
} finally {
  await browser.close();
  server.close();
}
