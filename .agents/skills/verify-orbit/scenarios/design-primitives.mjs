import { readFileSync } from "node:fs";
import { eventually } from "../../../../src/lib/eventually.mjs";
import { ms, parseColor, parseEasing, parseShadow, splitTop } from "../../../../scripts/parity/color.mjs";

// Slice 24b: the primitives in src/components/ui against the core prototype's parts, as
// scripts/parity/extract-prototype.mjs read them into data/prototype-core.json. Each check names the app element and
// the prototype part it stands for, and compares normalized numbers: lengths within 0.5px, colors within 1 of 255,
// durations within 5ms and curves within 0.001. The prototype runs its color changes on CSS `ease`, which is not one of
// its curve tokens; there the app must run on a curve token and only the duration is compared. Then the narrow-width
// table of docs/slices/24.md, and every primitive at 27 window and text sizes.

const FIXTURE = JSON.parse(readFileSync(new URL("../data/prototype-core.json", import.meta.url), "utf8"));
const { controls: CONTROLS, parts: PARTS } = FIXTURE;
const TOKENS = FIXTURE.tokens.dark.pear;
const CURVES = ["--ease-out", "--ease-out-strong", "--ease-move", "--ease-standard", "--ease-pop", "--spring-snap"].map((name) => TOKENS[name]);
const CSS_EASE = { kind: "cubic-bezier", points: [0.25, 0.1, 0.25, 1] };
const DURATIONS = ["--dur-1", "--dur-2", "--dur-3", "--dur-3-out", "--dur-4", "--dur-5", "--dur-6", "--dur-snap"].map((name) => TOKENS[name]);
const BASE = { theme: "dark", accent: "pear", textSize: "md", chatWidth: "normal", replyFont: "sans" };
const WIDTHS = [320, 375, 390, 480, 768, 1024, 1440, 1920, 2560];
const HEIGHTS = [375, 812];
const NARROW = { width: 375, height: 812 };
// The touch hit area of docs/slices/24.md ("Type scale"), which the app keeps above the prototype's 40px.
const HIT = 44;

const round = (value) => Math.round(value * 100) / 100;
const sameEasing = (a, b) => a.kind === b.kind && a.points.length === b.points.length && a.points.every((point, i) => Math.abs(point - b.points[i]) <= 0.001);
const isCurve = (easing) => CURVES.some((curve) => sameEasing(easing, curve));
const closeColor = (a, b) => a.slice(0, 3).every((channel, i) => Math.abs(channel - b[i]) <= 1) && Math.abs(a[3] - b[3]) <= 0.005;
const visibleLayers = (layers) => layers.filter((layer) => layer.color[3] > 0);
const sameShadow = (a, b) =>
  a.length === b.length && a.every((layer, i) => layer.inset === b[i].inset && ["x", "y", "blur", "spread"].every((key) => Math.abs(layer[key] - b[i][key]) < 0.01) && closeColor(layer.color, b[i].color));
const scaleOf = (transform) => {
  if (!transform || transform === "none") return 1;
  const scale3d = /scale3d\(\s*([-\d.e]+)/.exec(transform);
  if (scale3d) return Number(scale3d[1]);
  const matrix = /matrix(3d)?\(([^)]*)\)/.exec(transform);
  if (matrix) {
    const [a, b] = matrix[2].split(",").map(Number);
    return Math.hypot(a, b);
  }
  return 1;
};
const moves = (frame) =>
  Boolean(frame) &&
  ((frame.transform && frame.transform !== "none" && /translate3d\((?!0px, 0px, 0px)|translate[XY]?\((?!0px)/.test(frame.transform)) ||
    // The individual `translate` property moves a part too, and a keyframe that sets it has no `transform`.
    (frame.translate && frame.translate !== "none" && frame.translate.split(/\s+/).some((value) => parseFloat(value) !== 0)));

// The x and y offset a keyframe moves a part by, in the unit it names, from `translate` or the `transform` list.
const offsetOf = (frame) => {
  const numbers = (text) => text.split(/[\s,]+/).map((value) => parseFloat(value) || 0);
  if (!frame) return [0, 0];
  if (frame.translate && frame.translate !== "none") {
    const [x = 0, y = 0] = numbers(frame.translate);
    return [x, y];
  }
  const transform = frame.transform ?? "";
  const matrix = /matrix\(([^)]*)\)/.exec(transform);
  if (matrix) return numbers(matrix[1]).slice(4, 6);
  const translate = /translate(?:3d)?\(([^)]*)\)/.exec(transform);
  if (translate) return numbers(translate[1]).slice(0, 2);
  const y = /translateY\(([^)]*)\)/.exec(transform);
  return y ? [0, numbers(y[1])[0]] : [0, 0];
};
const opacityOf = (frame) => Number(frame?.opacity ?? 1);

// A list of problems for one step: each compare adds a line when the app is off.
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
    // A transition on `property`: the prototype's duration, and its curve, or any curve token where it runs on `ease`.
    transition(what, got, want) {
      if (!got) problems.push(`${what}: no transition, prototype ${want.duration}ms`);
      else {
        if (!(Math.abs(got.duration - want.duration) <= 5)) problems.push(`${what} ${got.duration}ms, prototype ${want.duration}ms`);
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

// Runs in the page: the style a check compares.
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
    insetLeft: px(style.left),
    insetBottom: px(style.bottom),
    minWidth: px(style.minWidth),
    minHeight: px(style.minHeight),
    maxWidth: px(style.maxWidth),
    radius: px(style.borderTopLeftRadius),
    padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(px),
    margin: [style.marginTop, style.marginRight, style.marginBottom, style.marginLeft].map(px),
    gap: px(style.columnGap),
    fontSize: px(style.fontSize),
    lineHeight: px(style.lineHeight),
    fontWeight: Number(style.fontWeight),
    fontFamily: style.fontFamily,
    translate: style.translate,
    transform: style.transform,
    visibility: style.visibility,
    display: style.display,
    scale: style.scale,
    opacity: Number(style.opacity),
    transformOrigin: style.transformOrigin,
    backdropFilter: style.backdropFilter,
    color: style.color,
    background: style.backgroundColor,
    boxShadow: style.boxShadow,
    borderWidth: px(style.borderTopWidth),
    transition: [style.transitionProperty, style.transitionDuration, style.transitionTimingFunction],
  };
}

function normalize(raw) {
  const [properties, durations, easings] = raw.transition.map((list) => splitTop(list));
  const transitions = Object.fromEntries(properties.map((property, i) => [property, { duration: ms(durations[i % durations.length]), easing: parseEasing(easings[i % easings.length]) }]));
  return { ...raw, color: parseColor(raw.color), background: parseColor(raw.background), boxShadow: parseShadow(raw.boxShadow), transitions };
}

const read = async (locator, pseudo) => normalize(await locator.evaluate(styleIn, pseudo));

// Runs in the page: for each expected row (its label and the choice just made), the room between the bar and the checked
// item's content, the ink of its text (from the font's own metrics, not its line box) and the box of a dot beside it. A
// row that is not there, has no thumb or has another item checked is a problem, not a skipped row.
function barClearance(expected) {
  const canvas = document.createElement("canvas").getContext("2d");
  return Object.entries(expected).map(([label, choice]) => {
    const group = [...document.querySelectorAll('[data-slot="toggle-group"]')].find((node) => node.checkVisibility() && document.getElementById(node.getAttribute("aria-labelledby") ?? "")?.textContent === label);
    if (!group) return { label, choice, problem: "no such row on screen" };
    const thumb = group.querySelector('[data-slot="toggle-group-thumb"]');
    if (!thumb?.checkVisibility()) return { label, choice, problem: "no thumb on screen" };
    const checked = [...group.querySelectorAll('[role="radio"][aria-checked="true"]')];
    if (checked.length !== 1 || (checked[0].getAttribute("aria-label") ?? checked[0].textContent.trim()) !== choice) return { label, choice, problem: `${checked.map((node) => node.getAttribute("aria-label") ?? node.textContent.trim()).join(", ") || "nothing"} is checked` };
    const on = checked[0];
    const t = thumb.getBoundingClientRect();
    const after = getComputedStyle(thumb, "::after");
    const barTop = t.bottom - parseFloat(after.bottom) - parseFloat(after.height);
    const bottoms = [];
    const walker = document.createTreeWalker(on, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent.trim();
      if (!text) continue;
      const style = getComputedStyle(node.parentElement);
      canvas.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const m = canvas.measureText(text);
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) bottoms.push(r.bottom - (m.fontBoundingBoxDescent - m.actualBoundingBoxDescent));
    }
    for (const dot of on.querySelectorAll('span[aria-hidden="true"]')) bottoms.push(dot.getBoundingClientRect().bottom);
    return { label, choice, gap: bottoms.length ? barTop - Math.max(...bottoms) : NaN };
  });
}

// The bar clears the checked label's ink and the Accent dot by 2px or more in every expected row.
async function checkClearance(c, what, page, expected) {
  for (const row of await page.evaluate(barClearance, expected)) {
    c.ok(`${what}: ${row.label} (${row.choice}): ${row.problem ?? `the bar clears it by ${Number.isNaN(row.gap) ? "no content" : `${row.gap.toFixed(1)}px`}`}`, !row.problem && row.gap >= 2);
  }
}

// The segmented control's selection mark is a 2px ink bar on the thumb's ::after, under the checked item: the item's width
// less 10px each side, flush with the item's bottom, round ends. The thumb itself is the checked item's box and draws
// nothing. This look deliberately differs from the prototype's chip (.seg-thumb) by the operator's decision of 2026-12-08.
async function checkBar(c, what, thumb, item) {
  const [t, bar, i] = [await read(thumb), await read(thumb, "::after"), await read(item)];
  // The resolved --ink of the page's theme, and the weight of a label that is not checked.
  const ink = parseColor(await thumb.evaluate(() => { const probe = document.createElement("i"); probe.style.color = "var(--ink)"; document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color; }));
  const unchecked = await read(item.locator("xpath=..").locator('[role="radio"][aria-checked="false"]').first());
  // Opacity above the bar: the thumb's own, and every ancestor's.
  const opacity = await thumb.evaluate((node) => { let value = 1; for (let n = node; n; n = n.parentElement) value *= Number(getComputedStyle(n).opacity); return value; });
  c.len(`${what}: thumb left`, t.left, i.left, 1)
    .len(`${what}: thumb top`, t.top, i.top, 1)
    .len(`${what}: thumb width`, t.width, i.width, 1)
    .len(`${what}: thumb height`, t.height, i.height, 1)
    .ok(`${what}: the thumb draws no fill, edge or shadow`, t.background[3] === 0 && t.borderWidth === 0 && t.boxShadow.length === 0)
    .ok(`${what}: the bar is drawn (opacity ${bar.opacity * opacity}, visibility ${bar.visibility}, display ${bar.display})`, Math.abs(bar.opacity * opacity - 1) < 0.001 && bar.visibility === "visible" && bar.display !== "none")
    .ok(`${what}: the bar is not moved (translate ${bar.translate}, transform ${bar.transform})`, bar.translate === "none" && bar.transform === "none")
    .len(`${what}: bar width`, bar.width, i.width - 20, 1)
    .len(`${what}: bar height`, bar.height, 2, 0.1)
    .len(`${what}: bar inset from the item's left`, t.left + bar.insetLeft - i.left, 10, 1)
    .len(`${what}: bar above the item's bottom`, i.bottom - (t.bottom - bar.insetBottom), 0, 0.5)
    .ok(`${what}: bar ends are round (radius ${bar.radius})`, bar.radius >= bar.height / 2)
    .color(`${what}: bar is the resolved --ink`, bar.background, ink)
    .len(`${what}: checked label weight is an unchecked label's`, i.fontWeight, unchecked.fontWeight, 0);
  return { thumb: t, bar, item: i };
}

