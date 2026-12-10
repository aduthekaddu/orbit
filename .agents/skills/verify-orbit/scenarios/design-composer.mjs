import { readFileSync } from "node:fs";
import { eventually } from "../../../../src/lib/eventually.mjs";
import { parseColor, parseEasing, parseShadow } from "../../../../scripts/parity/color.mjs";
import { auditFloating } from "../../../../scripts/parity/audit.mjs";

// Stage 28: the composer against the core prototype's composer.css, its menus (#menu-model, #menu-tools) and the lift in
// empty.css, as scripts/parity/extract-prototype.mjs read them into data/prototype-core.json (`composer`). Lengths are
// compared within 0.5px, colors within 1 of 255, durations within 5ms and curves within 0.001. Then the composer at
// every window and text size, with five lines typed and two chips, and a pass at 375 by 420, the height a phone keeps
// above its keyboard.

const FIXTURE = JSON.parse(readFileSync(new URL("../data/prototype-core.json", import.meta.url), "utf8"));
const P = FIXTURE.composer;
const TOKENS = FIXTURE.tokens.dark.pear;
const BASE = { theme: "dark", accent: "pear", textSize: "md", chatWidth: "normal", replyFont: "sans" };
const WIDTHS = [320, 375, 390, 480, 768, 1024, 1440, 1920, 2560];
const HEIGHTS = [375, 812];
const CSS_EASE = { kind: "cubic-bezier", points: [0.25, 0.1, 0.25, 1] };
const CURVES = ["--ease-out", "--ease-out-strong", "--ease-move", "--ease-standard", "--ease-pop"].map((name) => TOKENS[name]);
const MARKDOWN = "[qa:markdown] Write a deploy guide for Orbit.";
const LAST_WORDS = "only a guess about the future";
const FIVE_LINES = ["A question that runs to five lines,", "with https://example.com/a/very/long/path/that/keeps/going/and/going/without/any/space/at/all", "and Pneumonoultramicroscopicsilicovolcanoconiosisandmorelettersthatneverbreak", "so the thread above it", "still shows four lines."].join("\n");
const FILES = [
  { name: "budget-2026.csv", mimeType: "text/csv", buffer: Buffer.from("month,amount\nJan,200\nFeb,200\n") },
  // A long name, and a PDF the mock's reasoning model cannot read, so its chip shows a long reason with Choose model.
  { name: "a-very-long-file-name-that-keeps-going-past-the-chip-width-quarterly-report-final-v2.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n") },
];

const round = (value) => Math.round(value * 100) / 100;
const sameEasing = (a, b) => a.kind === b.kind && a.points.length === b.points.length && a.points.every((point, i) => Math.abs(point - b.points[i]) <= 0.001);
const isCurve = (easing) => CURVES.some((curve) => sameEasing(easing, curve));
const closeColor = (a, b) => a.slice(0, 3).every((channel, i) => Math.abs(channel - b[i]) <= 1) && Math.abs(a[3] - b[3]) <= 0.005;

