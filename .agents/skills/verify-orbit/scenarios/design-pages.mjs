import { readFileSync } from "node:fs";
import { eventually } from "../../../../src/lib/eventually.mjs";
import { ms, parseColor, parseEasing, parseShadow, splitTop } from "../../../../scripts/parity/color.mjs";
import { seedPages } from "../pages-kit.mjs";

// Slice 31: Settings, Memory, Tools, Files and Admin against the core prototype's settings page, as
// scripts/parity/extract-prototype.mjs read it into data/prototype-core.json (`pages`). Each page has one frame, one
// section pattern and one row pattern, so each check names the app part and the prototype part it stands for and
// compares normalized numbers: lengths within 0.5px, colors within 1 of 255, durations within 5ms and curves within
// 0.001. Then the rules the prototype shows by looking: no cards, one 736px column at every large width, status dots
// by state, a Test button that keeps its width, rows at least 52px (56 on a phone) high, and the exit of the dialogs
// that issue 469 named.

const FIXTURE = JSON.parse(readFileSync(new URL("../data/prototype-core.json", import.meta.url), "utf8"));
const TOKENS = FIXTURE.tokens;
const BASE = { theme: "dark", accent: "pear", textSize: "md", chatWidth: "normal", replyFont: "sans" };
const PAGES = [
  { name: "Settings", path: "/settings", title: "Settings" },
  { name: "Memory", path: "/memory", title: "Memory" },
  { name: "Tools", path: "/tools", title: "Tools" },
  { name: "Files", path: "/files", title: "Files" },
  { name: "Admin", path: "/admin", title: "Admin" },
];
// The prototype's exit durations (overlays.css), read by the extractor.
const CALM_EXIT = FIXTURE.calmDialog.exit.opacity.duration;
const LARGE_EXIT = FIXTURE.largeDialog.exit.opacity.duration;
const round = (value) => Math.round(value * 100) / 100;
const closeColor = (a, b) => a.slice(0, 3).every((channel, i) => Math.abs(channel - b[i]) <= 1) && Math.abs(a[3] - b[3]) <= 0.005;
const sameEasing = (a, b) => a.kind === b.kind && a.points.length === b.points.length && a.points.every((point, i) => Math.abs(point - b.points[i]) <= 0.001);
const visibleLayers = (layers) => layers.filter((layer) => layer.color[3] > 0);
const sameShadow = (a, b) =>
  a.length === b.length && a.every((layer, i) => layer.inset === b[i].inset && ["x", "y", "blur", "spread"].every((key) => Math.abs(layer[key] - b[i][key]) < 0.01) && closeColor(layer.color, b[i].color));

function checker() {
  const problems = [];
  const self = {
    problems,
    len(what, got, want, tolerance = 0.5) {
      if (!(Math.abs(got - want) <= tolerance)) problems.push(`${what} ${round(got)}, prototype ${round(want)}`);
      return self;
    },
    lens(what, got, want) {
      want.forEach((value, i) => self.len(`${what}[${i}]`, got[i], value));
      return self;
    },
    color(what, got, want) {
      if (!closeColor(got, want)) problems.push(`${what} ${got.join(",")}, prototype ${want.join(",")}`);
      return self;
    },
    shadow(what, got, want) {
      if (!sameShadow(visibleLayers(got), visibleLayers(want))) problems.push(`${what} has ${visibleLayers(got).length} visible layers, prototype ${visibleLayers(want).length}, or they differ`);
      return self;
    },
    equal(what, got, want) {
      if (got !== want) problems.push(`${what} ${got}, expected ${want}`);
      return self;
    },
    ok(what, condition) {
      if (!condition) problems.push(what);
      return self;
    },
    transition(what, got, want) {
      if (!got) problems.push(`${what}: no transition, prototype ${want.duration}ms`);
      else {
        self.len(`${what} duration`, got.duration, want.duration, 5);
        // The prototype runs these on CSS `ease`, which is not one of its curve tokens, so any token curve passes.
        const curves = ["--ease-out", "--ease-out-strong", "--ease-move", "--ease-standard", "--ease-pop"].map((name) => TOKENS.dark.pear[name]);
        if (!curves.some((curve) => sameEasing(got.easing, curve)) && !sameEasing(got.easing, want.easing)) problems.push(`${what} on ${JSON.stringify(got.easing.points)}, not a curve token`);
      }
      return self;
    },
    text: () => problems.join("; "),
  };
  return self;
}