// Runs in the page: records every animation and transition that starts on an element matching one of `selectors`,
// every frame and on animationstart and transitionrun, so one shorter than a frame still counts.
function startRecording(selectors) {
  const seen = new Set(document.getAnimations());
  const records = [];
  const frame = (keyframe) => (keyframe ? { opacity: keyframe.opacity ?? null, transform: keyframe.transform ?? null, translate: keyframe.translate ?? null, scale: keyframe.scale ?? null } : null);
  const take = (animation) => {
    if (seen.has(animation)) return;
    seen.add(animation);
    const effect = animation.effect;
    if (!effect?.target || effect.pseudoElement) return;
    const on = selectors.find((selector) => effect.target.matches(selector));
    if (!on) return;
    const transition = typeof animation.transitionProperty === "string";
    const keyframes = transition ? [] : effect.getKeyframes();
    const timing = effect.getTiming();
    records.push({
      on,
      name: transition ? animation.transitionProperty : animation.animationName,
      duration: Number(timing.duration),
      easing: transition ? timing.easing : (keyframes.find((keyframe) => keyframe.easing)?.easing ?? timing.easing),
      first: frame(keyframes[0]),
      last: frame(keyframes.at(-1)),
      state: effect.target.getAttribute("data-state"),
      at: performance.now(),
    });
  };
  const sweep = () => {
    for (const animation of document.getAnimations()) take(animation);
  };
  let running = true;
  const tick = () => {
    sweep();
    if (running) requestAnimationFrame(tick);
  };
  document.addEventListener("animationstart", sweep, true);
  document.addEventListener("transitionrun", sweep, true);
  requestAnimationFrame(tick);
  window.__primitiveMotion = {
    records,
    stop() {
      running = false;
      document.removeEventListener("animationstart", sweep, true);
      document.removeEventListener("transitionrun", sweep, true);
      sweep();
      return records;
    },
  };
}

// Records what `act` starts on `selectors`. Waits until `until` holds for the records, or for 1.5s when nothing is due.
async function motion(page, selectors, act, until = (records) => records.length > 0) {
  await page.evaluate(startRecording, selectors);
  await act();
  try {
    await eventually(() => page.evaluate(() => window.__primitiveMotion.records.slice()), until, { timeoutMs: 1_500, what: `motion on ${selectors.join(", ")}` });
  } catch {
    // The caller judges what was recorded, including nothing.
  }
  await settled(page);
  return page.evaluate(() => window.__primitiveMotion.stop());
}

// Lets `count` frames paint, so a handler that runs after an event has had its turn.
const frames = (page, count) => page.evaluate((n) => new Promise((resolve) => { const next = (left) => (left === 0 ? resolve(true) : requestAnimationFrame(() => next(left - 1))); next(n); }), count);

// Radix returns focus in a task after the overlay has left the document, so focus is on the body when the overlay detaches.
const focusLands = (locator, what) =>
  eventually(() => locator.evaluate((node) => node === document.activeElement), Boolean, { timeoutMs: 5_000, what }).then(() => true, () => false);

// Waits for every animation that has an end. A loop never finishes, so it is left out.
const settled = (page) =>
  page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.playState === "running" && animation.effect?.getComputedTiming().activeDuration !== Infinity)
        .map((animation) => animation.finished.catch(() => null)),
    ),
  );

// An enter or exit animation on a part: its duration and curve against the prototype's motion, and where it starts.
function checkOverlayMotion(c, what, records, slot, want, rest, { travel = false } = {}) {
  const found = records.filter((record) => record.on === slot && /^(enter|exit)$/.test(record.name));
  if (found.length === 0) {
    c.ok(`${what}: no enter or exit animation on ${slot} (${records.map((record) => `${record.name} on ${record.on}`).join(", ") || "nothing ran"})`, false);
    return;
  }
  const record = found[0];
  const curve = parseEasing(record.easing);
  c.len(`${what} duration`, record.duration, want.duration, 5);
  if (!sameEasing(curve, want.easing)) c.ok(`${what} on ${record.easing}, prototype ${JSON.stringify(want.easing.points)}`, false);
  if (rest) {
    const edge = record.name === "enter" ? record.first : record.last;
    c.len(`${what} opacity at the edge`, Number(edge?.opacity ?? 1), rest.opacity, 0.001);
    c.len(`${what} scale at the edge`, edge?.scale && edge.scale !== "none" ? Number(edge.scale) : scaleOf(edge?.transform), rest.scale, 0.001);
  }
  if (!travel && moves(record.name === "enter" ? record.first : record.last)) c.ok(`${what} travels: ${record.first?.transform ?? record.first?.translate ?? record.last?.transform ?? record.last?.translate}`, false);
}

const enterExit = (part) => ({ enter: part.enter.scale ?? part.enter.opacity, exit: part.exit.scale ?? part.exit.opacity });