function checker() {
  const problems = [];
  const self = {
    problems,
    len(what, got, want, tolerance = 0.5) {
      if (!(Math.abs(got - want) <= tolerance)) problems.push(`${what} ${round(got)}, prototype ${round(want)}`);
      return self;
    },
    lens(what, got, want) {
      if (!got || got.some((value, i) => !(Math.abs(value - want[i]) <= 0.5))) problems.push(`${what} ${(got ?? []).map(round).join("/")}, prototype ${want.map(round).join("/")}`);
      return self;
    },
    color(what, got, want) {
      if (!got || !closeColor(got, want)) problems.push(`${what} ${got ? got.join(",") : "none"}, prototype ${want.join(",")}`);
      return self;
    },
    // A ring drawn as one inset shadow: its width and color.
    ring(what, got, want) {
      const ring = (got ?? []).find((layer) => layer.inset && layer.blur === 0 && layer.x === 0);
      const goal = want.find((layer) => layer.inset);
      if (!ring) problems.push(`${what}: no inset ring, prototype ${goal.spread || goal.y}px`);
      else {
        if (Math.abs((ring.spread || ring.y) - (goal.spread || goal.y)) > 0.05 || ring.y !== goal.y) problems.push(`${what} ${ring.spread}px at y ${ring.y}, prototype ${goal.spread}px at y ${goal.y}`);
        self.color(`${what} color`, ring.color, goal.color);
      }
      return self;
    },
    equal(what, got, want) {
      if (got !== want) problems.push(`${what} ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
      return self;
    },
    ok(what, condition) {
      if (!condition) problems.push(what);
      return self;
    },
    ms(what, got, want) {
      if (!(Math.abs(got - want) <= 5)) problems.push(`${what} ${got}ms, prototype ${want}ms`);
      return self;
    },
    // A transition on `property`: the prototype's duration, and its curve, or any curve token where it runs on `ease`.
    transition(what, got, want) {
      if (!got) problems.push(`${what}: no transition, prototype ${want.duration}ms`);
      else {
        self.ms(what, got.duration, want.duration);
        if (sameEasing(want.easing, CSS_EASE) ? !isCurve(got.easing) : !sameEasing(got.easing, want.easing)) problems.push(`${what} on ${JSON.stringify(got.easing.points)}, prototype ${JSON.stringify(want.easing.points)}`);
      }
      return self;
    },
    text() {
      return problems.join("; ");
    },
  };
  return self;
}

// Runs in the page: the computed style a check compares, for an element or a pseudo-element.
function styleIn(el, pseudo) {
  const style = getComputedStyle(el, pseudo ?? null);
  const rect = el.getBoundingClientRect();
  const px = (value) => parseFloat(value) || 0;
  return {
    width: pseudo ? px(style.width) : rect.width,
    height: pseudo ? px(style.height) : rect.height,
    left: rect.left,
    right: rect.right,
    top: rect.top,
    bottom: rect.bottom,
    minHeight: px(style.minHeight),
    maxHeight: px(style.maxHeight),
    radius: px(style.borderTopLeftRadius),
    borders: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].map(px),
    padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(px),
    margin: [style.marginTop, style.marginRight, style.marginBottom, style.marginLeft].map(px),
    gap: px(style.columnGap),
    fontSize: px(style.fontSize),
    lineHeight: px(style.lineHeight),
    fontWeight: Number(style.fontWeight),
    fontFamily: style.fontFamily,
    color: style.color,
    caretColor: style.caretColor,
    background: style.backgroundColor,
    boxShadow: style.boxShadow,
    decorationColor: style.textDecorationColor,
    decorationLine: style.textDecorationLine,
    whiteSpace: style.whiteSpace,
    textOverflow: style.textOverflow,
    cursor: style.cursor,
    scrollPaddingBottom: px(style.scrollPaddingBottom),
    transition: { property: style.transitionProperty, duration: style.transitionDuration, easing: style.transitionTimingFunction },
    text: (el.innerText ?? "").trim(),
    visible: el.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
  };
}

function normalize(raw) {
  if (!raw) return null;
  const list = (value) => value.split(/,\s*(?![^(]*\))/);
  const ms = (value) => (value.endsWith("ms") ? parseFloat(value) : parseFloat(value) * 1000);
  const properties = list(raw.transition.property);
  const durations = list(raw.transition.duration);
  const easings = list(raw.transition.easing);
  const transitions = Object.fromEntries(properties.map((property, i) => [property, { duration: ms(durations[i % durations.length]), easing: parseEasing(easings[i % easings.length]) }]));
  const color = (value) => (value ? parseColor(value) : null);
  return { ...raw, color: color(raw.color), caretColor: color(raw.caretColor), background: color(raw.background), decorationColor: color(raw.decorationColor), boxShadow: parseShadow(raw.boxShadow), transitions };
}

async function read(locator, pseudo) {
  if ((await locator.count()) === 0) return null;
  return normalize(await locator.first().evaluate(styleIn, pseudo));
}

// Runs in the page: the composer's parts, found by what a person sees and the hooks the end-to-end tests use. Each part
// gets a data-design-probe name, so the scenario reads it through a locator.
function markComposer() {
  for (const el of document.querySelectorAll("[data-design-probe]")) el.removeAttribute("data-design-probe");
  const input = document.querySelector("[data-chat-composer]");
  const form = input?.closest("form");
  if (!form) return null;
  const mark = (el, name) => {
    if (el) el.setAttribute("data-design-probe", `${el.getAttribute("data-design-probe") ?? ""} ${name}`.trim());
    return Boolean(el);
  };
  mark(form, "form");
  mark(input, "input");
  const attach = form.querySelector('[aria-label="Attach files"]');
  mark(attach, "attach");
  mark(attach?.querySelector("svg"), "attach-icon");
  const tools = form.querySelector("[data-tools-trigger]");
  mark(tools, "tools");
  const model = form.querySelector("[data-model-chip]");
  mark(model, "model");
  mark(model?.querySelector("svg"), "model-caret");
  const send = form.querySelector('button[aria-label="Send"], button[aria-label="Stop"]');
  mark(send, "send");
  mark(send?.querySelector("svg, span"), "send-icon");
  const remove = form.querySelector('button[aria-label^="Remove "]');
  const chip = remove?.closest("li");
  if (chip) {
    mark(chip, "chip");
    mark(chip.parentElement, "chips");
    const tile = chip.firstElementChild;
    mark(tile, "badge");
    // The chip holds its tile, then the name over the meta line, then its buttons.
    const text = [...chip.children].find((el) => el !== tile && el.tagName !== "BUTTON" && el.children.length >= 2);
    mark(text?.children[0], "name");
    mark(text?.children[1], "meta");
    mark(remove, "remove");
    mark(remove.querySelector("svg"), "remove-icon");
  }
  const notice = form.querySelector('[role="alert"]');
  mark(notice, "notice");
  mark(notice?.querySelector("svg"), "notice-icon");
  // The row the controls sit in: the nearest box around Attach and Send.
  let bar = attach?.parentElement;
  while (bar && send && !bar.contains(send)) bar = bar.parentElement;
  mark(bar, "bar");
  return true;
}

// Runs in the page: the scroller the messages live in.
function scrollerOf() {
  for (let node = document.querySelector("[data-message-id]")?.parentElement; node; node = node.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) {
      node.setAttribute("data-design-scroller", "");
      return true;
    }
  }
  return false;
}

// Runs in the page: what the size sweep checks for the composer at one window and text size.
function auditComposer({ touch, fourLines = true }) {
  const problems = [];
  const form = document.querySelector("[data-chat-composer]")?.closest("form");
  if (!form) return ["no composer"];
  if (document.documentElement.scrollWidth > innerWidth + 0.5) problems.push(`the page scrolls sideways (${document.documentElement.scrollWidth} in ${innerWidth})`);
  const box = form.getBoundingClientRect();
  if (box.left < -0.5 || box.right > innerWidth + 0.5) problems.push(`the composer runs past the window (${Math.round(box.left)} to ${Math.round(box.right)})`);
  if (box.bottom > innerHeight + 0.5) problems.push(`the composer runs below the window (${Math.round(box.bottom)} in ${innerHeight})`);
  const header = document.querySelector('[data-slot="chat-header"], header');
  const headerBottom = header && header.checkVisibility() ? header.getBoundingClientRect().bottom : 0;
  if (box.top < headerBottom - 0.5) problems.push(`the composer runs under the header (${Math.round(box.top)} above ${Math.round(headerBottom)})`);
  if (form.scrollWidth > form.clientWidth + 1) problems.push(`the composer scrolls sideways (${form.scrollWidth} in ${form.clientWidth})`);
  const name = (node) => `"${(node.getAttribute("aria-label") || node.textContent || "").trim().slice(0, 24)}"`;
  const buttons = [...form.querySelectorAll("button")].filter((button) => button.checkVisibility() && button.getClientRects().length > 0);
  const clipsText = (button) => {
    const edge = button.getBoundingClientRect();
    const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim() || !node.parentElement.checkVisibility()) continue;
      if ([...button.querySelectorAll("*"), button].some((el) => el.contains(node) && getComputedStyle(el).textOverflow === "ellipsis")) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const text = range.getBoundingClientRect();
      if (text.left < edge.left - 1 || text.right > edge.right + 1) return `${Math.round(text.width)} in ${Math.round(edge.width)}`;
    }
    return null;
  };
  for (const button of buttons) {
    const b = button.getBoundingClientRect();
    const clipped = clipsText(button);
    if (clipped) problems.push(`${name(button)} clips its text (${clipped})`);
    if (b.left < box.left - 0.5 || b.right > box.right + 0.5) problems.push(`${name(button)} runs out of the composer (${Math.round(b.left)} to ${Math.round(b.right)}, composer ${Math.round(box.left)} to ${Math.round(box.right)})`);
    if (touch) {
      const after = getComputedStyle(button, "::after");
      const reach = Math.min(Math.max(b.width, parseFloat(after.width) || 0), Math.max(b.height, parseFloat(after.height) || 0));
      if (reach < 39.5) problems.push(`${name(button)} reaches ${Math.round(reach)}px on touch`);
      // The bottom row's controls are drawn at 40px; a chip's small buttons reach 40px through their hit area.
      if (!button.closest("li") && (b.width < 39.5 || b.height < 39.5)) problems.push(`${name(button)} is drawn ${Math.round(b.width)} by ${Math.round(b.height)} on touch`);
    }
  }
  for (let i = 0; i < buttons.length; i++) {
    for (let j = i + 1; j < buttons.length; j++) {
      const [p, q] = [buttons[i].getBoundingClientRect(), buttons[j].getBoundingClientRect()];
      const x = Math.min(p.right, q.right) - Math.max(p.left, q.left);
      const y = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
      if (x > 1 && y > 1) problems.push(`${name(buttons[i])} overlaps ${name(buttons[j])}`);
    }
  }
  // Chip names end in an ellipsis on one line; a chip never runs past the composer.
  for (const chip of form.querySelectorAll("li")) {
    const c = chip.getBoundingClientRect();
    if (c.right > box.right + 0.5 || c.left < box.left - 0.5) problems.push(`a chip runs out of the composer (${Math.round(c.left)} to ${Math.round(c.right)})`);
  }
  // At least four reply lines stay visible above the composer.
  const scroller = (() => {
    for (let node = document.querySelector("[data-message-id]")?.parentElement; node; node = node.parentElement) if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node;
    return null;
  })();
  if (scroller && fourLines) {
    const top = Math.max(scroller.getBoundingClientRect().top, headerBottom);
    const line = parseFloat(getComputedStyle(document.querySelector(".font-reply") ?? document.body).lineHeight) || 26;
    if (box.top - top < 4 * line - 0.5) problems.push(`only ${Math.round(box.top - top)}px of thread above the composer, under four lines of ${line}px`);
  }
  return problems;
}

export default async function designComposer({ page, origin, mockUrl, step, shot }) {
  if (!mockUrl) throw new Error("design-composer needs launch --mock");
  const browser = page.context().browser();
  const prefs = (data) => page.request.patch(`${origin}/api/preferences`, { data });
  const saved = await (await page.request.get(`${origin}/api/preferences`)).json();
  // The mock's reasoning model takes effort levels, so the model control reads model · Effort.
  const savedModel = await (await page.request.get(`${origin}/api/preferences/model`)).json();
  const contexts = [];
  const chats = [];
  let storageState = null;
  // DESIGN_COMPOSER_THROTTLE=6 slows every window's CPU that many times, as a slow CI runner does.
  const throttle = Number(process.env.DESIGN_COMPOSER_THROTTLE ?? 0);
  const slow = async (target) => {
    if (throttle > 1) await (await target.context().newCDPSession(target)).send("Emulation.setCPUThrottlingRate", { rate: throttle });
    return target;
  };
  const open = async (options = {}) => {
    const context = await browser.newContext({ storageState, viewport: { width: 1440, height: 900 }, ...options });
    contexts.push(context);
    return slow(await context.newPage());
  };
  // DESIGN_COMPOSER_ONLY=bar,chips runs only the named parts, for a quick look while restyling.
  const only = process.env.DESIGN_COMPOSER_ONLY?.split(",").map((name) => name.trim());
  const part = async (name, run) => {
    if (only && !only.includes(name)) return;
    try {
      await prefs(BASE);
      await run();
    } catch (error) {
      step(`${name}: the check could not finish`, false, String(error.message).split("\n")[0]);
    }
  };
  // Two frames, so a transition that a hover or a click starts exists, then every finite animation to its end.
  const settle = (target) =>
    target.evaluate(async () => {
      for (let pass = 0; pass < 3; pass += 1) {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const finite = document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getComputedTiming().activeDuration !== Infinity);
        if (finite.length === 0) break;
        await Promise.all(finite.map((a) => a.finished.catch(() => null)));
      }
      await document.fonts.ready;
    });
  const quiet = async (target) => {
    await target.mouse.move(1, 1);
    await target.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : null));
    await settle(target);
  };
  const newChat = async () => {
    const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
    chats.push(id);
    return id;
  };
  const composerOf = (target) => target.locator("[data-chat-composer]");
  const ready = async (target) => {
    const composer = composerOf(target);
    await composer.waitFor({ timeout: 30_000 });
    await eventually(() => composer.isEnabled(), Boolean, { timeoutMs: 15_000, what: "the composer to accept input" });
    // The model chip reads its levels once the list loads; Tools mounts with the chat's tools.
    await target.locator("[data-model-chip]").first().waitFor({ timeout: 15_000 });
    await target.evaluate(() => document.fonts.ready);
  };
  const send = async (target, text) => {
    const before = await target.locator('[data-message-role="assistant"]').count();
    await ready(target);
    await composerOf(target).fill(text);
    await composerOf(target).press("Enter");
    await target.waitForFunction((count) => document.querySelectorAll('[data-message-role="assistant"]').length > count, before, { timeout: 30_000 });
    await target.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden", timeout: 60_000 });
  };
  const probe = (target, name) => target.locator(`[data-design-probe~="${name}"]`);
  const mark = async (target) => {
    const found = await target.evaluate(markComposer);
    if (!found) throw new Error("no composer form on the page");
  };
  const goto = async (target, path) => {
    await target.goto(`${origin}${path}`);
    await ready(target);
    await quiet(target);
    await mark(target);
  };
  const attach = async (target, files) => {
    const before = await target.locator('form button[aria-label^="Remove "]').count();
    const choosing = target.waitForEvent("filechooser");
    await target.getByRole("button", { name: "Attach files", exact: true }).click();
    await (await choosing).setFiles(files);
    await eventually(() => target.locator('form button[aria-label^="Remove "]').count(), (count) => count >= before + files.length, { timeoutMs: 15_000, what: "the chips to show" });
    await eventually(() => target.evaluate(() => !document.querySelector("form li .shimmer")), Boolean, { timeoutMs: 15_000, what: "the uploads to finish" });
  };
  // Takes the staged files off the draft, so none stays staged when the window closes.
  const clearChips = async (target) => {
    for (const remove of await target.locator('form button[aria-label^="Remove "]').all().then((all) => all.reverse())) await remove.evaluate((el) => el.click());
    await eventually(() => target.locator('form button[aria-label^="Remove "]').count(), (count) => count === 0, { timeoutMs: 10_000, what: "the chips to go" });
  };

  try {
    await prefs(BASE);
    if (!savedModel.connectionId) throw new Error("no default model to start from");
    const chose = await page.request.put(`${origin}/api/preferences/model`, { data: { connectionId: savedModel.connectionId, model: "mock-reasoner", effort: "medium" } });
    if (!chose.ok()) throw new Error(`could not choose mock-reasoner: ${chose.status()}`);
    await page.setViewportSize({ width: 1440, height: 900 });
    storageState = await page.context().storageState();
    // One chat with a long reply, and two more so an empty chat lists three recent chats.
    const id = await newChat();
    await page.goto(`${origin}/c/${id}`);
    await send(page, MARKDOWN);
    await page.getByText(LAST_WORDS).first().waitFor({ timeout: 60_000 });
    await newChat();
    await newChat();
    const chatPath = `/c/${id}`;
    const tab = await open();
    await goto(tab, chatPath);

    // 1. The surface and the field.
    await part("surface", async () => {
      const c = checker();
      await quiet(tab);
      await mark(tab);
      const form = await read(probe(tab, "form"));
      c.len("composer radius", form.radius, P.composer.radius).lens("composer padding", form.padding, P.composer.padding).color("composer fill", form.background, P.composer.background).ring("composer ring", form.boxShadow, P.composer.boxShadow).lens("composer border", form.borders, [0, 0, 0, 0]).equal("composer cursor", form.cursor, "text");
      c.transition("composer ring transition", form.transitions["box-shadow"], P.composer.transitions["box-shadow"]);
      const input = await read(probe(tab, "input"));
      const placeholder = await read(probe(tab, "input"), "::placeholder");
      c.len("field size", input.fontSize, P.input.fontSize).len("field line height", input.lineHeight, P.input.lineHeight).equal("field weight", input.fontWeight, P.input.fontWeight).color("field ink", input.color, P.input.color).color("field caret", input.caretColor, P.input.caretColor).lens("field padding", input.padding, P.input.padding).color("placeholder ink", placeholder.color, P.placeholder.color);
      for (const height of [900, 560, 420]) {
        await tab.setViewportSize({ width: 1440, height });
        c.len(`field max height at 1440x${height}`, (await read(probe(tab, "input"))).maxHeight, P.inputMax[height]);
      }
      await tab.setViewportSize({ width: 1440, height: 900 });
      await probe(tab, "input").click();
      await settle(tab);
      c.ring("focused ring", (await read(probe(tab, "form"))).boxShadow, P.focused.boxShadow);
      await quiet(tab);
      step(`surface: radius ${P.composer.radius}, padding ${P.composer.padding[0]}, the raised fill and a 1px ring that turns --line-focus on focus over 80ms; the field in 15.5/24 with the accent caret and 8 lines at most`, c.problems.length === 0, c.text());
    });

    // 2. The dock: outside the scroller, 20px above the pane's bottom, as wide as the column, and --dock-h published.
    await part("dock", async () => {
      const c = checker();
      await quiet(tab);
      await mark(tab);
      await tab.evaluate(scrollerOf);
      const placed = await tab.evaluate(() => {
        const form = document.querySelector('[data-design-probe~="form"]');
        const scroller = document.querySelector("[data-design-scroller]");
        const thread = document.querySelector(".thread");
        const dockH = parseFloat(getComputedStyle(form).getPropertyValue("--dock-h"));
        return {
          inside: scroller.contains(form),
          gap: scroller.getBoundingClientRect().bottom - form.getBoundingClientRect().bottom,
          width: form.getBoundingClientRect().width,
          height: form.getBoundingClientRect().height,
          dockH,
          threadEnd: parseFloat(getComputedStyle(thread).paddingBottom),
          scrollPadding: parseFloat(getComputedStyle(scroller).scrollPaddingBottom),
          fade: form.closest(".dock-layer") ? getComputedStyle(form.closest(".dock-layer")).backgroundImage : "none",
        };
      });
      c.ok("the composer sits inside the thread's scroller, not in a dock over it", !placed.inside).len("dock gap to the pane's bottom", placed.gap, P.dock.bottom).len("dock column width", placed.width, P.column.width);
      c.ok(`--dock-h is not published (${placed.dockH})`, Number.isFinite(placed.dockH)).len("--dock-h (composer height + gap)", placed.dockH, placed.height + P.dock.bottom, 1);
      c.len("thread end padding (dock + 32)", placed.threadEnd, placed.dockH + 32, 1).len("scroll padding (dock + 8)", placed.scrollPadding, placed.dockH + 8, 1).ok(`the thread does not fade where the composer begins (${placed.fade})`, /gradient/.test(placed.fade));
      // Typing more lines grows the composer upward and --dock-h follows.
      await composerOf(tab).fill("one\ntwo\nthree\nfour");
      await settle(tab);
      const grown = await tab.evaluate(() => {
        const form = document.querySelector('[data-design-probe~="form"]');
        return { height: form.getBoundingClientRect().height, dockH: parseFloat(getComputedStyle(form).getPropertyValue("--dock-h")) };
      });
      c.len("--dock-h after the field grows", grown.dockH, grown.height + P.dock.bottom, 1);
      await composerOf(tab).fill("");
      await quiet(tab);
      step(`dock: the composer sits outside the scroller ${P.dock.bottom}px above the pane's bottom, ${P.column.width}px wide, and publishes --dock-h for the thread's end padding, scroll padding and fade`, c.problems.length === 0, c.text());
    });

    // 3. The bottom row: Attach and Tools with words, the quiet model control and Send.
    await part("bar", async () => {
      const c = checker();
      await quiet(tab);
      await mark(tab);
      const form = await read(probe(tab, "form"));
      const input = await read(probe(tab, "input"));
      const attachButton = await read(probe(tab, "attach"));
      const tools = await read(probe(tab, "tools"));
      const model = await read(probe(tab, "model"));
      const sendButton = await read(probe(tab, "send"));
      c.ok("no Attach control", attachButton).ok("no Tools control", tools).ok("no model control", model).ok("no Send", sendButton);
      if (attachButton && tools && model && sendButton) {
        c.len("bar under the text", attachButton.top - input.bottom, P.bar.margin[0]).len("Attach's fill hangs into the padding", attachButton.left - form.left, P.composer.padding[3] + P.bar.margin[3]);
        c.len("Attach height", attachButton.height, P.button.height).lens("Attach padding", attachButton.padding, P.button.padding).len("Attach radius", attachButton.radius, P.button.radius).len("Attach gap", attachButton.gap, P.button.gap).color("Attach ink", attachButton.color, P.button.color).len("Attach size", attachButton.fontSize, P.button.fontSize).len("Attach line height", attachButton.lineHeight, P.button.lineHeight).equal("Attach weight", attachButton.fontWeight, P.button.fontWeight);
        c.equal("Attach shows", attachButton.text, "Attach").ok(`Tools shows "${tools.text}"`, /^Tools/.test(tools.text)).len("Tools height", tools.height, P.button.height).lens("Tools padding", tools.padding, P.button.padding);
        c.len("Attach icon", (await read(probe(tab, "attach-icon")))?.width ?? 0, P.buttonIcon.width);
        c.len("Attach to Tools", tools.left - attachButton.right, P.left.gap).len("model to Send", sendButton.left - model.right, P.right.gap);
        c.lens("model padding", model.padding, P.model.padding).len("model height", model.height, P.button.height).ok("the model control is mono", !/Commit Mono/i.test(model.fontFamily)).lens("model border", model.borders, [0, 0, 0, 0]).color("model ink", model.color, P.model.color).ok(`the model control reads "${model.text}", not "model · Effort"`, /^\S.* · \S+$/.test(model.text));
        const caret = await read(probe(tab, "model-caret"));
        c.ok("no caret on the model control", caret);
        if (caret) c.len("model caret", caret.width, P.modelCaret.width).color("model caret ink", caret.color, P.modelCaret.color);
        c.len("Send size", sendButton.width, P.send.width).len("Send height", sendButton.height, P.send.height).len("Send radius", sendButton.radius, P.send.radius);
        c.color("empty Send fill", sendButton.background, P.sendDisabled.background).color("empty Send ink", sendButton.color, P.sendDisabled.color);
        c.transition("Send fill transition", sendButton.transitions["background-color"], P.send.transitions["background-color"]);
      }
      await composerOf(tab).fill("A question");
      await eventually(() => probe(tab, "send").isEnabled(), Boolean, { timeoutMs: 5_000, what: "Send to turn on" });
      await tab.mouse.move(1, 1);
      await settle(tab);
      const live = await read(probe(tab, "send"));
      c.color("Send fill", live.background, P.send.background).color("Send ink", live.color, P.send.color).len("Send icon", (await read(probe(tab, "send-icon")))?.width ?? 0, P.sendIcon.width);
      await probe(tab, "attach").hover();
      await settle(tab);
      const hovered = await read(probe(tab, "attach"));
      c.color("Attach hover fill", hovered.background, P.buttonHover.background).color("Attach hover ink", hovered.color, P.buttonHover.color);
      await probe(tab, "tools").click();
      await tab.locator('[data-tools-sheet="popover"]').waitFor();
      await tab.mouse.move(1, 1);
      await settle(tab);
      c.color("Tools open fill", (await read(probe(tab, "tools"))).background, P.buttonOpen.background);
      await tab.keyboard.press("Escape");
      await tab.locator('[data-tools-sheet="popover"]').waitFor({ state: "hidden" });
      await composerOf(tab).fill("");
      const found = await tab.evaluate(() => {
        const form = document.querySelector('[data-design-probe~="form"]');
        return {
          attach: document.querySelectorAll('[aria-label="Attach files"]').length,
          header: document.querySelectorAll('header [aria-label="Attach files"], [data-slot="chat-header"] [aria-label="Attach files"]').length,
          mono: [...form.querySelectorAll("*")].filter((el) => el.checkVisibility() && /Commit Mono/i.test(getComputedStyle(el).fontFamily) && el.textContent.trim()).length,
          round: [...form.querySelectorAll("button")].filter((el) => el.checkVisibility() && parseFloat(getComputedStyle(el).borderTopLeftRadius) >= el.getBoundingClientRect().height / 2 - 0.5).map((el) => el.getAttribute("aria-label")),
        };
      });
      c.equal("Attach files controls on the page", found.attach, 1).equal("Attach files in the header", found.header, 0).equal("mono text in the composer", found.mono, 0).equal("round buttons in the composer", found.round.join(","), "");
      await quiet(tab);
      step("bar: Attach and Tools as an icon and a word, a quiet model control reading model · Effort, a 32px square Send in the accent, disabled on --fill-disabled; 10px under the text with the first fill hanging 8px into the padding", c.problems.length === 0, c.text());
      await shot("bar-1440-dark", tab);
    });

    // 4. Stop while a reply runs.
    await part("stop", async () => {
      const c = checker();
      const running = await open();
      await goto(running, `/c/${await newChat()}`);
      await composerOf(running).fill("[qa:slow] Count slowly.");
      await composerOf(running).press("Enter");
      const stop = running.getByRole("button", { name: "Stop", exact: true });
      await stop.waitFor({ timeout: 15_000 });
      await running.mouse.move(1, 1);
      await settle(running);
      await mark(running);
      const button = await read(probe(running, "send"));
      const square = await read(probe(running, "send-icon"));
      c.color("Stop fill", button.background, P.stop.background).color("Stop ink", button.color, P.stop.color).len("Stop size", button.width, P.send.width).len("Stop radius", button.radius, P.send.radius);
      c.ok("Stop holds no 10px square", square);
      if (square) c.len("Stop square", square.width, P.stopSquare.width).len("Stop square radius", square.radius, P.stopSquare.radius);
      await shot("stop-1440-dark", running);
      await stop.click();
      await stop.waitFor({ state: "hidden", timeout: 15_000 });
      await running.close();
      step("stop: while a reply runs Send is Stop, an ink square with a 10px square in --ink-on-ink", c.problems.length === 0, c.text());
    });

    // 5. Chips: two files, one with a long name.
    await part("chips", async () => {
      const c = checker();
      const chipping = await open();
      await goto(chipping, `/c/${await newChat()}`);
      // Records the first animation a new chip plays.
      await chipping.evaluate(() => {
        window.__chipIn = null;
        new MutationObserver((records) => {
          for (const record of records) {
            for (const node of record.addedNodes) {
              const li = node instanceof HTMLElement ? (node.matches("li") ? node : node.querySelector?.("li")) : null;
              const animation = li?.getAnimations().find((a) => a.animationName);
              if (animation && !window.__chipIn) {
                const [from] = animation.effect.getKeyframes();
                window.__chipIn = { duration: animation.effect.getComputedTiming().duration, easing: getComputedStyle(li).animationTimingFunction, opacity: Number(from.opacity), scale: from.scale ?? from.transform ?? null };
              }
            }
          }
        }).observe(document.querySelector("[data-chat-composer]").closest("form"), { childList: true, subtree: true });
      });
      await attach(chipping, FILES);
      await chipping.mouse.move(1, 1);
      await settle(chipping);
      await mark(chipping);
      const chip = await read(probe(chipping, "chip"));
      const chips = await read(probe(chipping, "chips"));
      const badge = await read(probe(chipping, "badge"));
      const name = await read(probe(chipping, "name"));
      const meta = await read(probe(chipping, "meta"));
      const remove = await read(probe(chipping, "remove"));
      const input = await read(probe(chipping, "input"));
      c.len("chip height", chip.height, P.chip.height).len("chip radius", chip.radius, P.chip.radius).lens("chip padding", chip.padding, P.chip.padding).len("chip gap", chip.gap, P.chip.gap).color("chip fill", chip.background, P.chip.background).ring("chip ring", chip.boxShadow, P.chip.boxShadow).lens("chip border", chip.borders, [0, 0, 0, 0]);
      c.len("chips gap", chips.gap, P.files.gap).len("chips to the text", input.top - chips.bottom, P.files.margin[2]);
      c.len("badge size", badge.width, P.badge.width).len("badge radius", badge.radius, P.badge.radius).color("badge fill", badge.background, P.badge.background);
      c.len("name size", name.fontSize, P.name.fontSize).equal("name weight", name.fontWeight, P.name.fontWeight).color("name ink", name.color, P.name.color).equal("name wraps", name.whiteSpace, "nowrap").equal("name ends in an ellipsis", name.textOverflow, "ellipsis");
      c.len("meta size", meta.fontSize, P.meta.fontSize).len("meta line height", meta.lineHeight, P.meta.lineHeight).color("meta ink", meta.color, P.meta.color);
      c.len("remove size", remove.width, P.remove.width).len("remove radius", remove.radius, P.remove.radius).color("remove ink", remove.color, P.remove.color).len("remove icon", (await read(probe(chipping, "remove-icon")))?.width ?? 0, P.removeIcon.width);
      const arrived = await chipping.evaluate(() => window.__chipIn);
      c.ok("a chip arrives with no animation", arrived);
      if (arrived) c.ms("chip arrival", arrived.duration, P.chipIn.duration).equal("chip arrives from opacity", arrived.opacity, P.chipIn.fromOpacity).ok(`chip arrives from ${arrived.scale}`, String(arrived.scale).includes(P.chipIn.fromScale));
      await shot("chips-1440-dark", chipping);
      await clearChips(chipping);
      await chipping.close();
      step("chips: 40px, radius 12, an ink 4% fill and a 1px ring, a 28px badge, the name in 500 on one line, 11.5/14 meta, a 24px remove, 6px apart and 8px above the text, arriving over 220ms from 0.96", c.problems.length === 0, c.text());
    });

    // 6. A refused send: the warning ring and the notice row.
    await part("refused", async () => {
      const c = checker();
      const refusing = await open();
      await goto(refusing, chatPath);
      const huge = "word ".repeat(12_000);
      await attach(refusing, FILES.slice(0, 1));
      const answered = refusing.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/chat");
      await composerOf(refusing).fill(huge);
      await composerOf(refusing).press("Enter");
      const status = (await answered).status();
      await refusing.getByText("Message is too long.").waitFor({ timeout: 15_000 });
      await quiet(refusing);
      await mark(refusing);
      const form = await read(probe(refusing, "form"));
      const notice = await read(probe(refusing, "notice"));
      const icon = await read(probe(refusing, "notice-icon"));
      const bar = await read(probe(refusing, "attach"));
      c.equal("status", status, 413).ring("refused ring", form.boxShadow, P.overLimit.boxShadow);
      c.equal("the refused text is back in the field", await composerOf(refusing).inputValue(), huge);
      c.equal("the refused file is back in the draft", await refusing.getByRole("button", { name: `Remove ${FILES[0].name}`, exact: true }).count(), 1);
      c.equal("Send keeps its name after a refusal", await refusing.getByRole("button", { name: "Send", exact: true }).count(), 1);
      c.equal("no Stop shows after a refusal", await refusing.getByRole("button", { name: "Stop", exact: true }).count(), 0);
      c.len("notice text size", notice.fontSize, P.warn.fontSize).len("notice line height", notice.lineHeight, P.warn.lineHeight).color("notice ink", notice.color, P.warn.color).len("notice padding top", notice.padding[0], P.warn.padding[0]).ring("notice rule", notice.boxShadow, P.warn.boxShadow);
      c.ok("the notice holds no icon", icon);
      if (icon) c.len("notice icon", icon.width, P.warnIcon.width).color("notice icon ink", icon.color, P.warnIcon.color);
      c.ok(`the notice is not above the bottom row (notice ${round(notice.bottom)}, bar ${round(bar.top)})`, notice.bottom <= bar.top + 0.5);
      await shot("refused-1440-dark", refusing);
      await clearChips(refusing);
      await composerOf(refusing).fill("");
      await refusing.close();
      step("refused: the reason sits in a ruled row above the bottom row in 12.5/16 ink-2 with a 14px warning icon, and the ring turns 1.5px --status-warning", c.problems.length === 0, c.text());
    });

    // 7. The model panel and the Tools panel.
    await part("panels", async () => {
      const c = checker();
      await quiet(tab);
      await mark(tab);
      await probe(tab, "model").click();
      const panel = tab.locator('[data-model-picker="popover"]');
      await panel.waitFor();
      await panel.locator("[data-model-option]").first().waitFor({ timeout: 15_000 });
      await tab.mouse.move(1, 1);
      await settle(tab);
      const label = await read(panel.locator("[data-connection-group] h3"));
      const row = await read(panel.locator("[data-model-option][aria-pressed='false']"));
      const current = panel.locator("[data-model-option][aria-pressed='true']");
      const check = await read(current.locator("svg").last());
      c.len("group label size", label.fontSize, P.menuLabel.fontSize).len("group label line height", label.lineHeight, P.menuLabel.lineHeight).equal("group label weight", label.fontWeight, P.menuLabel.fontWeight).color("group label ink", label.color, P.menuLabel.color);
      if (row) c.len("model row height", row.minHeight, P.modelRow.minHeight).lens("model row padding", row.padding, P.modelRow.padding).len("model row radius", row.radius, P.modelRow.radius).len("model row text", row.fontSize, P.modelRow.fontSize).color("model row ink", row.color, P.modelRow.color);
      c.len("check size", check?.width ?? 0, P.modelCheck.width);
      c.ok("no Effort label in the panel", await panel.getByText("Effort", { exact: true }).isVisible().catch(() => false));
      const second = panel.locator("[data-model-option][aria-pressed='false']").first();
      if (await second.count()) {
        await second.hover();
        await settle(tab);
        c.color("model row hover fill", (await read(second)).background, P.modelRowHover.background);
      }
      await shot("menu-model-1440-dark", tab);
      await tab.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
      await probe(tab, "tools").click();
      const tools = tab.locator('[data-tools-sheet="popover"]');
      await tools.waitFor();
      await tools.getByRole("switch").first().waitFor();
      await tab.mouse.move(1, 1);
      await settle(tab);
      const toolRow = await read(tools.getByRole("switch").first().locator("xpath=.."));
      const toolIcon = await read(tools.locator("label svg").first());
      c.len("tool row height", toolRow.height, P.toolsRow.height).len("tool icon", toolIcon?.width ?? 0, P.toolsIcon.width).color("tool icon ink", toolIcon?.color ?? [0, 0, 0, 0], P.toolsIcon.color);
      await shot("menu-tools-1440-dark", tab);
      await tab.keyboard.press("Escape");
      await tools.waitFor({ state: "hidden" });
      await quiet(tab);
      step("panels: model rows of 32px with 6 10 padding and radius 8, a 12/16 500 group label in ink-3, a 16px check, the --fill-selected highlight and the Effort row; Tools rows of 32px with a 16px icon in ink-2", c.problems.length === 0, c.text());
    });

    // 8. The bottom row gives way by the composer's own width.
    await part("steps", async () => {
      const c = checker();
      const views = [
        { width: 1440, touch: false, words: P.steps[736].words, effort: P.steps[736].effort },
        { width: 480, touch: true, words: P.steps[499].words, effort: P.steps[499].effort },
        { width: 390, touch: true, words: P.steps[399].words, effort: P.steps[399].effort },
      ];
      for (const view of views) {
        const narrow = await open({ viewport: { width: view.width, height: 812 }, hasTouch: view.touch, isMobile: view.touch });
        await goto(narrow, chatPath);
        const seen = await narrow.evaluate(() => {
          const form = document.querySelector('[data-design-probe~="form"]');
          const attach = document.querySelector('[data-design-probe~="attach"]');
          const tools = document.querySelector("[data-tools-trigger]");
          const model = document.querySelector('[data-design-probe~="model"]');
          const effort = model ? [...model.querySelectorAll("span")].find((span) => / · /.test(span.textContent) || span.textContent.trim() === "·") : null;
          return {
            composer: form.getBoundingClientRect().width,
            words: (attach?.innerText ?? "").trim() === "Attach",
            name: attach?.getAttribute("aria-label"),
            toolsWords: (tools?.innerText ?? "").trim() === "Tools",
            toolsName: tools?.getAttribute("aria-label"),
            effort: Boolean(model?.querySelector(".model-effort")?.getBoundingClientRect().width),
            inner: model?.innerText ?? "",
            hasDot: Boolean(effort),
            text: model?.textContent ?? "",
          };
        });
        c.equal(`Attach shows its word at ${view.width} (${Math.round(seen.composer)}px)`, seen.words, view.words).equal(`Attach is named at ${view.width}`, seen.name, "Attach files").equal(`Tools shows its word at ${view.width}`, seen.toolsWords, view.words).equal(`Tools is named at ${view.width}`, seen.toolsName, "Tools").equal(`the model shows its effort at ${view.width} (${Math.round(seen.composer)}px)`, seen.effort, view.effort);
        c.ok(`the model control's text is "${seen.text}" at ${view.width}, not model · Effort`, / · /.test(seen.text));
        // The effort is clipped, not removed: innerText (chat-manage reads it) and the button's name keep it.
        c.ok(`the model control's innerText is "${seen.inner}" at ${view.width}, not model · Effort`, / · \S/.test(seen.inner) && !seen.inner.includes("\n"));
        c.ok(`the model button's accessible name at ${view.width} lacks its effort`, (await narrow.getByRole("button", { name: / · Medium$/ }).count()) === 1);
        await shot(`steps-${view.width}`, narrow);
        await narrow.close();
      }
      step("steps: Attach and Tools keep their words at 736px, lose them under 500px, and the model drops its effort under 400px while its text stays model · Effort", c.problems.length === 0, c.text());
    });

    // 9. A phone: 40px controls, 12px padding and 12px from the bottom.
    await part("phone", async () => {
      const c = checker();
      const phone = await open({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
      await goto(phone, chatPath);
      await attach(phone, FILES.slice(0, 1));
      await quiet(phone);
      await mark(phone);
      await phone.evaluate(scrollerOf);
      const form = await read(probe(phone, "form"));
      const input = await read(probe(phone, "input"));
      const attachButton = await read(probe(phone, "attach"));
      const sendButton = await read(probe(phone, "send"));
      const removeHit = await read(probe(phone, "remove"), "::after");
      const gap = await phone.evaluate(() => document.querySelector("[data-design-scroller]").getBoundingClientRect().bottom - document.querySelector('[data-design-probe~="form"]').getBoundingClientRect().bottom);
      c.lens("composer padding", form.padding, P.phone.composer.padding).len("text side padding", input.padding[3], P.phone.input.padding[3]).len("Attach height", attachButton.height, P.phone.button.height).len("Attach width", attachButton.width, P.phone.button.height).len("bar under the text", attachButton.top - input.bottom, P.phone.bar.margin[0]);
      c.len("Send size", sendButton.width, P.phone.send.width).len("Send radius", sendButton.radius, P.phone.send.radius).len("dock gap", gap, P.phone.dock.bottom);
      c.ok(`remove reaches ${removeHit?.width ?? 0}px`, (removeHit?.width ?? 0) >= P.phone.remove.width - 0.5);
      const missed = await phone.evaluate(() => {
        const remove = document.querySelector('form button[aria-label^="Remove "]').getBoundingClientRect();
        const y = remove.top + remove.height / 2;
        const lost = [];
        for (let offset = -19; offset <= 19; offset += 2) if (!document.elementFromPoint(remove.left + remove.width / 2 + offset, y)?.closest('button[aria-label^="Remove "]')) lost.push(offset);
        return lost;
      });
      c.ok(`a tap ${missed.join(", ")}px from the centre of Remove misses it, though it reaches 40px`, missed.length === 0);
      await shot("phone-375-dark", phone);
      await clearChips(phone);
      await phone.close();
      step("phone: 12px padding, 40px controls, a 40px Send with radius 10, the text 4px in, 8px from the text to the row and 12px from the bottom edge", c.problems.length === 0, c.text());
    });

    // 10. The empty chat: one dock, lifted to the middle of the pane, that moves to its place on the first send.
    await part("lift", async () => {
      const c = checker();
      const fresh = await open();
      const blank = await newChat();
      await goto(fresh, `/c/${blank}`);
      const place = () =>
        fresh.evaluate(() => {
          const form = document.querySelector("[data-chat-composer]").closest("form");
          const dock = form.closest("[data-composer-dock]");
          const recents = document.querySelector('nav[aria-label="Recent chats"]');
          const pane = (dock?.parentElement ?? form.parentElement).getBoundingClientRect();
          const box = form.getBoundingClientRect();
          return { dock: Boolean(dock), empty: Boolean(form.closest("[data-empty-chat]")), forms: document.querySelectorAll("[data-chat-composer]").length, paneTop: pane.top, paneBottom: pane.bottom, top: box.top, bottom: box.bottom, height: box.height, recentsBottom: recents?.getBoundingClientRect().bottom ?? null, recentsTop: recents?.getBoundingClientRect().top ?? null };
        });
      const at900 = await place();
      c.ok("the empty chat's composer is not in the dock", at900.dock).ok("the dock is not marked data-empty-chat", at900.empty).len("the empty composer's height", at900.height, P.lift[900].cmpRest);
      c.len("the empty composer's middle to the pane's middle", (at900.top + at900.bottom) / 2, (at900.paneTop + at900.paneBottom) / 2, 1);
      if (at900.recentsTop !== null) c.len("recent chats under the composer", at900.recentsTop - at900.bottom, FIXTURE.thread.empty.gap);
      await fresh.setViewportSize({ width: 1440, height: 375 });
      await settle(fresh);
      const short = await place();
      if (short.recentsBottom !== null) c.len("recent chats end 16px above the edge on a short pane", short.paneBottom - short.recentsBottom, 16, 1);
      await fresh.setViewportSize({ width: 1440, height: 900 });
      await settle(fresh);
      // The first send: the composer keeps its element and fades in at its dock over --dur-3, with no travel.
      await fresh.evaluate(() => {
        window.__firstForm = document.querySelector("[data-chat-composer]").closest("form");
        window.__dockMoves = [];
        new MutationObserver(() => {
          for (const animation of document.getAnimations()) {
            const target = animation.effect?.target;
            if (!target?.matches?.("[data-composer-dock]") || window.__dockMoves.some((move) => move.name === animation.animationName)) continue;
            const [from] = animation.effect.getKeyframes();
            window.__dockMoves.push({ name: animation.animationName ?? animation.transitionProperty, duration: animation.effect.getComputedTiming().duration, from: { opacity: from.opacity ?? null, translate: from.translate ?? null, transform: from.transform ?? null } });
          }
        }).observe(document.querySelector("[data-composer-dock]"), { attributes: true });
      });
      await composerOf(fresh).fill("[qa:plain] The first message.");
      await composerOf(fresh).press("Enter");
      await fresh.locator('[data-message-role="assistant"]').first().waitFor({ timeout: 30_000 });
      await fresh.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden", timeout: 30_000 });
      await settle(fresh);
      const after = await fresh.evaluate(() => ({ same: document.querySelector("[data-chat-composer]")?.closest("form") === window.__firstForm, moves: window.__dockMoves }));
      const fade = after.moves.find((move) => move.from.opacity !== null);
      c.ok("the first send swaps the composer for another one", after.same).ok(`the composer does not fade in at its dock (${JSON.stringify(after.moves)})`, fade).ok(`the composer travels (${JSON.stringify(after.moves)})`, after.moves.every((move) => !move.from.translate && !move.from.transform));
      if (fade) c.ms("the fade", fade.duration, parseFloat(TOKENS["--dur-3"]));
      const docked = await place();
      c.len("docked gap", docked.paneBottom - docked.bottom, P.dock.bottom);
      await fresh.close();
      step("lift: an empty chat shows the one docked composer lifted to the middle of the pane, the recent chats 10px under it, ending 16px above a short pane's edge; the first send fades that same composer in at its dock over --dur-3", c.problems.length === 0, c.text());
    });

    // 11. The inline editor of a sent message: the composer's surface at the bubble's width.
    await part("editor", async () => {
      const c = checker();
      await quiet(tab);
      const person = tab.locator("[data-turn-id]").first();
      await person.hover();
      await person.getByRole("button", { name: "Edit", exact: true }).click();
      const field = tab.getByRole("textbox", { name: "Edit message" });
      await field.waitFor();
      await settle(tab);
      const form = await read(field.locator("xpath=ancestor::form[1]"));
      const text = await read(field);
      c.len("editor radius", form.radius, P.composer.radius).color("editor fill", form.background, P.composer.background).len("editor text", text.fontSize, P.input.fontSize).len("editor line height", text.lineHeight, P.input.lineHeight).color("editor caret", text.caretColor, P.input.caretColor);
      c.ring("editor focused ring", form.boxShadow, P.focused.boxShadow);
      await shot("editor-1440-dark", tab);
      await tab.getByRole("button", { name: "Cancel", exact: true }).click();
      await field.waitFor({ state: "hidden" });
      await quiet(tab);
      step("editor: Edit opens the composer's surface (radius 16, the raised fill, the focus ring) with the field's 15.5/24 text and accent caret", c.problems.length === 0, c.text());
    });

    // 12. Every size: five lines and two chips, the open model panel inside the window.
    await part("sizes", async () => {
      const failures = [];
      const touchWidths = WIDTHS.filter((width) => width <= 480);
      const desktopWidths = WIDTHS.filter((width) => width > 480);
      for (const [touch, widths] of [[true, touchWidths], [false, desktopWidths]]) {
        const sizer = await open({ viewport: { width: widths[0], height: 812 }, hasTouch: touch, isMobile: touch, reducedMotion: "reduce" });
        await goto(sizer, chatPath);
        await attach(sizer, FILES);
        await composerOf(sizer).fill(FIVE_LINES);
        for (const width of widths) {
          for (const height of HEIGHTS) {
            for (const textSize of ["md", "xl"]) {
              await sizer.setViewportSize({ width, height });
              await sizer.evaluate((size) => { document.documentElement.dataset.textSize = size; }, textSize);
              await sizer.evaluate(() => {
                const scroller = (() => {
                  for (let node = document.querySelector("[data-message-id]")?.parentElement; node; node = node.parentElement) if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node;
                  return null;
                })();
                if (scroller) scroller.scrollTop = scroller.scrollHeight;
              });
              await settle(sizer);
              // Five lines and a chip row do not fit with four lines of the thread in 375px; the pass below checks
              // that height with the text alone.
              const problems = await sizer.evaluate(auditComposer, { touch, fourLines: height !== 375 });
              if (height === 812) {
                const chip = sizer.locator("[data-model-chip]").first();
                await chip.click();
                const panel = sizer.locator("[data-model-picker]");
                await panel.waitFor();
                await settle(sizer);
                problems.push(...(await sizer.evaluate(auditFloating, "[data-model-picker]")).map((problem) => `model panel ${problem}`));
                await sizer.keyboard.press("Escape");
                await panel.waitFor({ state: "hidden" });
              }
              const label = `${width}x${height} ${textSize}`;
              if (problems.length) failures.push(`${label}: ${[...new Set(problems)].slice(0, 3).join("; ")}`);
              console.log(`sizes ${label}: ${problems.length ? [...new Set(problems)].slice(0, 4).join("; ") : "ok"}`);
            }
          }
        }
        // The short pane with the text alone: the field gives way so four lines of the thread stay.
        for (const remove of await sizer.locator('form button[aria-label^="Remove "]').all().then((all) => all.reverse())) await remove.click();
        await eventually(() => sizer.locator('form button[aria-label^="Remove "]').count(), (count) => count === 0, { timeoutMs: 5_000, what: "the chips to go" });
        for (const width of widths) {
          for (const textSize of ["md", "xl"]) {
            await sizer.setViewportSize({ width, height: 375 });
            await sizer.evaluate((size) => { document.documentElement.dataset.textSize = size; }, textSize);
            await settle(sizer);
            const problems = await sizer.evaluate(auditComposer, { touch });
            const label = `${width}x375 ${textSize}, text only`;
            if (problems.length) failures.push(`${label}: ${[...new Set(problems)].slice(0, 3).join("; ")}`);
            console.log(`sizes ${label}: ${problems.length ? [...new Set(problems)].slice(0, 4).join("; ") : "ok"}`);
          }
        }
        await sizer.evaluate(() => { document.documentElement.dataset.textSize = "md"; });
        await composerOf(sizer).fill("");
        await sizer.close();
      }
      // A phone with its keyboard open keeps about 420px; the composer stays whole on screen.
      const keyboard = await open({ viewport: { width: 375, height: 420 }, hasTouch: true, isMobile: true });
      await goto(keyboard, chatPath);
      await composerOf(keyboard).fill(FIVE_LINES);
      for (const textSize of ["md", "xl"]) {
        await keyboard.evaluate((size) => { document.documentElement.dataset.textSize = size; }, textSize);
        await settle(keyboard);
        const onScreen = await keyboard.evaluate(() => {
          const box = document.querySelector("[data-chat-composer]").closest("form").getBoundingClientRect();
          return { top: box.top, bottom: box.bottom, height: innerHeight };
        });
        if (onScreen.top < 0 || onScreen.bottom > onScreen.height) failures.push(`375x420 ${textSize}: the composer runs off screen (${Math.round(onScreen.top)} to ${Math.round(onScreen.bottom)} in ${onScreen.height})`);
        for (const [trigger, selector] of [["[data-model-chip]", "[data-model-picker]"], ["[data-tools-trigger]", "[data-tools-sheet]"]]) {
          await keyboard.locator(trigger).first().click();
          const panel = keyboard.locator(selector);
          await panel.waitFor();
          await settle(keyboard);
          failures.push(...(await keyboard.evaluate(auditFloating, selector)).map((problem) => `375x420 ${textSize} ${selector} ${problem}`));
          await keyboard.keyboard.press("Escape");
          await panel.waitFor({ state: "hidden" });
        }
      }
      await shot("keyboard-375x420", keyboard);
      await composerOf(keyboard).fill("");
      await keyboard.close();
      step(`sizes: with five lines and two chips nothing clips, overlaps or scrolls sideways, touch controls reach 40px, four reply lines stay above the composer and the model panel stays inside the window, from 320 to 2560 wide, 375 and 812 tall, Medium and XL, and at 375x420`, failures.length === 0, failures.slice(0, 6).join(" | "));
    });

    // 13. Screenshots beside the prototype's: 1440 and 375, Dark and Light.
    // Slow, so only a proof run takes them: DESIGN_COMPOSER_SHOTS=1.
    await part("screenshots", async () => {
      if (!process.env.DESIGN_COMPOSER_SHOTS) return;
      for (const theme of ["dark", "light"]) {
        await prefs({ ...BASE, theme });
        for (const view of [{ width: 1440, height: 900, touch: false }, { width: 375, height: 812, touch: true }]) {
          const sharp = await open({ viewport: { width: view.width, height: view.height }, deviceScaleFactor: 2, hasTouch: view.touch, isMobile: view.touch });
          const tag = `${view.width}-${theme}`;
          await goto(sharp, `/c/${await newChat()}`);
          await shot(`empty-resting-${tag}`, sharp);
          await goto(sharp, chatPath);
          // The composer alone, like the prototype's crops: the form and the air around it.
          const crop = async () => {
            const box = await composerOf(sharp).locator("xpath=ancestor::form[1]").boundingBox();
            const x = Math.max(0, box.x - 42);
            const y = Math.max(0, box.y - 40);
            return { x, y, width: Math.min(view.width - x, box.width + 84), height: Math.min(view.height - y, box.height + 80) };
          };
          await shot(`composer-empty-${tag}`, sharp);
          await shot(`composer-empty-crop-${tag}`, sharp, { clip: await crop() });
          await composerOf(sharp).click();
          await settle(sharp);
          await shot(`composer-focused-${tag}`, sharp);
          await shot(`composer-focused-crop-${tag}`, sharp, { clip: await crop() });
          await composerOf(sharp).fill(FIVE_LINES);
          await settle(sharp);
          await shot(`composer-text-${tag}`, sharp);
          await shot(`composer-text-crop-${tag}`, sharp, { clip: await crop() });
          // A refused send: the reason and the warning ring.
          await composerOf(sharp).fill("word ".repeat(12_000));
          await composerOf(sharp).press("Enter");
          await sharp.getByText("Message is too long.").waitFor({ timeout: 15_000 });
          await quiet(sharp);
          await shot(`composer-refused-crop-${tag}`, sharp, { clip: await crop() });
          await composerOf(sharp).fill("");
          await quiet(sharp);
          await sharp.locator("[data-model-chip]").first().click();
          await sharp.locator("[data-model-picker]").waitFor();
          await settle(sharp);
          await shot(`menu-model-${tag}`, sharp);
          await sharp.keyboard.press("Escape");
          await sharp.locator("[data-model-picker]").waitFor({ state: "hidden" });
          await sharp.locator("[data-tools-trigger]").first().click();
          await sharp.locator("[data-tools-sheet]").waitFor();
          await settle(sharp);
          await shot(`menu-tools-${tag}`, sharp);
          await sharp.keyboard.press("Escape");
          await sharp.locator("[data-tools-sheet]").waitFor({ state: "hidden" });
          // Stop while a reply runs.
          await goto(sharp, `/c/${await newChat()}`);
          await composerOf(sharp).fill("[qa:slow] Count slowly.");
          await composerOf(sharp).press("Enter");
          const stop = sharp.getByRole("button", { name: "Stop", exact: true });
          await stop.waitFor({ timeout: 15_000 });
          await sharp.mouse.move(1, 1);
          await settle(sharp);
          await shot(`composer-stop-crop-${tag}`, sharp, { clip: await crop() });
          await stop.click();
          await stop.waitFor({ state: "hidden", timeout: 15_000 });
          await sharp.context().close();
        }
      }
    });
  } finally {
    const outcome = [];
    const attempt = async (what, run) => {
      try {
        const result = await run();
        if (result && typeof result.ok === "function" && !result.ok()) outcome.push(`${what}: ${result.status()}`);
      } catch (error) {
        outcome.push(`${what}: ${String(error.message).split("\n")[0]}`);
      }
    };
    for (const context of contexts) await attempt("close a window", () => context.close());
    await attempt("restore the preferences", () => page.request.patch(`${origin}/api/preferences`, { data: { theme: saved.theme, textSize: saved.textSize, replyFont: saved.replyFont, chatWidth: saved.chatWidth, accent: ["pear", "cobalt", "ink"].includes(saved.accent) ? saved.accent : "pear" } }));
    if (savedModel.connectionId) await attempt("restore the default model", () => page.request.put(`${origin}/api/preferences/model`, { data: { connectionId: savedModel.connectionId, model: savedModel.model, effort: savedModel.effort } }));
    for (const chat of chats) await attempt("delete a chat", () => page.request.delete(`${origin}/api/chats/${chat}`));
    if (outcome.length > 0) step("cleanup: every change the run made is undone", false, outcome.join("; "));
  }
}