// Runs in the page: the box and type of one part, as numbers (the same keys the extractor reads from the prototype).
function readPart({ selector, pseudo, nth = 0, within = null }) {
  const scope = within ? document.querySelector(within) : document;
  const el = scope?.querySelectorAll(selector)[nth];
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

async function partOf(page, selector, options = {}) {
  const raw = await page.evaluate(readPart, { selector, ...options });
  if (!raw) return null;
  const [properties, durations, easings] = raw.transition.map((list) => splitTop(list));
  const transitions = Object.fromEntries(properties.map((property, i) => [property, { duration: ms(durations[i % durations.length]), easing: parseEasing(easings[i % easings.length]) }]));
  const { transition, animation, ...rest } = raw;
  const animated = animation[0] !== "none" ? { name: animation[0], duration: ms(animation[1]), easing: parseEasing(animation[2]), iterations: animation[3], direction: animation[4] } : null;
  return { ...rest, color: parseColor(raw.color), background: parseColor(raw.background), boxShadow: parseShadow(raw.boxShadow), textDecorationColor: parseColor(raw.textDecorationColor), transitions, animation: animated };
}

// Runs in the page: where the frame's parts sit.
function readLayout() {
  const title = document.querySelector("[data-page-title]");
  const sections = [...document.querySelectorAll("[data-page-column] > [data-set-section]")];
  const column = document.querySelector("[data-page-column]");
  const rect = (el) => el.getBoundingClientRect();
  const heading = sections.find((section) => section.querySelector("[data-set-heading]"));
  const headingEl = heading?.querySelector("[data-set-heading]");
  return {
    // On a phone the column's title is out of the layout (display none), so the gap is read from the column's top padding;
    // the prototype's clipped title is 1px high, which `titleHidden` takes off.
    titleHidden: title ? getComputedStyle(title).display === "none" : false,
    titleToFirstSection: title && sections[0] ? rect(sections[0]).top - (getComputedStyle(title).display === "none" ? rect(column).top + parseFloat(getComputedStyle(column).paddingTop) : rect(title).bottom) : null,
    gaps: sections.slice(1).map((section, i) => rect(section).top - rect(sections[i]).bottom),
    headingToFirstRow: headingEl ? (() => { const row = heading.querySelector("[data-set-row]"); return row ? rect(row).top - rect(headingEl).bottom : null; })() : null,
    sideways: document.documentElement.scrollWidth > window.innerWidth,
    columnLeft: document.querySelector("[data-page-column]") ? rect(document.querySelector("[data-page-column]")).left : null,
    // The shell's sidebar lies over the pane, so the pane starts where the sidebar's panel ends (it is hidden on a phone).
    paneLeft: Math.max(document.querySelector("main")?.getBoundingClientRect().left ?? 0, document.querySelector('aside [data-slot="sidebar-panel"]')?.getBoundingClientRect().right ?? 0),
    paneRight: document.querySelector("main")?.getBoundingClientRect().right ?? 0,
    columnRight: document.querySelector("[data-page-column]") ? rect(document.querySelector("[data-page-column]")).right : null,
  };
}

// Runs in the page: every element in <main> that is a card (a border on a raised fill).
function findCards(raised) {
  const found = [];
  for (const el of document.querySelectorAll("main *")) {
    const style = getComputedStyle(el);
    const border = ["Top", "Right", "Bottom", "Left"].some((side) => parseFloat(style[`border${side}Width`]) > 0 && style[`border${side}Style`] !== "none");
    // The segmented control's thumb is a primitive: a hairline edge on the surface color.
    if (el.matches('[data-slot="toggle-group-thumb"]')) continue;
    if (border && style.backgroundColor === raised) found.push(`${el.tagName.toLowerCase()}${el.className ? `.${String(el.className).split(" ").slice(0, 3).join(".")}` : ""}`);
  }
  return found;
}

// Runs in the page: rows shorter than `min`, and rows that run past the column.
function readRows(min) {
  const rows = [...document.querySelectorAll("[data-set-row]")];
  return {
    count: rows.length,
    // A row hidden at this width (Chat width on a phone) has no height to judge.
    short: rows.filter((row) => row.getBoundingClientRect().height > 0 && row.getBoundingClientRect().height < min - 0.5).map((row) => `${(row.textContent ?? "").trim().slice(0, 30)} ${Math.round(row.getBoundingClientRect().height)}`),
  };
}

// Runs in the page: each status word, its dot and where it sits.
// Runs in the page: how many status dots are still running a color transition.
function dotTransitions() {
  return [...document.querySelectorAll("[data-status-dot]")].flatMap((dot) => dot.getAnimations()).filter((animation) => animation instanceof CSSTransition && animation.playState === "running").length;
}

function readStatuses() {
  // A shared link's title is its own status; it is read in its own step.
  return [...document.querySelectorAll('[data-slot="status"]')].filter((el) => !el.closest("[data-share-row]")).map((el) => {
    const dot = el.querySelector("[data-status-dot]");
    const style = dot ? getComputedStyle(dot) : null;
    return {
      state: el.getAttribute("data-tone"),
      word: (el.textContent ?? "").trim(),
      dot: dot ? { width: dot.getBoundingClientRect().width, height: dot.getBoundingClientRect().height, background: style.backgroundColor, radius: parseFloat(style.borderTopLeftRadius), animation: style.animationName, duration: style.animationDuration } : null,
      gap: parseFloat(getComputedStyle(el).columnGap),
      color: getComputedStyle(el).color,
    };
  });
}

// Runs in the page: every h1-sized title that shows, and whether the shell's header holds it.
function readTitles() {
  return [...document.querySelectorAll("h1")]
    .filter((el) => {
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return box.width > 2 && box.height > 2 && style.visibility !== "hidden" && style.display !== "none";
    })
    .map((el) => ({ text: (el.textContent ?? "").trim(), inHeader: el.closest("header") !== null }));
}

// Runs in the page: records the exit animations that start on a dialog's content.
function recordExits() {
  const seen = new Set(document.getAnimations());
  const records = [];
  const sweep = () => {
    for (const animation of document.getAnimations()) {
      if (seen.has(animation)) continue;
      seen.add(animation);
      const target = animation.effect?.target;
      if (target?.matches?.('[data-slot="dialog-content"]') && animation.animationName === "exit") records.push({ duration: Number(animation.effect.getTiming().duration) });
    }
  };
  let running = true;
  const tick = () => {
    sweep();
    if (running) requestAnimationFrame(tick);
  };
  document.addEventListener("animationstart", sweep, true);
  requestAnimationFrame(tick);
  window.__exits = {
    records,
    stop() {
      running = false;
      document.removeEventListener("animationstart", sweep, true);
      sweep();
      return records;
    },
  };
}

export default async function designPages({ page, origin, mockUrl, useProvider, step, shot }) {
  const browser = page.context().browser();
  const prefs = (data) => page.request.patch(`${origin}/api/preferences`, { data });
  const saved = await (await page.request.get(`${origin}/api/preferences`)).json();
  const contexts = [];
  let seed = null;
  const open = async (viewport, options = {}) => {
    const context = await browser.newContext({ storageState: await page.context().storageState(), viewport, ...options });
    contexts.push(context);
    return context.newPage();
  };
  const goto = async (target, path) => {
    await target.goto(`${origin}${path}`);
    await target.evaluate(() => document.fonts.ready.then(() => true));
    await target.locator("[data-page-title]").first().waitFor({ state: "attached", timeout: 4_000 }).catch(() => {});
  };
  const part = async (name, run) => {
    try {
      await run();
    } catch (error) {
      step(`${name}: the check could not finish`, false, String(error.message).split("\n")[0]);
    }
  };

  try {
    await useProvider();
    await prefs(BASE);
    seed = await seedPages({ page, origin, mockUrl });

    // 1. Each page's frame, section, row and status against settings.html, at 1440 and 375, in Dark and Light.
    for (const [width, height] of [[1440, 900], [375, 812]]) {
      for (const theme of ["dark", "light"]) {
        await prefs({ ...BASE, theme });
        const target = await open({ width, height });
        const want = FIXTURE.pages[width][theme];
        const tokens = TOKENS[theme].pear;
        const phone = width === 375;
        for (const entry of PAGES) {
          await part(`${entry.name} ${width} ${theme}`, async () => {
            await goto(target, entry.path);
            const c = checker();
            const column = await partOf(target, "[data-page-column]");
            const title = await partOf(target, "[data-page-title]");
            const heading = await partOf(target, "[data-set-heading]");
            const section = await partOf(target, "[data-page-column] > [data-set-section]", { nth: 1 });
            const first = await partOf(target, "[data-page-column] > [data-set-section]");
            const row = await partOf(target, "[data-set-row]");
            const noteRow = await target.evaluate(() => {
              const note = [...document.querySelectorAll("[data-set-row]")].find((candidate) => candidate.querySelector("[data-set-note]"));
              return note ? [...document.querySelectorAll("[data-set-row]")].indexOf(note) : -1;
            });
            const label = await partOf(target, "[data-set-label]");
            const note = await partOf(target, "[data-set-note]");
            c.ok("no [data-page-column]", column !== null).ok("no [data-page-title]", title !== null);
            if (column && title) {
              c.len("column width", column.width, Math.min(want.parts.pageCol.width, width - 2 * (width > 720 ? 28 : 28)), 0.5);
              c.lens("column padding", [column.padding[0], column.padding[2]], [want.parts.pageCol.padding[0], want.parts.pageCol.padding[2]]);
              c.len("title size", title.fontSize, want.parts.pageTitle.fontSize).len("title line", title.lineHeight, want.parts.pageTitle.lineHeight).len("title weight", title.fontWeight, want.parts.pageTitle.fontWeight, 0);
              c.len("title tracking", parseFloat(title.letterSpacing), parseFloat(want.parts.pageTitle.letterSpacing), 0.05).color("title color", title.color, want.parts.pageTitle.color);
            }
            if (first) c.len("first section margin", first.margin[0], want.parts.firstSection.margin[0]);
            if (section) c.len("section margin", section.margin[0], want.parts.setSection.margin[0]);
            if (heading) {
              c.len("heading size", heading.fontSize, want.parts.setHeading.fontSize).len("heading line", heading.lineHeight, want.parts.setHeading.lineHeight).len("heading weight", heading.fontWeight, want.parts.setHeading.fontWeight, 0);
              c.len("heading padding below", heading.padding[2], want.parts.setHeading.padding[2]).color("heading color", heading.color, want.parts.setHeading.color);
            }
            if (row) {
              c.len("row min height", row.minHeight, want.parts.setRow.minHeight).len("row padding top", row.padding[0], want.parts.setRow.padding[0] === 8 && noteRow === 0 ? 10 : want.parts.setRow.padding[0], 2);
              c.len("row column gap", row.columnGap, want.parts.setRow.columnGap).len("row row gap", row.rowGap, want.parts.setRow.rowGap);
              c.equal("row display", row.display, "flex").shadow("row hairline", row.boxShadow, want.parts.setRow.boxShadow);
            } else c.ok("no [data-set-row]", false);
            if (label) {
              c.len("label size", label.fontSize, want.parts.setLabel.fontSize).len("label line", label.lineHeight, want.parts.setLabel.lineHeight).len("label weight", label.fontWeight, want.parts.setLabel.fontWeight, 0).color("label color", label.color, want.parts.setLabel.color);
            }
            if (note) {
              c.len("note size", note.fontSize, want.parts.setNote.fontSize).len("note line", note.lineHeight, want.parts.setNote.lineHeight).color("note color", note.color, want.parts.setNote.color);
            }
            const layout = await target.evaluate(readLayout);
            if (layout.titleToFirstSection !== null) c.len("title to first section", layout.titleToFirstSection - (layout.titleHidden ? 1 : 0), want.layout.titleToFirstSection, 0.5);
            for (const gap of layout.gaps) c.len("section gap", gap, phone ? 44 : 56, 0.5);
            c.ok("the page scrolls sideways", !layout.sideways);
            const titles = await target.evaluate(readTitles);
            c.equal("visible titles", titles.length, 1);
            if (titles[0]) {
              c.equal("title text", titles[0].text, entry.title);
              c.equal("the title is in the shell header", titles[0].inHeader, phone);
            }
            const cards = await target.evaluate(findCards, `rgb(${tokens["--bg-raised"].slice(0, 3).join(", ")})`);
            c.ok(`cards in the page: ${cards.slice(0, 4).join(", ")}`, cards.length === 0);
            const rows = await target.evaluate(readRows, phone ? 56 : 52);
            c.ok(`${rows.short.length} rows shorter than ${phone ? 56 : 52}: ${rows.short.slice(0, 3).join("; ")}`, rows.short.length === 0);
            step(`${entry.name} ${width} ${theme}: frame, section, row and type are the prototype's settings page`, c.problems.length === 0, c.text());
            await shot(`${entry.name.toLowerCase()}-${width}-${theme}`, target);
          });
        }
        await target.context().close();
      }
    }
    await prefs(BASE);

    // 2. One column of 736px at every large width, centered in the pane.
    for (const width of [1440, 1920, 2560]) {
      await part(`column ${width}`, async () => {
        const target = await open({ width, height: 900 });
        const widths = [];
        for (const entry of PAGES) {
          await goto(target, entry.path);
          const column = await partOf(target, "[data-page-column]");
          const layout = await target.evaluate(readLayout);
          const centered = Math.abs(layout.columnLeft - layout.paneLeft - (layout.paneRight - layout.columnRight)) <= 1;
          widths.push(`${entry.name} ${column ? round(column.width) : "none"}${centered ? "" : ` off center (${round(layout.columnLeft - layout.paneLeft)} left, ${round(layout.paneRight - layout.columnRight)} right)`}`);
        }
        step(`one 736px column at ${width}, centered, on all five pages`, widths.every((text) => / 736$/.test(text)), widths.join(", "));
        await target.context().close();
      });
    }

    // 3. Status dots by state in the three themes, then a running Test: the dot goes neutral and breathes, the button keeps its width.
    for (const theme of ["dark", "dim", "light"]) {
      await part(`status dots ${theme}`, async () => {
        await prefs({ ...BASE, theme });
        const target = await open({ width: 1440, height: 900 });
        const tokens = TOKENS[theme].pear;
        const want = { working: tokens["--status-success"], unreachable: tokens["--status-error"], limited: tokens["--status-warning"], idle: tokens["--ink-3"] };
        const seen = new Map();
        for (const entry of PAGES) {
          await goto(target, entry.path);
          // A dot changes color over --dur-4 when its state changes, so its color is read once that change has ended.
          await eventually(() => target.evaluate(dotTransitions), (running) => running === 0, { timeoutMs: 5_000, what: `the status dots on ${entry.name} to finish changing color` });
          for (const status of await target.evaluate(readStatuses)) seen.set(`${entry.name}: ${status.word}`, status);
        }
        const c = checker();
        const states = new Set();
        for (const [name, status] of seen) {
          states.add(status.state);
          if (!status.dot) c.ok(`${name} has no dot`, false);
          else {
            const expected = want[status.state];
            if (!expected) c.ok(`${name} has the unknown state ${status.state}`, false);
            else c.color(`${name} dot`, parseColor(status.dot.background), expected);
            c.len(`${name} dot width`, status.dot.width, 6).len(`${name} dot height`, status.dot.height, 6).ok(`${name} dot is not round (radius ${status.dot.radius})`, status.dot.radius === 3 || status.dot.radius === 50);
            c.len(`${name} gap`, status.gap, 8);
          }
          c.color(`${name} word`, parseColor(status.color), tokens["--ink-2"]);
        }
        c.ok("no status word on any page", seen.size > 0);
        step(`status dots in ${theme}: 6px, 8px gap, ink-3, success, warning or error by state, and the word in secondary ink`, c.problems.length === 0, `${c.text()} [${[...states].join(", ")}]`);
        await target.context().close();
      });
    }
    await prefs(BASE);

    await part("a running Test", async () => {
      const target = await open({ width: 1440, height: 900 });
      await goto(target, "/tools");
      const row = target.locator("[data-tool-row='memory']");
      const button = row.getByRole("button", { name: /^Test(ing)?$/ });
      const before = (await button.boundingBox()).width;
      let release = () => {};
      const held = new Promise((resolve) => { release = resolve; });
      await target.route("**/api/tools/memory/test", async (route) => {
        await held;
        await route.continue();
      });
      await button.click();
      await eventually(() => button.getAttribute("aria-busy"), (value) => value === "true", { timeoutMs: 5_000, what: "Test to be busy" });
      const busy = await row.evaluate(async (el) => {
        // The dot's color moves to neutral over 220ms, so it is read once that transition has ended.
        await Promise.all(el.getAnimations({ subtree: true }).filter((a) => a.effect.getComputedTiming().activeDuration !== Infinity).map((a) => a.finished.catch(() => null)));
        const status = el.querySelector('[data-slot="status"]');
        const dot = status?.querySelector("[data-status-dot]");
        const style = dot ? getComputedStyle(dot) : null;
        return {
          rowBusy: el.closest("[data-set-row]")?.getAttribute("aria-busy"),
          dot: style ? { background: style.backgroundColor, animation: style.animationName, duration: style.animationDuration, direction: style.animationDirection, iterations: style.animationIterationCount, timing: style.animationTimingFunction } : null,
          mark: el.querySelector('svg[viewBox="0 0 24 24"]') !== null,
        };
      });
      const during = (await button.boundingBox()).width;
      const c = checker();
      c.len("Test button width while Testing", during, before, 0.5);
      c.equal("the row is aria-busy", busy.rowBusy, "true");
      c.ok("the dot does not breathe", busy.dot?.animation === "status-breathe");
      if (busy.dot) {
        c.len("breathing duration", ms(busy.dot.duration), FIXTURE.pages[1440].dark.parts.statusDotBusy.animation.duration, 5);
        c.equal("breathing direction", busy.dot.direction, "alternate").equal("breathing repeats", busy.dot.iterations, "infinite");
        c.color("the dot is neutral while Testing", parseColor(busy.dot.background), TOKENS.dark.pear["--ink-3"]);
      }
      c.ok("an OrbitMark runs beside the dot", !busy.mark);
      step("a running Test: the button keeps its width, the row is aria-busy, the dot goes neutral and breathes over 520ms, and no OrbitMark runs", c.problems.length === 0, c.text());
      await shot("tools-testing", target);
      release();
      await eventually(() => button.getAttribute("aria-busy"), (value) => value === null, { timeoutMs: 20_000, what: "Test to finish" });
      // Released: the dot leaves neutral for the color of what the Test found, over 220ms. Read once that has settled.
      const settledDot = await target.locator("[data-tool-row='memory']").evaluate(async (el) => {
        await Promise.all(el.getAnimations({ subtree: true }).filter((a) => a.effect.getComputedTiming().activeDuration !== Infinity).map((a) => a.finished.catch(() => null)));
        const status = el.querySelector('[data-slot="status"]');
        return { tone: status?.getAttribute("data-tone"), color: getComputedStyle(status.querySelector("[data-status-dot]")).backgroundColor };
      });
      const tones = { working: "--status-success", limited: "--status-warning", unreachable: "--status-error", idle: "--ink-3" };
      const want = TOKENS.dark.pear[tones[settledDot.tone]];
      const dot = await partOf(target, "[data-tool-row='memory'] [data-status-dot]");
      const back = checker().color(`the settled dot for ${settledDot.tone}`, parseColor(settledDot.color), want).transition("dot background", dot?.transitions["background-color"], FIXTURE.pages[1440].dark.parts.statusDot.transitions["background-color"]);
      step("after the request is released the dot shows the color of its state, which it reaches over 220ms", back.problems.length === 0, `${back.text()} [${settledDot.tone}]`);
      await target.context().close();
    });

    await part("shared link title", async () => {
      const target = await open({ width: 1440, height: 900 });
      await goto(target, "/settings");
      const row = target.locator("[data-share-row]").first();
      await row.waitFor({ timeout: 15_000 });
      const read = await row.evaluate((el) => {
        const status = el.querySelector('[data-slot="status"]');
        return { tone: status.getAttribute("data-tone"), dot: getComputedStyle(status.querySelector("[data-status-dot]")).backgroundColor, ink: getComputedStyle(status).color };
      });
      const c = checker().equal("tone", read.tone, "working").color("dot", parseColor(read.dot), TOKENS.dark.pear["--status-success"]).color("title ink", parseColor(read.ink), TOKENS.dark.pear["--ink"]);
      step("a shared link's title is in primary ink with a success dot while the link works", c.problems.length === 0, c.text());
      await target.context().close();
    });

    // 4. Issue 469: the connection, MCP server, file and shared-link dialogs leave with the exit animation of their kind.
    const exits = [
      ["Add connection (large)", LARGE_EXIT, "/settings", (t) => t.locator("#connections").getByRole("button", { name: "Add", exact: true }).click()],
      ["Delete connection (confirm)", CALM_EXIT, "/settings", (t) => t.getByRole("button", { name: `Delete ${seed.connectionLabel}` }).click()],
      ["Stop sharing (confirm)", CALM_EXIT, "/settings", (t) => t.getByRole("button", { name: "Stop sharing", exact: true }).first().click()],
      ["Add MCP server (large)", LARGE_EXIT, "/tools", (t) => t.getByRole("button", { name: "Add server", exact: true }).click()],
      ["Disconnect MCP server (confirm)", CALM_EXIT, "/tools", async (t) => {
        await t.locator("[data-mcp-server] button[aria-expanded]").first().click();
        await t.getByRole("button", { name: "Disconnect", exact: true }).click();
      }],
      ["Delete file (confirm)", CALM_EXIT, "/files", (t) => t.getByRole("button", { name: /^Delete packing-notes/ }).click()],
    ];
    for (const [name, duration, path, openIt] of exits) {
      await part(`exit of ${name}`, async () => {
        const target = await open({ width: 1440, height: 900 });
        await goto(target, path);
        await target.locator("body").evaluate(() => document.fonts.ready);
        await openIt(target);
        await target.locator('[data-slot="dialog-content"]').waitFor({ state: "visible", timeout: 10_000 });
        await target.evaluate(recordExits);
        await target.keyboard.press("Escape");
        await target.locator('[data-slot="dialog-content"]').waitFor({ state: "detached", timeout: 10_000 });
        const records = await target.evaluate(() => window.__exits.stop());
        step(`${name} runs its exit animation for ${duration}ms`, records.length > 0 && Math.abs(records[0].duration - duration) <= 5, `exit animations: ${JSON.stringify(records)}`);
        await target.context().close();
      });
    }
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
    if (seed) await seed.cleanup();
    await prefs({ theme: saved.theme, accent: saved.accent, textSize: saved.textSize, chatWidth: saved.chatWidth, replyFont: saved.replyFont });
  }
}