export default async function designPrimitives({ page, origin, mockUrl, step, shot }) {
  const browser = page.context().browser();
  const prefs = (data) => page.request.patch(`${origin}/api/preferences`, { data });
  const saved = await (await page.request.get(`${origin}/api/preferences`)).json();
  const storedMemory = async () => (await (await page.request.get(`${origin}/api/preferences`)).json()).memory;
  // Puts the Memory switch back to `want` through the page, then reads the saved value, because a click that the server
  // refused leaves the page and the stored setting apart.
  const restoreMemory = async (toggle, want) => {
    if ((await toggle.getAttribute("aria-checked")) !== String(want === "on")) await toggle.click();
    await eventually(storedMemory, (value) => value === want, { timeoutMs: 10_000, what: `the saved Memory setting to be ${want}` });
  };
  const contexts = [];
  // Everything the run writes is undone in `finally`, so the cleanup covers a failure in the first write too.
  let id = null;
  let chatUrl = null;
  let storageState = null;
  let longConnection = null;
  const open = async (options = {}) => {
    const context = await browser.newContext({ storageState, viewport: { width: 1440, height: 900 }, ...options });
    contexts.push(context);
    const next = await context.newPage();
    return next;
  };
  const part = async (name, run) => {
    try {
      await prefs(BASE);
      await run();
    } catch (error) {
      step(`${name}: the check could not finish`, false, String(error.message).split("\n")[0]);
    }
  };
  const ready = (target) => target.evaluate(() => document.fonts.ready.then(() => true));
  const goto = async (target, path) => {
    await target.goto(`${origin}${path}`);
    await ready(target);
  };
  const send = async (text) => {
    const before = await page.locator('[data-message-role="assistant"]').count();
    const composer = page.getByPlaceholder("Ask anything");
    await eventually(() => composer.isEnabled(), Boolean, { timeoutMs: 15_000, what: "the composer to accept input" });
    await composer.fill(text);
    await composer.press("Enter");
    await page.waitForFunction((count) => document.querySelectorAll('[data-message-role="assistant"]').length > count, before, { timeout: 30_000 });
    await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden", timeout: 60_000 });
  };
  // Opens the first row's menu. An open menu hides the rest of the page from roles, so the trigger comes back as a handle.
  const openRowMenu = async (target) => {
    const drawerButton = target.getByRole("button", { name: "Open sidebar" });
    if (await drawerButton.isVisible()) await drawerButton.click();
    const trigger = target.getByRole("button", { name: /^Actions for / }).first();
    await trigger.scrollIntoViewIfNeeded();
    await trigger.locator("..").hover();
    const handle = await trigger.elementHandle();
    await trigger.click();
    await target.getByRole("menu").waitFor();
    return handle;
  };

  try {
    await prefs(BASE);
    await page.setViewportSize({ width: 1440, height: 900 });
    ({ id } = await (await page.request.post(`${origin}/api/chats`)).json());
    chatUrl = `${origin}/c/${id}`;
    storageState = await page.context().storageState();
    await page.goto(chatUrl);
    await send("[qa:markdown] Write a deploy guide for Orbit.");

    // 1. Buttons: the connection's Edit stands for .text-btn and Close sidebar for .icon-btn. The confirm's Cancel and
    //    Delete stand for .btn and .btn.danger in part 2.
    await part("text and icon buttons", async () => {
      await goto(page, "/settings");
      const text = await read(page.locator("#connections").getByRole("button", { name: /^Edit / }).first());
      const want = CONTROLS.textButton;
      const c = checker()
        .len("height", text.height, want.height)
        .lens("padding", text.padding, want.padding)
        .len("radius", text.radius, want.radius)
        .len("font size", text.fontSize, want.fontSize)
        .len("line height", text.lineHeight, want.lineHeight)
        .len("weight", text.fontWeight, want.fontWeight, 0)
        .color("color", text.color, TOKENS["--ink-2"])
        .equal("fill at rest", text.background[3], 0);
      for (const property of ["background-color", "color", "scale"]) c.transition(`${property} transition`, text.transitions[property], want.transitions[property]);
      step("text button: Edit is the prototype's .text-btn (28px, 12.5/16, quiet ink, 80ms color, 120ms press)", c.problems.length === 0, c.text());

      const icon = await read(page.getByRole("button", { name: "Close sidebar", exact: true }));
      const iconWant = CONTROLS.iconButton;
      const i = checker().len("width", icon.width, iconWant.width).len("height", icon.height, iconWant.height).len("radius", icon.radius, iconWant.radius).color("color", icon.color, TOKENS["--ink-2"]);
      for (const property of ["background-color", "color", "scale"]) i.transition(`${property} transition`, icon.transitions[property], iconWant.transitions[property]);
      step("icon button: Close sidebar is the prototype's .icon-btn (32 square, radius 8, 80ms color, 120ms press)", i.problems.length === 0, i.text());
    });

    // 2. The calm dialog: the connection's Delete confirm against the prototype's confirm.
    await part("calm dialog", async () => {
      await goto(page, "/settings");
      const deleteControl = page.locator("#connections").getByRole("button", { name: /^Delete / }).first();
      const dialog = page.getByRole("dialog");
      const want = FIXTURE.calmDialog;
      await deleteControl.click();
      await dialog.waitFor();
      await settled(page);
      const box = await read(dialog);
      const c = checker()
        .len("width", box.width, want.width)
        .len("radius", box.radius, want.radius)
        .lens("padding", box.padding, want.padding)
        .color("surface", box.background, TOKENS["--bg-raised"])
        .shadow("shadow", box.boxShadow, TOKENS["--shadow-float"])
        .equal("border", box.borderWidth, 0);
      const title = await read(dialog.locator('[data-slot="dialog-title"]'));
      c.len("title size", title.fontSize, PARTS.calmDialog.title.fontSize).len("title line", title.lineHeight, PARTS.calmDialog.title.lineHeight).len("title weight", title.fontWeight, PARTS.calmDialog.title.fontWeight, 0);
      c.equal("first focus", await page.evaluate(() => document.activeElement?.textContent?.trim()), PARTS.calmDialog.firstFocus);
      const [cancel, remove] = [dialog.getByRole("button", { name: "Cancel", exact: true }), dialog.getByRole("button", { name: "Delete", exact: true })];
      const [cancelBox, removeBox, footer] = [await read(cancel), await read(remove), await read(dialog.locator('[data-slot="dialog-footer"]'))];
      c.len("gap between the actions", removeBox.left - cancelBox.right, PARTS.calmDialog.actions.gap)
        .len("actions end at the padding", box.right - want.padding[1] - removeBox.right, 0)
        .len("space above the actions", footer.top - title.bottom, PARTS.calmDialog.actions.margin[0]);
      for (const [name, got, button] of [["Cancel", cancelBox, PARTS.calmDialog.button], ["Delete", removeBox, PARTS.calmDialog.danger]]) {
        c.len(`${name} height`, got.height, button.height)
          .lens(`${name} padding`, got.padding, button.padding)
          .len(`${name} radius`, got.radius, button.radius)
          .len(`${name} size`, got.fontSize, button.fontSize)
          .len(`${name} weight`, got.fontWeight, button.fontWeight, 0)
          .color(`${name} text`, got.color, button.color)
          .color(`${name} fill`, got.background, button.background)
          .shadow(`${name} ring`, got.boxShadow, button.boxShadow);
      }
      for (const property of ["background-color", "color", "scale"]) c.transition(`Cancel ${property} transition`, cancelBox.transitions[property], CONTROLS.button.transitions[property]);
      step("calm dialog: the connection's Delete confirm is the prototype's confirm (400 wide, radius 16, 20 20 16, title 16/22, neutral buttons, Cancel first)", c.problems.length === 0, c.text());

      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });

      // The motion runs on the Sign out confirm, whose content stays mounted while it closes. The connection's confirm
      // renders its content only while open, so it has no exit to read.
      const signOut = page.getByRole("button", { name: "Sign out", exact: true });
      const m = checker();
      const records = await motion(page, ['[data-slot="dialog-content"]', '[data-slot="dialog-overlay"]'], () => signOut.click(), (list) => list.length >= 2);
      await dialog.waitFor();
      await settled(page);
      const overlay = await read(page.locator('[data-slot="dialog-overlay"]'));
      m.color("scrim", overlay.background, TOKENS["--scrim"]).equal("scrim blur", overlay.backdropFilter, "none");
      checkOverlayMotion(m, "dialog in", records, '[data-slot="dialog-content"]', enterExit(want).enter, want.rest);
      const scrimIn = records.find((record) => record.on === '[data-slot="dialog-overlay"]');
      m.ok(`scrim in: ${scrimIn ? `${scrimIn.duration}ms on ${scrimIn.easing}` : "no animation"}, prototype ${want.backdrop.enter.opacity.duration}ms`, scrimIn && Math.abs(scrimIn.duration - want.backdrop.enter.opacity.duration) <= 5 && isCurve(parseEasing(scrimIn.easing)));
      m.equal("first focus", await page.evaluate(() => document.activeElement?.textContent?.trim()), PARTS.calmDialog.firstFocus);

      // A press scales Cancel over 120ms. The pointer leaves before it lets go, so nothing is clicked.
      const signOutCancel = dialog.getByRole("button", { name: "Cancel", exact: true });
      const bounds = await signOutCancel.boundingBox();
      const press = await motion(page, ['[data-slot="dialog-content"] [data-slot="button"]'], async () => {
        await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
        await page.mouse.down();
      }, (list) => list.some((record) => record.name === "scale"));
      const pressed = await read(signOutCancel);
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y - 24);
      await page.mouse.up();
      const scale = press.find((record) => record.name === "scale");
      m.ok(`press: ${scale ? `${scale.duration}ms` : "no scale transition"}, prototype ${CONTROLS.button.transitions.scale.duration}ms`, scale && Math.abs(scale.duration - CONTROLS.button.transitions.scale.duration) <= 5);
      m.len("pressed scale", Number(pressed.scale === "none" ? 1 : pressed.scale), TOKENS["--press-scale"], 0.001);

      await signOutCancel.focus();
      const out = await motion(page, ['[data-slot="dialog-content"]', '[data-slot="dialog-overlay"]'], () => page.keyboard.press("Escape"), (list) => list.length >= 2);
      checkOverlayMotion(m, "dialog out", out, '[data-slot="dialog-content"]', enterExit(want).exit, want.rest);
      const scrimOut = out.find((record) => record.on === '[data-slot="dialog-overlay"]');
      m.ok(`scrim out: ${scrimOut ? `${scrimOut.duration}ms on ${scrimOut.easing}` : "no animation"}, prototype ${want.backdrop.exit.opacity.duration}ms`, scrimOut && Math.abs(scrimOut.duration - want.backdrop.exit.opacity.duration) <= 5 && isCurve(parseEasing(scrimOut.easing)));
      await dialog.waitFor({ state: "detached" });
      m.ok("focus after Escape is not on Sign out", await signOut.evaluate((node) => node === document.activeElement));
      step("calm dialog motion: the Sign out confirm comes in over 160ms and leaves over 110ms like the prototype's confirm, from 0.96, the scrim with no blur, Cancel first, focus back on Sign out, a 120ms press", m.problems.length === 0, m.text());

      // An error from the dialog's action shows inside the dialog, not behind its scrim.
      await deleteControl.click();
      await dialog.waitFor();
      await page.route("**/api/connections/**", (route) => (route.request().method() === "DELETE" ? route.abort() : route.fallback()));
      await dialog.getByRole("button", { name: "Delete", exact: true }).click();
      await page.getByRole("alert").first().waitFor({ timeout: 10_000 });
      const inside = await page.getByRole("alert").first().evaluate((node) => Boolean(node.closest('[role="dialog"]')));
      step("an alert from the confirm's failed delete is inside the open dialog", inside, inside ? "" : "the alert is outside the dialog");
      await page.unroute("**/api/connections/**");
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
    });

    // 3. The segmented control: the Theme group against the prototype's Theme .seg.
    await part("segmented control", async () => {
      await goto(page, "/settings");
      const group = page.getByRole("radiogroup", { name: "Theme" });
      const thumb = group.locator('[data-slot="toggle-group-thumb"]');
      const checkedItem = () => group.locator('[role="radio"][aria-checked="true"]');
      const root = await read(group);
      const want = CONTROLS;
      const c = checker()
        .len("height", root.height, want.segmented.height)
        .len("width", root.width, want.segmented.width)
        .lens("padding", root.padding, want.segmented.padding)
        .len("radius", root.radius, want.segmented.radius)
        .color("track", root.background, TOKENS["--seg-track"]);
      const [on, off] = [await read(checkedItem()), await read(group.locator('[role="radio"][aria-checked="false"]').first())];
      c.len("item height", on.height, want.segmentedItem.height)
        .lens("item padding", on.padding, want.segmentedItem.padding)
        .len("item radius", on.radius, want.segmentedItem.radius)
        .len("item size", on.fontSize, want.segmentedItem.fontSize)
        .len("item line", on.lineHeight, want.segmentedItem.lineHeight)
        .len("item weight", on.fontWeight, want.segmentedItem.fontWeight, 0)
        .color("checked item", on.color, TOKENS["--ink"])
        .color("item", off.color, TOKENS["--ink-2"]);
      const thumbs = await thumb.count();
      if (thumbs !== 1) c.ok(`one thumb element: found ${thumbs}`, false);
      else {
        await checkBar(c, "Dark", thumb, checkedItem());
        await checkClearance(c, "md", page, { Theme: "Dark", "Text size": "Medium", "Reply font": "Sans", "Chat width": "Normal", Accent: "Pear" });
        const accent = page.getByRole("radiogroup", { name: "Accent" });
        for (const name of ["Cobalt", "Ink", "Pear"]) {
          await accent.getByRole("radio", { name, exact: true }).click();
          await settled(page);
          await checkClearance(c, `md, accent ${name}`, page, { Theme: "Dark", "Text size": "Medium", "Reply font": "Sans", "Chat width": "Normal", Accent: name });
        }
        c.transition("thumb translate", (await read(thumb)).transitions.translate, want.segmentedThumb.transitions.translate);
      }
      step("segmented control: the Theme group is the prototype's .seg (28 high, 2 padding, radius 8), its thumb a 2px ink bar under the checked item that moves on the prototype's spring", c.problems.length === 0, c.text());

      // A click glides the thumb; an arrow key checks the next item and the thumb jumps.
      const m = checker();
      if (thumbs !== 1) m.ok("no thumb to move", false);
      else {
        const glide = await motion(page, ['[data-slot="toggle-group-thumb"]'], () => group.getByRole("radio", { name: "Dim", exact: true }).click(), (list) => list.some((record) => record.name === "translate"));
        const moved = glide.find((record) => record.name === "translate");
        m.ok(`click: the thumb ${moved ? `moves over ${moved.duration}ms` : "does not move"}, prototype ${want.segmentedThumb.transitions.translate.duration}ms`, moved && Math.abs(moved.duration - want.segmentedThumb.transitions.translate.duration) <= 5);
      }
      await group.getByRole("radio", { name: "Dim", exact: true }).click();
      await group.getByRole("radio", { name: "Dim", exact: true }).focus();
      const jump = await motion(page, ['[data-slot="toggle-group-thumb"]'], () => page.keyboard.press("ArrowRight"), () => false);
      m.equal("ArrowRight from Dim checks", (await checkedItem().textContent())?.trim(), "Light");
      m.ok(`keyboard: the thumb moved over ${jump.filter((record) => record.name === "translate").map((record) => `${record.duration}ms`).join(", ")}`, !jump.some((record) => record.name === "translate" && record.duration > 0));
      if (thumbs === 1) await checkBar(m, "after a key", thumb, checkedItem());
      step("segmented control: a click glides the thumb over 290ms, an arrow key checks the next item and the thumb jumps", m.problems.length === 0, m.text());
      await group.getByRole("radio", { name: "Dark", exact: true }).click();
      await eventually(() => page.evaluate(() => document.documentElement.dataset.theme), (theme) => theme === "dark", { timeoutMs: 5_000, what: "Dark again" });
    });

    // 4. The switch: Memory against the prototype's Memory switch, on and off.
    await part("switch", async () => {
      await goto(page, "/settings");
      const toggle = page.getByRole("switch", { name: "Memory" });
      const startMemory = await storedMemory();
      const state = async () => {
        await page.mouse.move(720, 450);
        await settled(page);
        return { checked: (await toggle.getAttribute("aria-checked")) === "true", track: await read(toggle), knob: await read(toggle.locator("span").first()) };
      };
      const c = checker();
      const compare = ({ checked, track, knob }) => {
        const want = checked ? PARTS.switchOn : PARTS.switchOff;
        const label = checked ? "on" : "off";
        c.len(`${label} width`, track.width, want.track.width)
          .len(`${label} height`, track.height, want.track.height)
          .len(`${label} radius`, track.radius, want.track.radius)
          .color(`${label} track`, track.background, want.track.background)
          .len(`${label} knob`, knob.width, want.knob.width)
          .color(`${label} knob`, knob.background, want.knob.background)
          .shadow(`${label} knob shadow`, knob.boxShadow, want.knob.boxShadow)
          .len(`${label} knob travel`, parseFloat(knob.translate) || 0, parseFloat(want.knob.translate) || 0)
          .transition(`${label} track color`, track.transitions["background-color"], CONTROLS.switch.transitions["background-color"])
          .transition(`${label} knob travel`, knob.transitions.translate, CONTROLS.switchKnob.transitions.translate);
      };
      const first = await state();
      compare(first);
      try {
        for (const next of [!first.checked, first.checked]) {
          await toggle.click();
          await eventually(() => toggle.getAttribute("aria-checked"), (value) => value === String(next), { timeoutMs: 10_000, what: "the Memory switch to flip" });
          await settled(page);
          if (next !== first.checked) compare(await state());
        }
      } finally {
        // A failure after the first click must not leave Memory flipped, in the page or in the saved setting.
        await restoreMemory(toggle, startMemory);
      }
      step("switch: Memory is the prototype's switch on and off (30 by 18, a 14px knob that travels 12, 160ms)", c.problems.length === 0, c.text());
    });

    // 5. The select: the default connection against the prototype's .sel, then its list against the menu surface.
    await part("select", async () => {
      await goto(page, "/settings");
      const trigger = page.locator('[data-slot="select-trigger"]').first();
      const box = await read(trigger);
      const want = CONTROLS.select;
      const c = checker()
        .len("height", box.height, want.height)
        .lens("padding", box.padding, want.padding)
        .len("radius", box.radius, want.radius)
        .len("size", box.fontSize, want.fontSize)
        .len("line", box.lineHeight, want.lineHeight)
        .len("weight", box.fontWeight, want.fontWeight, 0)
        .color("fill", box.background, TOKENS["--fill-hover"])
        .shadow("ring", box.boxShadow, PARTS.calmDialog.button.boxShadow)
        .equal("border", box.borderWidth, 0)
        .color("caret", (await read(trigger.locator("svg").last())).color, TOKENS["--ink-3"]);
      for (const property of ["background-color", "color"]) c.transition(`${property} transition`, box.transitions[property], want.transitions[property]);
      const records = await motion(page, ['[data-slot="select-content"]'], () => trigger.click());
      const list = page.locator('[data-slot="select-content"]');
      await list.waitFor();
      await settled(page);
      const [opened, surface] = [await read(trigger), await read(list)];
      c.color("open fill", opened.background, TOKENS["--fill-press"])
        .len("list gap", surface.top - opened.bottom, PARTS.selectList.margin[0])
        .len("list radius", surface.radius, PARTS.selectList.radius)
        .color("list surface", surface.background, TOKENS["--bg-raised"])
        .shadow("list shadow", surface.boxShadow, TOKENS["--shadow-float"])
        .equal("list border", surface.borderWidth, 0)
        .lens("list padding", (await read(list.locator("[data-radix-select-viewport]"))).padding, PARTS.selectList.padding);
      const item = await read(list.locator('[data-slot="select-item"]').first());
      c.len("item height", item.height, PARTS.menu.item.minHeight).len("item radius", item.radius, PARTS.menu.item.radius).len("item left padding", item.padding[3], PARTS.menu.item.padding[3]);
      const check = list.locator('[data-slot="select-item"][data-state="checked"] svg').first();
      if (await check.count()) c.color("check", (await read(check)).color, TOKENS["--ink"]);
      else c.ok("no check on the selected item", false);
      checkOverlayMotion(c, "list in", records, '[data-slot="select-content"]', enterExit(FIXTURE.menu).enter, FIXTURE.menu.rest);
      await page.keyboard.press("Escape");
      await list.waitFor({ state: "detached" });
      step("select: the default connection is the prototype's .sel (32 high, 0 8 0 12, a quiet caret) and its list is the menu surface 6px under it", c.problems.length === 0, c.text());
    });

    // 6. Input, label, kbd and skeleton.
    await part("input, label, kbd and skeleton", async () => {
      await goto(page, "/settings");
      const field = page.locator('[data-slot="input"]').first();
      const box = await read(field);
      const want = CONTROLS.select;
      const c = checker()
        .len("height", box.height, want.height)
        .len("radius", box.radius, want.radius)
        .len("left padding", box.padding[3], want.padding[3])
        // Typed text is the person size, as in the palette's field (.pal-input input), not the select's 14/20 label.
        .len("size", box.fontSize, PARTS.palette.field.fontSize)
        .len("line", box.lineHeight, PARTS.palette.field.lineHeight)
        .color("fill", box.background, TOKENS["--fill-hover"])
        .shadow("ring", box.boxShadow, PARTS.calmDialog.button.boxShadow)
        .equal("border", box.borderWidth, 0)
        // The palette's unfilled field takes a tertiary placeholder; on a fill tertiary ink becomes secondary
        // (proto/core/NOTES.md, round 2), as it does in this field.
        .color("placeholder", (await read(field, "::placeholder")).color, TOKENS["--ink-2"]);
      step("input: a settings field has the prototype's .sel look (32 high, radius 8, the hover fill and a hairline ring, a secondary placeholder on the fill)", c.problems.length === 0, c.text());

      const label = await read(page.locator('[data-slot="label"]').first());
      const l = checker().len("size", label.fontSize, PARTS.label.fontSize).len("line", label.lineHeight, PARTS.label.lineHeight).len("weight", label.fontWeight, PARTS.label.fontWeight, 0).color("color", label.color, PARTS.label.color);
      step("label: a settings row label is the prototype's row label (14/20, weight 450, ink)", l.problems.length === 0, l.text());

      const kbd = await read(page.locator('[data-slot="kbd"]').first());
      const k = checker()
        .len("size", kbd.fontSize, PARTS.palette.kbd.fontSize)
        .lens("padding", kbd.padding, PARTS.palette.kbd.padding)
        .len("radius", kbd.radius, PARTS.palette.kbd.radius)
        .color("color", kbd.color, PARTS.palette.kbd.color)
        .equal("fill", kbd.background[3], 0)
        .shadow("ring", kbd.boxShadow, PARTS.palette.kbd.boxShadow)
        .ok(`mono face: ${kbd.fontFamily}`, !/mono/i.test(kbd.fontFamily.split(",")[0]));
      step("kbd: the search shortcut is the prototype's kbd (12.5px, 1 6 padding, radius 6, a hairline ring, no fill, no mono)", k.problems.length === 0, k.text());

      // The models list is held, so its skeleton stays on screen.
      let release;
      const held = new Promise((resolve) => {
        release = resolve;
      });
      await page.route("**/api/connections/*/models**", async (route) => {
        await held;
        await route.fallback();
      });
      try {
        await goto(page, "/settings");
        const skeleton = page.locator('[data-slot="skeleton"]').first();
        await skeleton.waitFor();
        const bar = await read(skeleton);
        const sweep = await skeleton.evaluate((node) => node.getAnimations().map((animation) => animation.animationName));
        const s = checker().color("fill", bar.background, TOKENS["--fill-hover"]).len("radius", bar.radius, TOKENS["--r-8"]).ok(`the sweep runs: ${sweep.join(", ") || "none"}`, sweep.includes("shimmer"));
        step("skeleton: a bar in the hover fill with radius 8 and the shimmer sweep", s.problems.length === 0, s.text());
      } finally {
        release();
        await page.unroute("**/api/connections/*/models**");
      }
    });

    // 7. The tooltip: the first opens after the delay with a fade, the next at once while warm.
    await part("tooltip", async () => {
      await goto(page, "/settings");
      const triggers = page.locator('[data-slot="tooltip-trigger"]');
      await page.mouse.move(720, 450);
      await page.evaluate(() => {
        window.__tips = [];
        new MutationObserver((changes) => {
          for (const change of changes) for (const node of change.addedNodes) if (node.nodeType === 1 && (node.matches?.('[data-slot="tooltip-content"]') || node.querySelector?.('[data-slot="tooltip-content"]'))) window.__tips.push(performance.now());
        }).observe(document.body, { childList: true, subtree: true });
        window.__entered = null;
        document.addEventListener("pointerover", (event) => {
          if (window.__entered === null && event.target.closest?.('[data-slot="tooltip-trigger"]')) window.__entered = performance.now();
        }, true);
      });
      const records = await motion(page, ['[data-slot="tooltip-content"]'], () => triggers.nth(0).hover(), (list) => list.some((record) => record.name === "enter"));
      const content = page.locator('[data-slot="tooltip-content"]').first();
      await content.waitFor();
      const delay = await page.evaluate(() => window.__tips[0] - window.__entered);
      const box = await read(content);
      const want = CONTROLS.tooltip;
      const c = checker()
        .len("height", box.height, want.height)
        .lens("padding", box.padding, want.padding)
        .len("radius", box.radius, want.radius)
        .len("size", box.fontSize, want.fontSize)
        .len("weight", box.fontWeight, want.fontWeight, 0)
        .color("surface", box.background, TOKENS["--bg-raised"])
        .shadow("shadow", box.boxShadow, TOKENS["--shadow-tooltip"])
        .equal("border", box.borderWidth, 0)
        .ok(`first open after ${round(delay)}ms, prototype ${TOKENS["--delay-tooltip"]}ms`, delay >= TOKENS["--delay-tooltip"] - 5 && delay <= TOKENS["--delay-tooltip"] + 300);
      const fade = records.find((record) => record.name === "enter");
      c.ok(`first open fades over ${fade ? `${fade.duration}ms on ${fade.easing} from scale ${scaleOf(fade.first?.transform)}` : "nothing"}, prototype ${want.transitions.opacity.duration}ms with no scale`, fade && Math.abs(fade.duration - want.transitions.opacity.duration) <= 5 && isCurve(parseEasing(fade.easing)) && !moves(fade.first) && scaleOf(fade.first?.transform) === 1);
      // A person's pointer sends many moves. Radix lets the pointer cross to a tooltip it may enter, so a single jump from
      // one trigger to the next, which no pointer makes, is not read as arriving.
      const warm = await motion(
        page,
        ['[data-slot="tooltip-content"]'],
        async () => {
          const next = await triggers.nth(1).boundingBox();
          await page.mouse.move(next.x + next.width / 2, next.y + next.height / 2, { steps: 8 });
        },
        () => false,
      );
      c.equal("warm open", await page.locator('[data-slot="tooltip-content"]').last().getAttribute("data-state"), "instant-open").ok(`warm open fades over ${warm.filter((record) => record.name === "enter").map((record) => `${record.duration}ms`).join(", ")}`, !warm.some((record) => record.name === "enter" && record.state === "instant-open" && record.duration > 0));
      step("tooltip: the first opens after 400ms with a 120ms fade on the raised surface, the next opens at once while warm", c.problems.length === 0, c.text());
      await page.mouse.move(720, 450);
    });

    // 8. The menu: the row menu against the prototype's row menu.
    await part("menu", async () => {
      await goto(page, `/c/${id}`);
      let trigger;
      const records = await motion(page, ['[data-slot="dropdown-menu-content"]'], async () => {
        trigger = await openRowMenu(page);
      });
      const menu = page.locator('[data-slot="dropdown-menu-content"]');
      const [surface, triggerBox] = [await read(menu), await read(trigger)];
      const want = PARTS.menu;
      const c = checker()
        .len("min width", surface.minWidth, FIXTURE.menu.minWidth)
        .len("max width", surface.maxWidth, want.surface.maxWidth)
        .lens("padding", surface.padding, want.surface.padding)
        .len("radius", surface.radius, want.surface.radius)
        .color("surface", surface.background, want.surface.background)
        .shadow("shadow", surface.boxShadow, want.surface.boxShadow)
        .equal("border", surface.borderWidth, 0)
        .len("gap from the trigger", surface.top - triggerBox.bottom, want.gap);
      const item = menu.getByRole("menuitem").first();
      const itemBox = await read(item);
      c.len("item min height", itemBox.minHeight, want.item.minHeight)
        .lens("item padding", itemBox.padding, want.item.padding)
        .len("item radius", itemBox.radius, want.item.radius)
        .len("item gap", itemBox.gap, want.item.gap)
        .len("item size", itemBox.fontSize, want.item.fontSize)
        .color("item icon", (await read(item.locator("svg"))).color, want.icon.color)
        .color("danger item", (await read(menu.getByRole("menuitem", { name: "Delete" }))).color, want.danger.color);
      const origin = await menu.evaluate((node) => {
        const box = node.getBoundingClientRect();
        const point = (text) => text.trim().split(/\s+/).slice(0, 2).map((part, i) => (part.endsWith("%") ? (parseFloat(part) / 100) * (i ? box.height : box.width) : parseFloat(part)));
        const corner = getComputedStyle(node).getPropertyValue("--radix-dropdown-menu-content-transform-origin");
        return { origin: point(getComputedStyle(node).transformOrigin), corner: corner.trim() ? point(corner) : null };
      });
      c.ok(`opens from ${origin.origin.join(" ")}, the trigger's corner is ${origin.corner?.join(" ")}`, origin.corner !== null && origin.origin.every((value, i) => Math.abs(value - origin.corner[i]) <= 0.5));
      checkOverlayMotion(c, "menu in", records, '[data-slot="dropdown-menu-content"]', enterExit(FIXTURE.menu).enter, FIXTURE.menu.rest);
      const out = await motion(page, ['[data-slot="dropdown-menu-content"]'], () => page.keyboard.press("Escape"));
      checkOverlayMotion(c, "menu out", out, '[data-slot="dropdown-menu-content"]', enterExit(FIXTURE.menu).exit, FIXTURE.menu.rest);
      step("menu: the row menu is the prototype's menu (232 to 340 wide, padding 4, radius 12, 32px rows, in 160ms and out 110ms from the trigger's corner)", c.problems.length === 0, c.text());
    });

    // 9. The popover: the model picker shares the menu's surface and motion.
    await part("popover", async () => {
      await goto(page, `/c/${id}`);
      const chip = page.locator('button[aria-haspopup="dialog"]').filter({ hasText: /mock/i }).first();
      const records = await motion(page, ['[data-slot="popover-content"]'], () => chip.click());
      const popover = page.locator('[data-slot="popover-content"]');
      await popover.waitFor();
      const surface = await read(popover);
      const c = checker()
        .len("radius", surface.radius, PARTS.menu.surface.radius)
        .color("surface", surface.background, PARTS.menu.surface.background)
        .shadow("shadow", surface.boxShadow, PARTS.menu.surface.boxShadow)
        .equal("border", surface.borderWidth, 0);
      checkOverlayMotion(c, "popover in", records, '[data-slot="popover-content"]', enterExit(FIXTURE.menu).enter, FIXTURE.menu.rest);
      const out = await motion(page, ['[data-slot="popover-content"]'], () => page.keyboard.press("Escape"));
      checkOverlayMotion(c, "popover out", out, '[data-slot="popover-content"]', enterExit(FIXTURE.menu).exit, FIXTURE.menu.rest);
      step("popover: the model picker has the menu's surface and motion", c.problems.length === 0, c.text());
    });

    // 10. The large dialog: Share against the prototype's Expand dialog, radius, title and timing only.
    await part("large dialog", async () => {
      await goto(page, `/c/${id}`);
      const records = await motion(page, ['[data-slot="dialog-content"]', '[data-slot="dialog-overlay"]'], () => page.getByRole("button", { name: "Share", exact: true }).click(), (list) => list.length >= 2);
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      const box = await read(dialog);
      const want = FIXTURE.largeDialog;
      const c = checker().len("radius", box.radius, want.radius).color("surface", box.background, TOKENS["--bg-raised"]).shadow("shadow", box.boxShadow, TOKENS["--shadow-float"]).equal("border", box.borderWidth, 0);
      const title = await read(dialog.locator('[data-slot="dialog-title"]'));
      c.len("title size", title.fontSize, PARTS.largeDialog.title.fontSize).len("title line", title.lineHeight, PARTS.largeDialog.title.lineHeight).len("title weight", title.fontWeight, PARTS.largeDialog.title.fontWeight, 0);
      checkOverlayMotion(c, "dialog in", records, '[data-slot="dialog-content"]', enterExit(want).enter, want.rest);
      const out = await motion(page, ['[data-slot="dialog-content"]', '[data-slot="dialog-overlay"]'], () => page.keyboard.press("Escape"), (list) => list.length >= 2);
      checkOverlayMotion(c, "dialog out", out, '[data-slot="dialog-content"]', enterExit(want).exit, want.rest);
      for (const [label, list, part] of [["in", records, want.backdrop.enter], ["out", out, want.backdrop.exit]]) {
        const scrim = list.find((record) => record.on === '[data-slot="dialog-overlay"]');
        c.ok(`scrim ${label}: ${scrim ? `${scrim.duration}ms on ${scrim.easing}` : "no animation"}, prototype ${part.opacity.duration}ms`, scrim && Math.abs(scrim.duration - part.opacity.duration) <= 5 && isCurve(parseEasing(scrim.easing)));
      }
      step("large dialog: Share has the prototype's dialog radius 16, title 15/20, in 320ms and out 220ms", c.problems.length === 0, c.text());
    });

    // 11. The scroll fade: a code block's side fades are the table's 44px fades and move on the motion tokens.
    await part("scroll fade", async () => {
      await goto(page, `/c/${id}`);
      const fades = await page.locator('[data-message-role="assistant"] pre').first().evaluate((node) => {
        let scroller = node;
        while (scroller && getComputedStyle(scroller).overflowX !== "auto") scroller = scroller.parentElement;
        const edges = [...scroller.parentElement.children].filter((child) => child !== scroller && child.getAttribute("aria-hidden") === "true");
        return edges.map((edge) => {
          const style = getComputedStyle(edge);
          return { width: edge.getBoundingClientRect().width, duration: style.transitionDuration, easing: style.transitionTimingFunction };
        });
      });
      const c = checker().equal("edge fades", fades.length, 2);
      for (const [i, edge] of fades.entries()) {
        c.len(`edge ${i} width`, edge.width, PARTS.tableFade)
          .ok(`edge ${i} fades over ${edge.duration}, not a motion token`, DURATIONS.includes(ms(edge.duration)))
          .ok(`edge ${i} fades on ${edge.easing}, not a curve token`, isCurve(parseEasing(edge.easing)));
      }
      step("scroll fade: a code block's side fades are the table's 44px fades and run on the motion tokens", c.problems.length === 0, c.text());
    });

    // 12. Reduced motion: menus and dialogs only fade, over 80ms; the thumb and a press do not move.
    await part("reduced motion", async () => {
      const reduced = await open({ reducedMotion: "reduce" });
      await goto(reduced, `/c/${id}`);
      const c = checker();
      const still = { opacity: 0, scale: 1 };
      const menuIn = await motion(reduced, ['[data-slot="dropdown-menu-content"]'], () => openRowMenu(reduced));
      checkOverlayMotion(c, "reduced menu in", menuIn, '[data-slot="dropdown-menu-content"]', FIXTURE.reducedMotion.menu.enter.opacity, still);
      const menuOut = await motion(reduced, ['[data-slot="dropdown-menu-content"]'], () => reduced.keyboard.press("Escape"));
      checkOverlayMotion(c, "reduced menu out", menuOut, '[data-slot="dropdown-menu-content"]', FIXTURE.reducedMotion.menu.exit.opacity, still);
      await goto(reduced, "/settings");
      const dialog = reduced.getByRole("dialog");
      const dialogIn = await motion(reduced, ['[data-slot="dialog-content"]'], () => reduced.locator("#connections").getByRole("button", { name: /^Delete / }).first().click());
      checkOverlayMotion(c, "reduced dialog in", dialogIn, '[data-slot="dialog-content"]', FIXTURE.reducedMotion.calmDialog.enter.opacity, still);
      const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
      const bounds = await cancel.boundingBox();
      await reduced.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      await reduced.mouse.down();
      const pressed = await read(cancel);
      await reduced.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height + 40);
      await reduced.mouse.up();
      c.len("reduced press scale", Number(pressed.scale === "none" ? 1 : pressed.scale), 1, 0.001);
      if (await dialog.isVisible()) {
        await reduced.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
      }
      const thumb = reduced.getByRole("radiogroup", { name: "Theme" }).locator('[data-slot="toggle-group-thumb"]');
      if (await thumb.count()) c.len("reduced thumb travel", (await read(thumb)).transitions.translate?.duration ?? 0, FIXTURE.reducedMotion.controls.segmentedThumb.transitions.opacity.duration);
      else c.ok("no thumb under reduced motion", false);
      step("reduced motion: the menu and the confirm only fade over 80ms, a press does not scale, the thumb does not travel", c.problems.length === 0, c.text());
    });

    // 12b. Review claims: the switch knob under reduced motion, a modified key, taps in the effort grid, forced colors and
    //      a tooltip the pointer can enter.
    await part("reduced motion switch", async () => {
      const reduced = await open({ reducedMotion: "reduce" });
      await goto(reduced, "/settings");
      const knob = reduced.getByRole("switch", { name: "Memory" }).locator("span").first();
      const properties = Object.keys((await read(knob)).transitions);
      step("reduced motion: the switch knob changes color and does not travel", properties.length === 1 && properties[0] === "background-color", `the knob transitions ${properties.join(", ")}`);
    });

    await part("segmented control after a key with a modifier", async () => {
      const problems = [];
      for (const modifier of ["Control", "Meta", "Alt"]) {
        await prefs(BASE);
        await goto(page, "/settings");
        const group = page.getByRole("radiogroup", { name: "Theme" });
        await group.getByRole("radio", { name: "Dark", exact: true }).focus();
        // Radix ignores an arrow key held with a modifier, so nothing moves and nothing is checked.
        await page.keyboard.press(`${modifier}+ArrowRight`);
        await group.getByRole("radio", { name: "Dim", exact: true }).evaluate((node) => node.focus());
        await frames(page, 3);
        const checked = (await group.locator('[role="radio"][aria-checked="true"]').textContent())?.trim();
        if (checked !== "Dark") problems.push(`${modifier}+ArrowRight then a script focus on Dim leaves ${checked} checked`);
      }
      step("segmented control: a key held with Ctrl, Meta or Alt checks nothing, so a later focus from a script does not change the value", problems.length === 0, problems.join("; "));
    });

    await part("effort grid taps", async () => {
      const problems = [];
      // Small shrinks rem, so 2.75rem is 41.25px; XL grows it. The narrowest window is where the rows are tightest.
      for (const [textSize, size] of [["md", NARROW], ["sm", { width: 320, height: 640 }], ["xl", { width: 320, height: 640 }]]) {
        await prefs({ ...BASE, textSize });
        const touch = await open({ viewport: size, hasTouch: true, isMobile: true });
        await goto(touch, "/settings");
        await touch.evaluate(() => [...document.querySelectorAll('[data-slot="toggle-group"]')].find((group) => group.querySelectorAll('[role="radio"]').length === 6)?.scrollIntoView({ block: "center" }));
        const found = await touch.evaluate(() => {
          const group = [...document.querySelectorAll('[data-slot="toggle-group"]')].find((node) => node.querySelectorAll('[role="radio"]').length === 6);
          if (!group) return ["no effort grid on /settings"];
          const items = [...group.querySelectorAll('[data-slot="toggle-group-item"]')];
          return items.flatMap((item) => {
            const box = item.getBoundingClientRect();
            const issues = [];
            if (box.width < 43.5 || box.height < 43.5) issues.push(`${item.textContent.trim()} is ${Math.round(box.width * 10) / 10}x${Math.round(box.height * 10) / 10}, a tap target needs 44x44`);
            // A tap near the edge shared with the next row must reach this item, so the point is inside its own box.
            for (const dy of [2, box.height / 2, box.height - 2]) {
              const hit = document.elementFromPoint(box.left + box.width / 2, box.top + dy)?.closest('[data-slot="toggle-group-item"]');
              if (hit !== item) issues.push(`a tap ${Math.round(dy)}px into ${item.textContent.trim()} reaches ${hit?.textContent.trim() ?? "nothing"}`);
            }
            return issues;
          });
        });
        problems.push(...found.slice(0, 3).map((line) => `${textSize} at ${size.width}: ${line}`));
      }
      step("effort grid: on touch at Small and XL, in a 320px window, every item is 44 by 44 and a tap anywhere in it, also next to the row below or above, reaches that item", problems.length === 0, problems.slice(0, 4).join("; "));
    });

    await part("forced colors", async () => {
      const forced = await open({ forcedColors: "active" });
      await goto(forced, "/settings");
      const edge = (locator) => locator.evaluate((node) => { const style = getComputedStyle(node); return { width: parseFloat(style.borderTopWidth), style: style.borderTopStyle }; });
      const problems = [];
      const trigger = forced.locator('[data-slot="select-trigger"]').first();
      const input = forced.locator('[data-slot="input"]:visible').first();
      for (const [name, locator] of [["select", trigger], ["input", input]]) {
        if (!(await locator.count())) problems.push(`no ${name} on /settings`);
        else {
          const box = await edge(locator);
          if (!(box.width > 0 && box.style !== "none")) problems.push(`${name} has no border in forced colors`);
        }
      }
      const toggle = forced.getByRole("switch", { name: "Memory" });
      const startMemory = await storedMemory();
      const first = startMemory === "on";
      try {
        for (const next of [first, !first]) {
          if ((await toggle.getAttribute("aria-checked")) !== String(next)) {
            await toggle.click();
            await eventually(() => toggle.getAttribute("aria-checked"), (value) => value === String(next), { timeoutMs: 10_000, what: "the Memory switch to flip" });
          }
          const label = next ? "on" : "off";
          // A hover rule is more specific than the forced-colors rule, so the pointer over the switch is read as well as away.
          for (const pointer of ["over", "away from"]) {
            if (pointer === "over") await toggle.hover();
            else await forced.mouse.move(0, 0);
            await settled(forced);
            const colors = await toggle.evaluate((node) => ({ track: getComputedStyle(node).backgroundColor, knob: getComputedStyle(node.firstElementChild).backgroundColor, border: parseFloat(getComputedStyle(node).borderTopWidth) }));
            if (!(colors.border > 0)) problems.push(`the ${label} switch has no border in forced colors with the pointer ${pointer} it`);
            if (colors.track === colors.knob) problems.push(`the ${label} switch's knob and track are both ${colors.track} with the pointer ${pointer} it`);
          }
        }
      } finally {
        await restoreMemory(toggle, startMemory);
      }
      step("forced colors: the select, the input and the switch keep a visible boundary and the knob differs from its track, on and off, with the pointer over the switch", problems.length === 0, problems.join("; "));
    });

    await part("tooltip hover", async () => {
      await goto(page, "/settings");
      const trigger = page.locator('[data-slot="tooltip-trigger"]').filter({ visible: true }).first();
      await trigger.hover();
      const tip = page.locator('[data-slot="tooltip-content"]').first();
      await tip.waitFor();
      await settled(page);
      const box = await tip.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
      await frames(page, 3);
      await settled(page);
      const state = await page.evaluate(() => {
        const open = [...document.querySelectorAll('[data-slot="tooltip-content"]')].filter((node) => node.dataset.state !== "closed");
        const tipBox = open[0]?.getBoundingClientRect();
        const under = tipBox ? document.elementFromPoint(tipBox.left + tipBox.width / 2, tipBox.top + tipBox.height / 2) : null;
        return { open: open.length, pointerEvents: open[0] ? getComputedStyle(open[0]).pointerEvents : "", reachable: Boolean(under && open[0]?.contains(under)) };
      });
      step("tooltip: the pointer can move onto the tooltip and it stays open (WCAG 1.4.13 hoverable)", state.open === 1 && state.reachable, `${state.open} open, pointer-events ${state.pointerEvents}, reachable ${state.reachable}`);
      await page.mouse.move(720, 450);
    });

    // A tooltip that is closing fades out for --dur-1, and its box stays in the page until then. It must not take a hit,
    // so a click on a control it was covering reaches the control.
    await part("tooltip closing", async () => {
      await goto(page, "/settings");
      const trigger = page.locator('[data-slot="tooltip-trigger"]').filter({ visible: true }).first();
      await trigger.hover();
      const tip = page.locator('[data-slot="tooltip-content"]').first();
      await tip.waitFor();
      await settled(page);
      await page.evaluate(() => {
        window.__closing = [];
        const sample = () => {
          for (const node of document.querySelectorAll('[data-slot="tooltip-content"][data-state="closed"]')) {
            const box = node.getBoundingClientRect();
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            window.__closing.push({ pointerEvents: getComputedStyle(node).pointerEvents, hit: Boolean(hit && node.contains(hit)) });
          }
          window.__sampling = requestAnimationFrame(sample);
        };
        sample();
      });
      await page.mouse.move(720, 450, { steps: 12 });
      await tip.waitFor({ state: "detached" });
      const samples = await page.evaluate(() => { cancelAnimationFrame(window.__sampling); return window.__closing; });
      const swallowing = samples.filter((sample) => sample.pointerEvents !== "none" || sample.hit);
      step("tooltip: while it fades out it takes no pointer hit (pointer-events none), so a click on a control under it reaches the control", samples.length > 0 && swallowing.length === 0, `${samples.length} frames sampled while closing, ${swallowing.length} with pointer events or a hit on the tooltip`);
    });

    // The list is at least as wide as its trigger but never wider than the room Radix leaves it. A trigger pinned near the
    // left edge leaves less than the list's 8rem minimum, and one wider than the room leaves the viewport's minimum wider
    // than the list, which clips the options.
    await part("select in little room", async () => {
      const narrow = await open({ viewport: { width: 320, height: 640 } });
      await goto(narrow, "/settings");
      const problems = [];
      for (const [name, style] of [
        ["a trigger near the left edge", "position:fixed;top:120px;left:8px;width:90px;margin:0"],
        ["a trigger as wide as the window", "position:fixed;top:120px;left:2px;width:316px;margin:0"],
      ]) {
        const trigger = narrow.locator("#default-connection");
        await trigger.evaluate((node, css) => node.setAttribute("style", css), style);
        await trigger.click();
        const list = narrow.locator('[data-slot="select-content"]');
        await list.waitFor();
        await settled(narrow);
        const found = await narrow.evaluate(() => {
          const content = document.querySelector('[data-slot="select-content"]').getBoundingClientRect();
          return {
            left: content.left,
            right: content.right,
            clipped: [...document.querySelectorAll('[data-slot="select-item"]')].filter((item) => item.getBoundingClientRect().right > content.right + 0.5).length,
          };
        });
        if (found.left < -0.5 || found.right > 320.5) problems.push(`${name}: the list runs from ${Math.round(found.left)} to ${Math.round(found.right)} in a 320px window`);
        if (found.clipped > 0) problems.push(`${name}: ${found.clipped} options run past the list's right edge`);
        await narrow.keyboard.press("Escape");
        await list.waitFor({ state: "detached" });
        await trigger.evaluate((node) => node.removeAttribute("style"));
      }
      step("select: with less room than its 8rem minimum or its trigger's width, the list stays in the window and its options stay inside it", problems.length === 0, problems.join("; "));
    });

    // 13. The sheet: the phone model picker slides on the sheet timing.
    await part("sheet", async () => {
      const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
      await goto(phone, `/c/${id}`);
      const chip = phone.locator('button[aria-haspopup="dialog"]').filter({ hasText: /mock/i }).first();
      const records = await motion(phone, ['[data-slot="sheet-content"]', '[data-slot="dialog-overlay"]'], () => chip.tap(), (list) => list.length >= 2);
      const sheet = phone.locator('[data-slot="sheet-content"]');
      await sheet.waitFor();
      const box = await read(sheet);
      const c = checker().color("surface", box.background, TOKENS["--bg-raised"]).len("top radius", box.radius, TOKENS["--r-16"]).shadow("shadow", box.boxShadow, TOKENS["--shadow-float"]);
      // The slide itself: the enter or exit keyframes, not an outline or color transition on the same element.
      const slideIn = records.find((record) => record.on === '[data-slot="sheet-content"]' && record.name === "enter");
      c.ok(`in: ${slideIn ? `${slideIn.duration}ms on ${slideIn.easing}` : "no animation"}, expected ${TOKENS["--dur-5"]}ms on --ease-move`, slideIn && Math.abs(slideIn.duration - TOKENS["--dur-5"]) <= 5 && sameEasing(parseEasing(slideIn.easing), TOKENS["--ease-move"]));
      const out = await motion(phone, ['[data-slot="sheet-content"]'], () => phone.keyboard.press("Escape"));
      const slideOut = out.find((record) => record.on === '[data-slot="sheet-content"]' && record.name === "exit");
      c.ok(`out: ${slideOut ? `${slideOut.duration}ms on ${slideOut.easing}` : "no animation"}, expected ${TOKENS["--dur-4"]}ms on --ease-move`, slideOut && Math.abs(slideOut.duration - TOKENS["--dur-4"]) <= 5 && sameEasing(parseEasing(slideOut.easing), TOKENS["--ease-move"]));
      // It slides: in from below the window, out to below it, never a fade alone.
      // Vertically, with no sideways travel: a sheet rises from below the window and sinks back to it.
      const [inFrom, inTo, outFrom, outTo] = [offsetOf(slideIn?.first), offsetOf(slideIn?.last), offsetOf(slideOut?.first), offsetOf(slideOut?.last)];
      c.ok(`in starts at ${JSON.stringify(slideIn?.first)} and ends at ${JSON.stringify(slideIn?.last)}, expected a vertical slide from below to rest`, Math.abs(inFrom[1]) > 0 && inFrom[0] === 0 && inTo[0] === 0 && inTo[1] === 0);
      c.ok(`out starts at ${JSON.stringify(slideOut?.first)} and ends at ${JSON.stringify(slideOut?.last)}, expected a vertical slide from rest to below`, outFrom[0] === 0 && outFrom[1] === 0 && outTo[0] === 0 && Math.abs(outTo[1]) > 0);
      step("sheet: a phone sheet has the dialog's surface, slides in over 320ms and out over 220ms on the move curve", c.problems.length === 0, c.text());

      // Under reduced motion it only fades.
      const still = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
      await goto(still, `/c/${id}`);
      const calm = await motion(still, ['[data-slot="sheet-content"]'], () => still.locator('button[aria-haspopup="dialog"]').filter({ hasText: /mock/i }).first().tap());
      const fade = calm.find((record) => record.on === '[data-slot="sheet-content"]' && record.name === "enter");
      const r = checker().ok(`the sheet has an enter animation under reduced motion: ${fade ? "yes" : "none ran"}`, Boolean(fade));
      if (fade) {
        r.ok(`the sheet travels under reduced motion: ${JSON.stringify(fade.first)} to ${JSON.stringify(fade.last)}`, !moves(fade.first) && !moves(fade.last));
        r.ok(`the sheet does not fade under reduced motion: opacity ${opacityOf(fade.first)} to ${opacityOf(fade.last)}`, opacityOf(fade.first) !== opacityOf(fade.last));
      }
      step("reduced motion: the phone sheet fades and does not slide", r.problems.length === 0, r.text());
    });

    // 14. The narrow-width table: 375 by 812 at the largest text size.
    await part("narrow menu", async () => {
      await prefs({ ...BASE, textSize: "xl" });
      // With touch the row menu is a sheet (part 13), so the menu runs with a mouse in a phone-sized window.
      const narrow = await open({ viewport: NARROW });
      await goto(narrow, `/c/${id}`);
      const trigger = await openRowMenu(narrow);
      const menu = narrow.getByRole("menu");
      await settled(narrow);
      const box = await read(menu);
      const c = checker()
        .ok(`menu is ${round(box.width)}px wide in a ${NARROW.width}px window, more than the window less 24px`, box.width <= NARROW.width - 24 + 0.5)
        .ok(`menu runs from ${round(box.left)} to ${round(box.right)}, closer than 12px to an edge`, box.left >= 12 - 0.5 && box.right <= NARROW.width - 12 + 0.5);
      const clipped = await menu.getByRole("menuitem").evaluateAll((items) => items.filter((item) => item.scrollWidth > item.clientWidth + 1).map((item) => item.textContent.trim()));
      c.ok(`clipped rows: ${clipped.join(", ")}`, clipped.length === 0);
      await narrow.keyboard.press("ArrowDown");
      c.ok("ArrowDown highlights a row", (await menu.locator("[data-highlighted]").count()) === 1);
      await narrow.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      c.ok("Escape returns focus to the trigger", await focusLands(trigger, "focus back on the menu's trigger"));
      step("narrow: at 375 by 812 and the largest text the menu stays 12px inside the window, rows are whole, arrows move, Escape returns focus", c.problems.length === 0, c.text());
    });
    await part("narrow confirm, segmented control and hit areas", async () => {
      await prefs({ ...BASE, textSize: "xl" });
      const touch = await open({ viewport: NARROW, hasTouch: true, isMobile: true });
      await goto(touch, "/settings");
      const deleteControl = touch.locator("#connections").getByRole("button", { name: /^Delete / }).first();
      await deleteControl.scrollIntoViewIfNeeded();
      await deleteControl.tap();
      const dialog = touch.getByRole("dialog");
      await dialog.waitFor();
      await settled(touch);
      const box = await read(dialog);
      const c = checker()
        .ok(`confirm is ${round(box.width)}px wide, more than the window less 32px`, box.width <= NARROW.width - 32 + 0.5)
        .equal("first focus", await touch.evaluate(() => document.activeElement?.textContent?.trim()), "Cancel")
        .ok("the page scrolls sideways", await touch.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      for (const name of ["Cancel", "Delete"]) {
        const button = await read(dialog.getByRole("button", { name, exact: true }));
        c.ok(`${name} runs past the window: ${round(button.left)} to ${round(button.right)}`, button.left >= 0 && button.right <= NARROW.width);
      }
      await touch.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      c.ok("Escape returns focus to the Delete control", await focusLands(deleteControl, "focus back on the Delete control"));
      step("narrow: the confirm fits a 375px window at the largest text, Cancel takes first focus, Escape returns to Delete", c.problems.length === 0, c.text());

      const group = touch.getByRole("radiogroup", { name: "Theme" });
      const thumb = group.locator('[data-slot="toggle-group-thumb"]');
      const s = checker();
      if ((await thumb.count()) !== 1) s.ok("no thumb", false);
      else {
        for (const name of ["Dim", "Light", "System", "Dark"]) {
          const radio = group.getByRole("radio", { name, exact: true });
          await radio.tap();
          await eventually(() => radio.getAttribute("aria-checked"), (value) => value === "true", { timeoutMs: 5_000, what: `${name} checked` });
          await settled(touch);
          await checkBar(s, name, thumb, radio);
          await checkClearance(s, `largest text, ${name}`, touch, { Theme: name, "Text size": "Extra large", "Reply font": "Sans", Accent: "Pear" });
        }
        await group.getByRole("radio", { name: "Dark", exact: true }).focus();
        const jump = await motion(touch, ['[data-slot="toggle-group-thumb"]'], () => touch.keyboard.press("ArrowRight"), () => false);
        s.equal("ArrowRight checks", (await group.locator('[aria-checked="true"]').textContent())?.trim(), "Dim");
        s.ok("the thumb animates after a key", !jump.some((record) => record.name === "translate" && record.duration > 0));
        await group.getByRole("radio", { name: "Dark", exact: true }).tap();
      }
      step("narrow: the bar sits under every checked theme at the largest text, and a key moves it with no animation", s.problems.length === 0, s.text());

      const small = await touch.evaluate((limit) => {
        const slots = ["button", "toggle-group-item", "switch", "select-trigger", "input"];
        return [...document.querySelectorAll(slots.map((slot) => `[data-slot="${slot}"]`).join(","))]
          .filter((node) => node.checkVisibility() && node.getClientRects().length)
          .map((node) => {
            const box = node.getBoundingClientRect();
            const after = getComputedStyle(node, "::after");
            const grows = after.content !== "none" && after.position === "absolute";
            return { name: `${node.dataset.slot} "${(node.getAttribute("aria-label") || node.textContent || "").trim().slice(0, 24)}"`, width: Math.max(box.width, grows ? parseFloat(after.width) : 0), height: Math.max(box.height, grows ? parseFloat(after.height) : 0) };
          })
          .filter((target) => target.width < limit - 0.5 || target.height < limit - 0.5)
          .map((target) => `${target.name} ${Math.round(target.width)}x${Math.round(target.height)}`);
      }, HIT);
      step(`narrow: on touch every primitive on /settings has a ${HIT}px hit area`, small.length === 0, small.slice(0, 8).join("; "));
    });

    // 15. Every primitive on /settings, and the confirm, at each window size and at the largest text.
    await part("sizes", async () => {
      const sizes = [...WIDTHS.flatMap((width) => HEIGHTS.map((height) => ({ width, height, textSize: "md" }))), ...WIDTHS.map((width) => ({ width, height: 812, textSize: "xl" }))];
      // One option with a long unbroken label, so the select's list is tested at 320 wide with text that cannot wrap at a space.
      const longLabel = `connection-${"abcdefghij".repeat(8)}`;
      const added = await page.request.post(`${origin}/api/connections`, { data: { kind: "openai-compatible", label: longLabel, baseUrl: mockUrl, apiKey: "key-long-label" }, headers: { origin } });
      if (added.status() === 200 || added.status() === 201) longConnection = (await added.json()).id;
      else step("sizes: a connection with a long label for the select's list", false, `POST /api/connections returned ${added.status()}`);
      const sizer = await open();
      const failures = [];
      for (const size of sizes) {
        await prefs({ ...BASE, textSize: size.textSize });
        await sizer.setViewportSize({ width: size.width, height: size.height });
        await goto(sizer, "/settings");
        const problems = await sizer.evaluate(auditPrimitives);
        const deleteControl = sizer.locator("#connections").getByRole("button", { name: /^Delete / }).first();
        await deleteControl.scrollIntoViewIfNeeded();
        await deleteControl.click();
        await sizer.getByRole("dialog").waitFor();
        await settled(sizer);
        problems.push(...(await sizer.evaluate(auditPrimitives)).map((problem) => `confirm: ${problem}`));
        await sizer.keyboard.press("Escape");
        await sizer.getByRole("dialog").waitFor({ state: "detached" });
        // The floating parts: the select's list, a tooltip, and the row menu.
        const trigger = sizer.locator("#default-connection");
        await trigger.scrollIntoViewIfNeeded();
        await trigger.click();
        await sizer.locator('[data-slot="select-content"]').waitFor();
        await settled(sizer);
        problems.push(...(await sizer.evaluate(auditFloating, '[data-slot="select-content"]')).map((problem) => `select list: ${problem}`));
        if (longConnection) {
          const long = await sizer.locator('[data-slot="select-item"]').filter({ hasText: longLabel }).evaluate((node) => ({ right: node.getBoundingClientRect().right, text: node.scrollWidth - node.clientWidth }));
          if (long.right > size.width + 0.5 || long.text > 1) problems.push(`select list: the long option runs to ${Math.round(long.right)} in ${size.width} and clips ${long.text}px`);
        }
        await sizer.keyboard.press("Escape");
        await sizer.locator('[data-slot="select-content"]').waitFor({ state: "detached" });
        const tip = sizer.locator('[data-slot="tooltip-trigger"]').filter({ visible: true }).first();
        if (await tip.count()) {
          await tip.hover();
          await sizer.locator('[data-slot="tooltip-content"]').first().waitFor();
          await settled(sizer);
          problems.push(...(await sizer.evaluate(auditFloating, '[data-slot="tooltip-content"]')).map((problem) => `tooltip: ${problem}`));
          await sizer.mouse.move(0, 0);
        }
        await goto(sizer, `/c/${id}`);
        await openRowMenu(sizer);
        await settled(sizer);
        problems.push(...(await sizer.evaluate(auditFloating, '[data-slot="dropdown-menu-content"]')).map((problem) => `row menu: ${problem}`));
        await sizer.keyboard.press("Escape");
        const label = `${size.width}x${size.height} ${size.textSize}`;
        if (problems.length) failures.push(`${label}: ${problems.slice(0, 4).join("; ")}`);
        console.log(`sizes ${label}: ${problems.length ? problems.join("; ") : "ok"}`);
      }
      step(`sizes: no primitive clips, overlaps or runs past the window, and the confirm, select list, tooltip and row menu stay inside it, at ${sizes.length} sizes from 320 to 2560 wide, 375 and 812 tall, and at the largest text`, failures.length === 0, failures.slice(0, 6).join(" | "));
    });

    // 16. Screenshots for the side-by-side with the prototype's shots.
    await part("screenshots", async () => {
      for (const theme of ["dark", "light"]) {
        await prefs({ ...BASE, theme });
        const sharp = await open({ deviceScaleFactor: 2 });
        await goto(sharp, `/c/${id}`);
        const trigger = await openRowMenu(sharp);
        await settled(sharp);
        const near = await trigger.boundingBox();
        await shot(`menu-1440-${theme}`, sharp, { clip: { x: Math.max(0, near.x - 240), y: Math.max(0, near.y - 90), width: 520, height: 300 } });
        await sharp.keyboard.press("Escape");
        await goto(sharp, "/settings");
        const tip = sharp.locator('[data-slot="tooltip-trigger"]').first();
        await tip.hover();
        await sharp.locator('[data-slot="tooltip-content"]').first().waitFor();
        await settled(sharp);
        const tipBox = await tip.boundingBox();
        await shot(`tooltip-1440-${theme}`, sharp, { clip: { x: Math.max(0, tipBox.x - 120), y: Math.max(0, tipBox.y - 30), width: 280, height: 110 } });
        // A tooltip the pointer may enter closes as the pointer leaves its way, which takes more than one move.
        await sharp.mouse.move(720, 450, { steps: 8 });
        await sharp.locator('[data-slot="tooltip-content"]').waitFor({ state: "detached" });
        await shot(`settings-1440-${theme}`, sharp);
        await sharp.locator("#connections").getByRole("button", { name: /^Delete / }).first().click();
        await sharp.getByRole("dialog").waitFor();
        await settled(sharp);
        await shot(`confirm-1440-${theme}`, sharp);
        await sharp.keyboard.press("Escape");
        const phone = await open({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
        await goto(phone, "/settings");
        await shot(`settings-375-${theme}`, phone);
      }
    });
  } finally {
    // Every step runs, whatever an earlier one did, and a refused request counts as a failed step.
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
    await attempt("restore the preferences", () => page.request.patch(`${origin}/api/preferences`, { data: { theme: saved.theme, textSize: saved.textSize, replyFont: saved.replyFont, chatWidth: saved.chatWidth, accent: ["pear", "cobalt", "ink"].includes(saved.accent) ? saved.accent : "pear", memory: saved.memory } }));
    await attempt("check the saved Memory setting", async () => {
      const now = await storedMemory();
      if (now !== saved.memory) throw new Error(`Memory is ${now}, was ${saved.memory}`);
    });
    if (longConnection) await attempt("delete the long connection", () => page.request.delete(`${origin}/api/connections/${longConnection}`, { headers: { origin } }));
    if (id) await attempt("delete the chat", () => page.request.delete(`${origin}/api/chats/${id}`));
    if (outcome.length > 0) step("cleanup: every change the run made is undone", false, outcome.join("; "));
  }
}

// Runs in the page: primitives that clip their text, overlap one another or run past the window, and a page that
// scrolls sideways.
function auditPrimitives() {
  const problems = [];
  const width = innerWidth;
  if (document.documentElement.scrollWidth > width + 0.5) problems.push(`the page scrolls sideways (${document.documentElement.scrollWidth} in ${width})`);
  const slots = ["button", "toggle-group", "toggle-group-item", "switch", "select-trigger", "input", "label", "kbd", "dialog-content"];
  // With a dialog open, the page behind its scrim is out of reach, so only the dialog counts.
  const dialog = document.querySelector('[data-slot="dialog-content"], [data-slot="sheet-content"]');
  const selector = slots.map((slot) => `[data-slot="${slot}"]`).join(",");
  const nodes = (dialog ? [dialog, ...dialog.querySelectorAll(selector)] : [...document.querySelectorAll(selector)]).filter((node) => node.checkVisibility() && node.getClientRects().length);
  const name = (node) => `${node.dataset.slot} "${(node.getAttribute("aria-label") || node.textContent || "").trim().slice(0, 24)}"`;
  for (const node of nodes) {
    const box = node.getBoundingClientRect();
    if (box.left < -0.5 || box.right > width + 0.5) problems.push(`${name(node)} runs past the window (${Math.round(box.left)} to ${Math.round(box.right)})`);
    if (node.dataset.slot === "dialog-content" && (box.top < -0.5 || box.bottom > innerHeight + 0.5)) problems.push(`${name(node)} runs past the window (${Math.round(box.top)} to ${Math.round(box.bottom)} tall)`);
    if (["button", "toggle-group-item", "label", "kbd", "select-trigger"].includes(node.dataset.slot)) {
      const ellipsis = [node, ...node.querySelectorAll("*")].some((child) => getComputedStyle(child).textOverflow === "ellipsis");
      if (!ellipsis && node.scrollWidth > node.clientWidth + 1) problems.push(`${name(node)} clips its text (${node.scrollWidth} in ${node.clientWidth})`);
    }
  }
  // A settings row keeps its label and its control inside it and apart: beside each other when they fit, stacked when not.
  if (!dialog) {
    for (const label of document.querySelectorAll('[data-slot="label"][id$="-label"]')) {
      const row = label.parentElement;
      if (!row || !label.checkVisibility()) continue;
      const control = label.nextElementSibling;
      if (row.scrollWidth > row.clientWidth + 1) problems.push(`the row "${label.textContent.trim()}" overflows (${row.scrollWidth} in ${row.clientWidth})`);
      if (!control) continue;
      const [a, b] = [label.getBoundingClientRect(), control.getBoundingClientRect()];
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) problems.push(`the row "${label.textContent.trim()}" lays its label over its control`);
      if (b.left < row.getBoundingClientRect().left - 0.5 || b.right > row.getBoundingClientRect().right + 0.5) problems.push(`the row "${label.textContent.trim()}" runs its control out of the row (${Math.round(b.left)} to ${Math.round(b.right)})`);
    }
  }
  const controls = nodes.filter((node) => ["button", "toggle-group", "switch", "select-trigger", "input"].includes(node.dataset.slot));
  for (let i = 0; i < controls.length; i++) {
    for (let j = i + 1; j < controls.length; j++) {
      const [a, b] = [controls[i], controls[j]];
      if (a.contains(b) || b.contains(a)) continue;
      const [p, q] = [a.getBoundingClientRect(), b.getBoundingClientRect()];
      const x = Math.min(p.right, q.right) - Math.max(p.left, q.left);
      const y = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
      if (x > 1 && y > 1) problems.push(`${name(a)} overlaps ${name(b)}`);
    }
  }
  return problems;
}

// Runs in the page: a floating part that runs past the window or clips one of its rows, and a page that scrolls sideways.
function auditFloating(selector) {
  const problems = [];
  const part = document.querySelector(selector);
  if (!part) return [`no ${selector}`];
  const box = part.getBoundingClientRect();
  if (box.left < -0.5 || box.right > innerWidth + 0.5 || box.top < -0.5 || box.bottom > innerHeight + 0.5) problems.push(`runs past the window (${Math.round(box.left)},${Math.round(box.top)} to ${Math.round(box.right)},${Math.round(box.bottom)} in ${innerWidth}x${innerHeight})`);
  for (const row of part.querySelectorAll('[role="menuitem"], [role="option"]')) {
    if (row.scrollWidth > row.clientWidth + 1) problems.push(`clips "${row.textContent.trim().slice(0, 24)}" (${row.scrollWidth} in ${row.clientWidth})`);
  }
  if (part.scrollWidth > part.clientWidth + 1) problems.push(`scrolls sideways (${part.scrollWidth} in ${part.clientWidth})`);
  if (document.documentElement.scrollWidth > innerWidth + 0.5) problems.push("the page scrolls sideways");
  return problems;
}
