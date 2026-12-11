import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { eventually } from "../../../../src/lib/eventually.mjs";
import { composite, contrast, ms, parseColor, parseEasing, parseShadow, splitTop } from "../../../../scripts/parity/color.mjs";
import { auditFloating } from "../../../../scripts/parity/audit.mjs";

// Slice 26: the app shell (sidebar, rail, header, phone drawer, command palette, toasts) against the core prototype,
// as scripts/parity/extract-prototype.mjs read it into data/prototype-core.json (`shell`). Lengths within 0.5px, colors
// within 1 of 255, durations within 5ms, curves within 0.001. Where the prototype runs a color change on CSS `ease`,
// which is not one of its curves, the app runs it on a curve token and only the duration is compared. Then the shell at
// every window size and at the largest text, and the screenshots for the side-by-side.

const FIXTURE = JSON.parse(readFileSync(new URL("../data/prototype-core.json", import.meta.url), "utf8"));
const P = FIXTURE.shell;
const TOKENS = FIXTURE.tokens.dark.pear;
const CURVES = ["--ease-out", "--ease-out-strong", "--ease-move", "--ease-standard", "--ease-pop", "--spring-snap"].map((name) => TOKENS[name]);
const CSS_EASE = { kind: "cubic-bezier", points: [0.25, 0.1, 0.25, 1] };
const BASE = { theme: "dark", accent: "pear", textSize: "md", chatWidth: "normal", replyFont: "sans" };
// 720 and 721 are the two sides of the phone step.
const WIDTHS = [320, 375, 390, 480, 720, 721, 768, 1024, 1440, 1920, 2560];
const HEIGHTS = [375, 812];
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 375, height: 812 };
// The app's touch target (docs/design.md, Touch). The prototype draws 40px rows; a smaller target is not accepted.
const TOUCH_TARGET = 44;
const PARTS = ["sidebar", "rail", "palette", "toast", "phone", "live dot", "sizes", "screenshots", "touch rows", "breakpoint", "first run", "rail expand", "press", "header line", "drawer toast"];

const round = (value) => Math.round(value * 100) / 100;
const sameEasing = (a, b) => Boolean(a && b) && a.kind === b.kind && a.points.length === b.points.length && a.points.every((point, i) => Math.abs(point - b.points[i]) <= 0.001);
const isCurve = (easing) => CURVES.some((curve) => sameEasing(easing, curve));
const closeColor = (a, b) => a.slice(0, 3).every((channel, i) => Math.abs(channel - b[i]) <= 1) && Math.abs(a[3] - b[3]) <= 0.005;
const visibleLayers = (layers) => layers.filter((layer) => layer.color[3] > 0);
const sameShadow = (a, b) =>
  a.length === b.length && a.every((layer, i) => layer.inset === b[i].inset && ["x", "y", "blur", "spread"].every((key) => Math.abs(layer[key] - b[i][key]) < 0.01) && closeColor(layer.color, b[i].color));

// A list of problems for one step: each compare adds a line when the app is off, or names the part it could not find.
function checker() {
  const problems = [];
  const self = {
    problems,
    has(what, part) {
      if (!part) problems.push(`no ${what} in the app`);
      return Boolean(part);
    },
    len(what, got, want, tolerance = 0.5) {
      if (got === undefined || got === null || !(Math.abs(got - want) <= tolerance)) problems.push(`${what} ${got === undefined || got === null ? "missing" : round(got)}, prototype ${round(want)}`);
      return self;
    },
    lens(what, got, want) {
      want.forEach((value, i) => self.len(`${what}[${i}]`, got?.[i], value));
      return self;
    },
    color(what, got, want) {
      if (!got || !closeColor(got, want)) problems.push(`${what} ${got ? got.join(",") : "missing"}, prototype ${want.join(",")}`);
      return self;
    },
    shadow(what, got, want) {
      if (!got || !sameShadow(visibleLayers(got), visibleLayers(want))) problems.push(`${what} has ${got ? visibleLayers(got).length : 0} visible layers, prototype ${visibleLayers(want).length}, or they differ`);
      return self;
    },
    ok(what, condition) {
      if (!condition) problems.push(what);
      return self;
    },
    // A transition or animation: the prototype's duration, and its curve, or any curve token where it runs on `ease`.
    timing(what, got, want) {
      if (!got) problems.push(`${what}: none, prototype ${want.duration}ms`);
      else {
        if (!(Math.abs(got.duration - want.duration) <= 5)) problems.push(`${what} ${round(got.duration)}ms, prototype ${want.duration}ms`);
        if (sameEasing(want.easing, CSS_EASE) ? !isCurve(got.easing) : !sameEasing(got.easing, want.easing)) problems.push(`${what} on ${JSON.stringify(got.easing?.points)}, prototype ${JSON.stringify(want.easing.points)}`);
      }
      return self;
    },
    text() {
      return problems.join("; ");
    },
  };
  return self;
}

// Runs in the page: the computed style and box of the first element `selector` matches, or null.
function styleIn({ selector, pseudo }) {
  const el = document.querySelector(selector);
  if (!el) return null;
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
    minWidth: px(style.minWidth),
    radius: px(style.borderTopLeftRadius),
    padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(px),
    gap: px(style.columnGap),
    fontSize: px(style.fontSize),
    lineHeight: px(style.lineHeight),
    fontWeight: Number(style.fontWeight),
    letterSpacing: style.letterSpacing === "normal" ? 0 : px(style.letterSpacing),
    opacity: Number(style.opacity),
    translate: style.translate,
    color: style.color,
    caret: style.caretColor,
    background: style.backgroundColor,
    boxShadow: style.boxShadow,
    inert: el.closest("[inert]") !== null,
    transition: [style.transitionProperty, style.transitionDuration, style.transitionTimingFunction],
  };
}

function normalize(raw) {
  if (!raw) return null;
  const [properties, durations, easings] = raw.transition.map((list) => splitTop(list));
  const transitions = Object.fromEntries(properties.map((property, i) => [property, { duration: ms(durations[i % durations.length]), easing: parseEasing(easings[i % easings.length]) }]));
  const caret = /^(rgb|color|oklab|oklch)/.test(raw.caret) ? parseColor(raw.caret) : null;
  return { ...raw, color: parseColor(raw.color), caret, background: parseColor(raw.background), boxShadow: parseShadow(raw.boxShadow), transitions };
}

const read = async (target, selector, pseudo) => normalize(await target.evaluate(styleIn, { selector, pseudo }));

// The transition `property` an element runs, from the list its computed style holds.
const transitionOf = (part, property) => part?.transitions[property] ?? part?.transitions.all ?? null;

// Waits until no animation that has an end is running. A loop never finishes, so it is left out. The wait is bounded and
// names what still runs, so an animation that never ends fails the step instead of holding the CI job to its limit.
const settled = (target) =>
  eventually(
    () =>
      target.evaluate(() =>
        document
          .getAnimations()
          .filter((animation) => animation.playState === "running" && animation.effect?.getComputedTiming().activeDuration !== Infinity)
          .map((animation) => {
            const element = animation.effect?.target;
            const name = animation.animationName ?? animation.transitionProperty ?? "animation";
            const where = element ? `${element.tagName.toLowerCase()}${animation.effect.pseudoElement ?? ""}.${String(element.className?.baseVal ?? element.className).slice(0, 80)}` : "no target";
            return `${name} on ${where}`;
          }),
      ),
    (running) => running.length === 0,
    { timeoutMs: 15_000, what: "every animation with an end to finish" },
  );

// Runs in the page: records every transition and animation that starts on an element matching `selector` (pseudo
// elements included), each frame and on transitionrun and animationstart, so a short one still counts.
function startRecording(selector) {
  const seen = new Set(document.getAnimations());
  const records = [];
  const take = (animation) => {
    if (seen.has(animation)) return;
    seen.add(animation);
    const effect = animation.effect;
    if (!effect?.target?.matches?.(selector)) return;
    const transition = typeof animation.transitionProperty === "string";
    const keyframes = effect.getKeyframes();
    const timing = effect.getTiming();
    const style = getComputedStyle(effect.target);
    records.push({
      name: transition ? animation.transitionProperty : animation.animationName || animation.id || "script",
      pseudo: effect.pseudoElement ?? null,
      duration: Number(timing.duration),
      easing: transition ? timing.easing : (keyframes.find((keyframe) => keyframe.easing && keyframe.easing !== "linear")?.easing ?? timing.easing),
      first: keyframes[0] ? { transform: keyframes[0].transform ?? null, translate: keyframes[0].translate ?? null, opacity: keyframes[0].opacity ?? null } : null,
      last: keyframes.at(-1) ? { transform: keyframes.at(-1).transform ?? null, translate: keyframes.at(-1).translate ?? null } : null,
      enter: { y: style.getPropertyValue("--tw-enter-translate-y").trim(), x: style.getPropertyValue("--tw-enter-translate-x").trim(), scale: style.getPropertyValue("--tw-enter-scale").trim() },
      exit: { y: style.getPropertyValue("--tw-exit-translate-y").trim(), x: style.getPropertyValue("--tw-exit-translate-x").trim() },
      height: effect.target.getBoundingClientRect().height,
      target: effect.target.getAttribute("data-slot") || effect.target.getAttribute("data-pane-move") || effect.target.tagName.toLowerCase(),
      pane: effect.target.getAttribute("data-pane-move"),
    });
  };
  const sweep = () => document.getAnimations().forEach(take);
  let running = true;
  const tick = () => {
    sweep();
    if (running) requestAnimationFrame(tick);
  };
  document.addEventListener("animationstart", sweep, true);
  document.addEventListener("transitionrun", sweep, true);
  requestAnimationFrame(tick);
  window.__shellMotion = {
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

async function motion(target, selector, act, until = (records) => records.length > 0) {
  await target.evaluate(startRecording, selector);
  await act();
  await eventually(() => target.evaluate(() => window.__shellMotion.records.slice()), until, { timeoutMs: 2_000, what: `motion on ${selector}` }).catch(() => null);
  await settled(target);
  return target.evaluate(() => window.__shellMotion.stop());
}

// tw-animate's --tw-enter-scale as Chromium holds it: a number, a percentage, or calc(N * 1%).
const scaleValue = (text) => {
  const value = String(text ?? "").trim();
  if (!value) return 1;
  const calc = /calc\(\s*([\d.]+)\s*\*\s*1%\s*\)/.exec(value);
  if (calc) return Number(calc[1]) / 100;
  return value.endsWith("%") ? parseFloat(value) / 100 : parseFloat(value);
};
const timed = (record) => (record ? { duration: record.duration, easing: parseEasing(record.easing) } : null);
const pathOf = (target, selector) => target.evaluate((selector) => document.querySelector(selector)?.querySelector("path")?.getAttribute("d") ?? null, selector);
const overlaps = (a, b) => Boolean(a && b) && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;

// The per-frame left edges of the composer, the first message and the title across a toggle. Two frames are the least
// that can show a step, and at least two must see the title between its two places.
const largestStep = (frames, name) => (frames.length < 2 ? Infinity : Math.max(...frames.slice(1).map((frame, i) => Math.abs(frame[name] - frames[i][name]))));
export function frameProblems(frames, limit) {
  const titles = frames.map((frame) => frame.title);
  const [lowest, highest] = [Math.min(...titles), Math.max(...titles)];
  const between = titles.filter((left) => left > lowest + 0.5 && left < highest - 0.5).length;
  const problems = [];
  if (frames.length < 2 || between < 2) problems.push(`${frames.length} frames were sampled and ${between} show the title mid-slide, at least 2 of each are needed to read a step`);
  for (const name of ["composer", "message", "title"]) {
    const step = largestStep(frames, name);
    if (!(step < limit)) problems.push(`the ${name} jumps ${step}px between two frames`);
  }
  return problems;
}

const S = {
  sidebar: "aside",
  panel: 'aside [data-slot="sidebar-panel"]',
  body: 'aside [data-slot="sidebar-body"]',
  top: 'aside [data-slot="sidebar-top"]',
  wordmark: "aside a[data-home-link]",
  newChat: 'aside button[aria-label="New chat"]',
  search: 'aside [data-slot="sidebar-row"][data-row="search"]',
  hint: 'aside [data-slot="sidebar-row"][data-row="search"] [data-slot="kbd"]',
  label: "aside nav h2",
  list: "aside nav",
  foot: 'aside [data-slot="sidebar-foot"]',
  settings: 'aside a[href="/settings"]',
  files: 'aside a[href="/files"]',
  account: 'aside [data-slot="sidebar-account"]',
  avatar: 'aside [data-slot="avatar"]',
  email: 'aside [data-slot="sidebar-account"] [data-slot="account-email"]',
  header: '[data-slot="chat-header"]',
  title: '[data-slot="header-title"]',
  model: '[data-slot="header-model"]',
  toolbar: '[role="toolbar"][aria-label="Chat actions"]',
  share: '[role="toolbar"][aria-label="Chat actions"] button[aria-label="Share"]',
  headerFiles: '[role="toolbar"][aria-label="Chat actions"] button[aria-label="Files"]',
  palette: '[role="dialog"][data-slot="dialog-content"]:has([cmdk-input]), [role="dialog"][data-slot="dialog-content"]:has(input[placeholder="Search"])',
};

// Runs in the page: logs, from the next Escape on, the key, history moves, the drawer's state and the shell's node, so
// a drawer that closes with its menu says what closed it.
function watchEscape() {
  const start = performance.now();
  const log = (what) => window.__escape.push(`${Math.round(performance.now() - start)}ms ${what}`);
  window.__escape = [];
  window.__escapeShell = document.querySelector('[data-slot="app-shell"]');
  const where = () => `${location.pathname}${location.search} history ${history.length} entry ${window.navigation?.currentEntry?.index ?? "?"}`;
  document.addEventListener("keydown", (event) => log(`keydown ${event.key} on ${event.target?.tagName?.toLowerCase()} ${event.target?.closest?.("[data-slot]")?.getAttribute("data-slot") ?? ""} prevented ${event.defaultPrevented}`), { capture: true });
  addEventListener("popstate", (event) => log(`popstate to ${where()} NA ${Boolean(event.state?.__NA)}`));
  const back = history.back.bind(history);
  history.back = () => {
    log(`history.back from ${where()}`);
    back();
  };
  const drawer = document.querySelector('[data-slot="sidebar-drawer"]');
  if (drawer) new MutationObserver(() => log(`drawer ${drawer.getAttribute("data-state")}${drawer.isConnected ? "" : " removed"}`)).observe(drawer, { attributes: true, attributeFilter: ["data-state"] });
  new MutationObserver(() => {
    if (drawer && !drawer.isConnected && !window.__escapeGone) {
      window.__escapeGone = true;
      log("drawer removed");
    }
  }).observe(document.body, { childList: true, subtree: true });
}

function escapeReport() {
  if (!window.__escape) return { document: "replaced, the page reloaded", type: performance.getEntriesByType("navigation")[0]?.type };
  return {
    log: window.__escape,
    sameShell: window.__escapeShell === document.querySelector('[data-slot="app-shell"]'),
    path: `${location.pathname}${location.search}`,
    history: history.length,
    drawers: document.querySelectorAll('[data-slot="sidebar-drawer"]').length,
    sheets: document.querySelectorAll('[data-slot="sheet-content"]').length,
    focus: `${document.activeElement?.tagName?.toLowerCase()} ${document.activeElement?.getAttribute("aria-label") ?? ""}`,
  };
}

// Runs in the page: what sits under a tap at `position` in a drawer row, and the state a row menu tap depends on.
function tapProbe({ id, position }) {
  const box = (node) => {
    if (!node) return null;
    const rect = node.getBoundingClientRect();
    return [rect.x, rect.y, rect.width, rect.height].map((value) => Math.round(value * 10) / 10);
  };
  const describe = (node) =>
    node && {
      tag: node.tagName.toLowerCase(),
      slot: node.getAttribute("data-slot"),
      inSlot: node.closest("[data-slot]")?.getAttribute("data-slot") ?? null,
      label: node.closest("[aria-label]")?.getAttribute("aria-label") ?? null,
      menuButton: Boolean(node.closest("[data-row-menu]")),
    };
  const row = document.querySelector(`[role="dialog"] [data-chat-row="${id}"]`);
  const rect = row?.getBoundingClientRect();
  const button = row?.querySelector("[data-row-menu]");
  let scroller = row?.parentElement;
  while (scroller && scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement;
  return {
    path: location.pathname,
    dialogs: [...document.querySelectorAll('[role="dialog"]')].map((node) => node.getAttribute("aria-label") ?? document.getElementById(node.getAttribute("aria-labelledby") ?? "")?.textContent ?? "?"),
    sheet: document.querySelectorAll('[data-slot="sheet-content"]').length,
    dropdown: document.querySelectorAll('[data-slot="dropdown-menu-content"]').length,
    coarse: matchMedia("(pointer: coarse)").matches,
    hoverNone: matchMedia("(hover: none)").matches,
    at: rect ? describe(document.elementFromPoint(rect.left + position.x, rect.top + position.y)) : "no row",
    row: box(row),
    button: box(button),
    expanded: button?.getAttribute("aria-expanded") ?? null,
    scrolled: scroller ? Math.round(scroller.scrollTop) : null,
  };
}

export default async function designShell({ page, origin, step, shot, useProvider, signInMember }) {
  const browser = page.context().browser();
  const prefs = (data) => page.request.patch(`${origin}/api/preferences`, { data });
  const saved = await (await page.request.get(`${origin}/api/preferences`)).json();
  const contexts = [];
  const ids = [];
  let storageState = null;
  const open = async (options = {}) => {
    const context = await browser.newContext({ storageState, viewport: DESKTOP, ...options });
    contexts.push(context);
    return context.newPage();
  };
  // DESIGN_SHELL_PARTS=rail,toast runs only those parts, for a quick check while restyling.
  const only = process.env.DESIGN_SHELL_PARTS?.split(",").map((name) => name.trim());
  const unknown = only?.filter((name) => !PARTS.includes(name)) ?? [];
  if (unknown.length > 0) {
    step(`DESIGN_SHELL_PARTS names only known parts (${PARTS.join(", ")})`, false, `unknown: ${unknown.join(", ")}`);
    return;
  }
  // A part may take the checker it is given, so a line that throws still reports the problems found before it.
  const part = async (name, run) => {
    if (only && !only.includes(name)) return;
    const c = checker();
    try {
      await prefs(BASE);
      await run(c);
    } catch (error) {
      step(`${name}: the check could not finish`, false, [...c.problems, String(error.message).split("\n")[0]].join("; "));
    }
  };
  const goto = async (target, path) => {
    await target.goto(`${origin}${path}`);
    await target.evaluate(() => document.fonts.ready.then(() => true));
    await target.waitForLoadState("networkidle").catch(() => {});
  };
  const send = async (target, text) => {
    const composer = target.getByPlaceholder("Ask anything");
    await eventually(() => composer.isEnabled(), Boolean, { timeoutMs: 15_000, what: "the composer to accept input" });
    await composer.fill(text);
    await composer.press("Enter");
    await target.waitForURL(/\/c\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    await target.locator('[data-message-role="assistant"]').first().waitFor({ timeout: 30_000 });
    await target.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden", timeout: 60_000 });
  };
  const openDrawer = async (target) => {
    await target.getByRole("button", { name: "Open sidebar", exact: true }).click();
    const drawer = target.getByRole("dialog", { name: "Chats" });
    await drawer.waitFor({ timeout: 10_000 });
    await settled(target);
    return drawer;
  };

  try {
    await useProvider();
    await prefs(BASE);
    // Two chats: the open one, and one more for a row at rest, its menu button and the toast.
    for (const marker of ["Shell other row", "Shell open row"]) {
      const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
      ids.push(id);
      await page.goto(`${origin}/c/${id}`);
      await send(page, `[qa:plain] ${marker}`);
    }
    const [otherId, openId] = ids;
    storageState = await page.context().storageState();

    // 1. The frame and the sidebar at 1440 by 900 in Dark.
    await part("sidebar", async () => {
      const desk = await open();
      await goto(desk, `/c/${openId}`);
      await desk.mouse.move(DESKTOP.width - 20, DESKTOP.height / 2);
      await settled(desk);
      const c = checker();
      const sidebar = await read(desk, S.sidebar);
      if (c.has("sidebar (aside)", sidebar)) c.len("sidebar width", sidebar.width, P.sidebar.width);
      const panel = await read(desk, S.panel);
      if (c.has("sidebar panel", panel)) {
        c.color("panel background", panel.background, P.panel.background).shadow("panel edge", panel.boxShadow, P.panel.boxShadow);
        c.timing("panel collapse translate", transitionOf(panel, "translate"), P.panelMotion.translate);
      }
      const body = await read(desk, S.body);
      if (c.has("sidebar body", body)) c.lens("panel padding", body.padding, P.panel.padding);
      const top = await read(desk, S.top);
      if (c.has("sidebar top", top)) c.len("top height", top.height, P.top.height).len("top left padding", top.padding[3], P.top.padding[3]);
      const wordmark = await read(desk, S.wordmark);
      if (c.has("wordmark", wordmark)) {
        c.len("wordmark size", wordmark.fontSize, P.wordmark.fontSize).len("wordmark line height", wordmark.lineHeight, P.wordmark.lineHeight).len("wordmark weight", wordmark.fontWeight, P.wordmark.fontWeight, 0);
        c.len("wordmark tracking", wordmark.letterSpacing, parseFloat(P.wordmark.letterSpacing), 0.01).color("wordmark color", wordmark.color, P.wordmark.color);
        c.ok(`wordmark reads "Orbit", not "${(await desk.locator(S.wordmark).innerText()).trim()}"`, (await desk.locator(S.wordmark).innerText()).trim() === "Orbit");
      }
      const collapse = await read(desk, 'aside button[aria-label="Close sidebar"]');
      if (c.has("Close sidebar", collapse)) c.len("collapse width", collapse.width, P.collapse.width).len("collapse height", collapse.height, P.collapse.height);
      c.ok("a drawing is still in the sidebar", (await desk.locator("aside svg ellipse").count()) === 0);
      step("sidebar: 264 wide on the sidebar surface with its hairline, a 52px top with the Orbit wordmark (16/20 at 650) and a 32px collapse button, no logo drawing", c.problems.length === 0, c.text());

      const r = checker();
      for (const [what, selector] of [["New chat row", S.newChat], ["Search row", S.search]]) {
        const row = await read(desk, selector);
        if (!r.has(what, row)) continue;
        r.len(`${what} height`, row.height, P.row.height).lens(`${what} padding`, row.padding, P.row.padding).len(`${what} radius`, row.radius, P.row.radius).len(`${what} gap`, row.gap, P.row.gap);
        r.len(`${what} text size`, row.fontSize, P.row.fontSize).len(`${what} line height`, row.lineHeight, P.row.lineHeight).color(`${what} color`, row.color, P.row.color);
        r.timing(`${what} color`, transitionOf(row, "color"), { duration: TOKENS["--dur-1"], easing: CSS_EASE });
        const fill = await read(desk, selector, "::before");
        r.color(`${what} fill at rest`, fill?.background ?? null, P.rowFill.background).timing(`${what} fill`, transitionOf(fill, "background-color"), P.rowFillMotion["background-color"]);
        const icon = await read(desk, `${selector} svg`);
        if (r.has(`${what} icon`, icon)) r.len(`${what} icon`, icon.width, P.rowIcon.width);
      }
      const hint = await read(desk, S.hint);
      if (r.has("Search shortcut", hint)) {
        r.len("shortcut at rest", hint.opacity, P.hint.opacity, 0.01).len("shortcut size", hint.fontSize, P.hint.fontSize).color("shortcut color", hint.color, P.hint.color);
        r.timing("shortcut fade", transitionOf(hint, "opacity"), P.hintMotion.opacity);
      }
      if (await desk.locator(S.search).count()) {
        await desk.locator(S.search).hover();
        await settled(desk);
        const hovered = await read(desk, S.search, "::before");
        r.color("row hover fill", hovered?.background ?? null, P.rowHover.fill.background).color("row hover text", (await read(desk, S.search)).color, P.rowHover.row.color);
        r.len("shortcut on hover", (await read(desk, S.hint))?.opacity, P.rowHover.hintOpacity, 0.01);
        await desk.mouse.down();
        await settled(desk);
        // The prototype draws its press on a rule its own hover rule overrides, so its measured press is the hover fill; the
        // token it meant is --fill-press.
        r.color("row press fill", (await read(desk, S.search, "::before"))?.background ?? null, TOKENS["--fill-press"]);
        await desk.mouse.move(DESKTOP.width - 20, DESKTOP.height / 2);
        await desk.mouse.up();
        await desk.keyboard.press("Escape");
      }
      step("rows: New chat and Search are 36px labelled rows (padding 0 10, radius 8, gap 10, 14/20 in ink-2), with a hover and press fill and the shortcut only on hover", r.problems.length === 0, r.text());

      const l = checker();
      const label = await read(desk, S.label);
      if (l.has("group label", label)) {
        l.len("label size", label.fontSize, P.label.fontSize).len("label line height", label.lineHeight, P.label.lineHeight).len("label weight", label.fontWeight, P.label.fontWeight, 0);
        l.lens("label padding", label.padding, P.label.padding).color("label color", label.color, P.label.color);
      }
      const rest = await read(desk, `aside a[data-chat-link="${otherId}"]`);
      if (l.has("chat row", rest)) {
        l.len("chat row height", rest.height, P.chat.height).lens("chat row padding", rest.padding, P.chat.padding).len("chat row text", rest.fontSize, P.chat.fontSize).color("chat row color", rest.color, P.chat.color);
      }
      const current = await read(desk, `aside a[data-chat-link="${openId}"]`);
      if (l.has("open chat row", current)) l.len("open row weight", current.fontWeight, P.current.fontWeight, 0).color("open row color", current.color, P.current.color);
      const bar = await read(desk, `aside [data-chat-row="${openId}"]`, "::before");
      l.ok("the open row still has the accent bar", !bar || !closeColor(bar.background, TOKENS["--accent"]));
      // The prototype's selected fill glides between rows (.sb-indicator). Orbit keeps each row's own fill, because a
      // glide covers half of a row ten rows away only after 150ms, past the 100ms tap cue (docs/slices/26.md, gated).
      const selectedFill = await read(desk, `aside a[data-chat-link="${openId}"]`, "::before");
      if (l.has("the open row's selected fill", selectedFill)) {
        l.len("selected fill height", selectedFill.height, P.indicator.height).len("selected fill radius", selectedFill.radius, P.indicator.radius).color("selected fill", selectedFill.background, P.indicator.background);
      }
      const list = await read(desk, S.list);
      if (l.has("chat list", list)) l.len("list bottom padding", list.padding[2], P.list.padding[2]);
      step("groups and chat rows: 12/16 labels 20px above, 36px rows, the open chat in ink at 550 on a 36px selected fill, no accent bar", l.problems.length === 0, l.text());

      const m = checker();
      const trigger = `aside [data-chat-row="${otherId}"] button[aria-label^="Actions for"]`;
      const button = await read(desk, trigger);
      const row = await read(desk, `aside [data-chat-row="${otherId}"]`);
      if (m.has("row menu button", button) && row) {
        m.len("menu button width", button.width, P.menuButton.width).len("menu button height", button.height, P.menuButton.height).len("menu button radius", button.radius, P.menuButton.radius);
        m.len("menu button right", row.right - button.right, P.menuButton.right).color("menu button color", button.color, P.menuButton.color).len("menu button at rest", button.opacity, P.menuButton.opacity, 0.01);
        await desk.locator(`aside [data-chat-row="${otherId}"]`).hover();
        await settled(desk);
        m.len("menu button on hover", (await read(desk, trigger)).opacity, 1, 0.01);
        await desk.mouse.move(DESKTOP.width - 20, DESKTOP.height / 2);
      }
      step("row menu button: 24px, radius 6, 6px from the row's end, hidden at rest and shown on hover", m.problems.length === 0, m.text());

      const f = checker();
      const foot = await read(desk, S.foot);
      if (f.has("sidebar foot", foot)) f.lens("foot padding", foot.padding, P.bottom.padding).shadow("foot hairline", foot.boxShadow, P.bottom.boxShadow);
      const settingsRow = await read(desk, S.settings);
      if (f.has("Settings row", settingsRow)) {
        f.len("destination height", settingsRow.height, P.destination.height).lens("destination padding", settingsRow.padding, P.destination.padding).len("destination gap", settingsRow.gap, P.destination.gap);
        f.color("destination color", settingsRow.color, P.destination.color);
      }
      const account = await read(desk, S.account);
      if (f.has("account row", account)) f.len("account height", account.height, P.account.height);
      const avatar = await read(desk, S.avatar);
      if (f.has("avatar", avatar)) f.len("avatar size", avatar.width, P.avatar.width).len("avatar text", avatar.fontSize, P.avatar.fontSize).len("avatar weight", avatar.fontWeight, P.avatar.fontWeight, 0).color("avatar fill", avatar.background, P.avatar.background);
      const email = await read(desk, S.email);
      if (f.has("account email", email)) f.color("email color", email.color, P.accountLabel.color);
      const footFiles = await pathOf(desk, S.files);
      f.ok(`the Files row draws ${footFiles ? "another icon" : "nothing"}, not the prototype's library drawing`, footFiles === P.icons.library);
      step("foot: a hairline, 12 8 8 padding, 36px destination rows and a 44px account row with a 22px avatar and the email in ink", f.problems.length === 0, f.text());

      const h = checker();
      const header = await read(desk, S.header);
      if (h.has("chat header", header)) {
        h.len("header height", header.height, P.header.height).lens("header padding", header.padding, P.header.padding).color("header background", header.background, P.header.background);
        const line = await read(desk, S.header, "::after");
        h.color("header hairline", line?.background ?? null, P.headerLine.background).len("header hairline at the top", line?.opacity, P.headerLine.opacity, 0.01);
      }
      const title = await read(desk, S.title);
      if (h.has("header title", title)) {
        h.len("title size", title.fontSize, P.title.fontSize).len("title line height", title.lineHeight, P.title.lineHeight).len("title weight", title.fontWeight, P.title.fontWeight, 0).color("title color", title.color, P.title.color);
        h.len("title left", title.left, P.sidebar.width + P.header.padding[3]);
      }
      const model = await read(desk, S.model);
      if (h.has("header model line", model)) {
        h.len("model size", model.fontSize, P.model.fontSize).len("model line height", model.lineHeight, P.model.lineHeight).color("model color", model.color, P.model.color);
        h.ok(`the model line reads "${(await desk.locator(S.model).innerText()).trim()}"`, /mock-genui/.test(await desk.locator(S.model).innerText()));
      }
      const toolbar = await read(desk, S.toolbar);
      if (h.has("chat actions toolbar", toolbar)) h.len("toolbar gap", toolbar.gap, P.headerActions.gap);
      const share = await read(desk, S.share);
      if (h.has("Share button", share) && header) {
        h.len("Share width", share.width, P.headerButton.width).len("Share height", share.height, P.headerButton.height).color("Share color", share.color, P.headerButton.color);
        h.ok(`Share sits in the header (${round(share.top)} to ${round(share.bottom)})`, share.top >= header.top && share.bottom <= header.bottom);
        const icon = await read(desk, `${S.share} svg`);
        h.len("Share icon", icon?.width, P.headerIcon.width);
      }
      const headerFiles = await pathOf(desk, S.headerFiles);
      h.ok("the header Files button draws another icon than the prototype's folder", headerFiles === P.icons.files);
      h.ok("the header Files icon is a paperclip", headerFiles !== P.icons.attach && footFiles !== P.icons.attach);
      h.ok("the header and sidebar Files icons are the same drawing", headerFiles !== footFiles);
      step("header: 52px on the page color, the title (14.5/20 at 600) over the model line (12.5/16 in ink-3) beside the sidebar, Share and Files as 32px buttons with 18px icons", h.problems.length === 0, h.text());

      // Tooltips by rule: the collapse button's opens to the right over the empty top bar; Share and Files open below.
      const t = checker();
      const tipOf = async (selector) => {
        // A tooltip the pointer may enter closes as the pointer leaves its way, which takes more than one move.
        await desk.mouse.move(DESKTOP.width / 2, DESKTOP.height / 2, { steps: 8 });
        await desk.locator('[data-slot="tooltip-content"]').waitFor({ state: "detached", timeout: 3_000 }).catch(() => {});
        if ((await desk.locator(selector).count()) === 0) return null;
        await desk.locator(selector).hover({ timeout: 5_000 });
        // A tooltip that is closing stays in the page for its fade, so only an open one counts.
        const tip = desk.locator('[data-slot="tooltip-content"][data-state$="open"]').first();
        const shown = await tip.waitFor({ timeout: 3_000 }).then(() => true, () => false);
        if (!shown) {
          console.log(`no tooltip on ${selector}: ${JSON.stringify(await desk.locator('[data-slot="tooltip-content"]').evaluateAll((nodes) => nodes.map((node) => `${node.dataset.state} ${node.textContent}`)))}, trigger ${JSON.stringify(await desk.locator(selector).evaluate((node) => ({ state: node.dataset.state, expanded: node.getAttribute("aria-expanded"), hovered: node.matches(":hover") })))}`);
          return null;
        }
        await settled(desk);
        return { tip: await tip.boundingBox({ timeout: 3_000 }), text: (await tip.innerText({ timeout: 3_000 })).trim(), trigger: await desk.locator(selector).boundingBox({ timeout: 3_000 }) };
      };
      const box = (b) => b && { left: b.x, right: b.x + b.width, top: b.y, bottom: b.y + b.height };
      const tipOrNote = async (selector) => {
        try {
          return await tipOf(selector);
        } catch (error) {
          t.ok(`the tooltip of ${selector} could not be read: ${String(error.message).split("\n")[0]}`, false);
          return undefined;
        }
      };
      const close = await tipOrNote('aside button[aria-label="Close sidebar"]');
      if (close !== undefined && t.has("Close sidebar tooltip", close)) {
        t.ok(`the Close sidebar tooltip opens at ${Math.round(close.tip.x)}, not right of its button`, close.tip.x >= close.trigger.x + close.trigger.width);
        for (const [what, selector] of [["New chat", S.newChat], ["Search", S.search]]) {
          const row = (await desk.locator(selector).count()) ? await desk.locator(selector).boundingBox() : null;
          t.ok(`the Close sidebar tooltip covers the ${what} row`, !overlaps(box(close.tip), box(row)));
        }
      }
      for (const [what, selector, text] of [["Share", S.share, "Share"], ["Files", S.headerFiles, "Files in this chat"]]) {
        const tip = await tipOrNote(selector);
        if (tip === undefined || !t.has(`${what} tooltip`, tip)) continue;
        t.ok(`the ${what} tooltip opens above its button`, tip.tip.y >= tip.trigger.y + tip.trigger.height);
        t.ok(`the ${what} tooltip reads "${tip.text}"`, tip.text.startsWith(text));
      }
      await desk.mouse.move(DESKTOP.width - 20, DESKTOP.height / 2);
      step("tooltips: Close sidebar opens to the right, clear of New chat and Search; Share and Files in this chat open below", t.problems.length === 0, t.text());

      // The current destination.
      await goto(desk, "/settings");
      const d = checker();
      const currentPage = await read(desk, S.settings);
      if (d.has("Settings row", currentPage)) d.len("current destination weight", currentPage.fontWeight, P.current.fontWeight, 0).color("current destination color", currentPage.color, P.current.color);
      d.color("current destination fill", (await read(desk, S.settings, "::before"))?.background ?? null, P.indicator.background);
      step("foot: the current page's row has the selected fill, ink and weight 550", d.problems.length === 0, d.text());
      await shot("chat-1440-dark", desk);
    });

    // 2. Collapse to the rail and back: the panel slides by translate, the pane's parts move by transform and snap once,
    //    and nothing in the thread shifts.
    await part("rail", async () => {
      const desk = await open();
      await goto(desk, `/c/${openId}`);
      await settled(desk);
      await desk.evaluate(() => {
        window.__shifts = [];
        const describe = (node) => (node instanceof Element ? `${node.tagName.toLowerCase()}${node.getAttribute("data-slot") ? `[${node.getAttribute("data-slot")}]` : ""}${node.textContent ? ` "${node.textContent.trim().slice(0, 20)}"` : ""}` : String(node?.nodeName));
        const rect = (r) => `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`;
        // Where the composer, the first message and the header title are drawn, every frame.
        window.__frames = [];
        const parts = { composer: () => document.querySelector("textarea[data-chat-composer]")?.closest("form"), message: () => document.querySelector("[data-message-role]"), title: () => document.querySelector('[data-slot="header-title"]') };
        const sample = () => {
          window.__frames.push(Object.fromEntries(Object.entries(parts).map(([name, find]) => [name, Math.round((find()?.getBoundingClientRect().left ?? 0) * 10) / 10])));
          if (window.__frames.length < 600) requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
        new PerformanceObserver((list) => window.__shifts.push(...list.getEntries().map((entry) => ({ value: entry.value, sources: entry.sources.map((source) => `${describe(source.node)} ${rect(source.previousRect)} to ${rect(source.currentRect)}`) })))).observe({ type: "layout-shift" });
      });
      const c = checker();
      const collapse = desk.locator('aside button[aria-label="Close sidebar"]');
      if (!c.has("Close sidebar", await collapse.count())) {
        step("rail: collapse moves the panel and the pane by transform", false, c.text());
        return;
      }
      const records = await motion(desk, "[data-pane-move], aside [data-slot='sidebar-panel']", () => collapse.click(), (list) => list.some((record) => record.pane));
      const panelSlide = records.find((record) => record.target === "sidebar-panel" && record.name === "translate");
      c.timing("panel slide", timed(panelSlide), P.panelMotion.translate);
      for (const [kind, want] of [["full", P.paneMove.find((move) => move.target === "hd-left")], ["half", P.paneMove.find((move) => move.target === "thread-frame")]]) {
        const moved = records.filter((record) => record.pane === kind);
        if (!c.has(`a pane part marked data-pane-move="${kind}" that moves`, moved.length)) continue;
        for (const record of moved) {
          c.timing(`${kind} pane move`, timed(record), { duration: want.duration, easing: want.easing });
          const dx = parseFloat(/translateX\(([-\d.]+)px\)/.exec(record.last?.transform ?? "")?.[1] ?? "NaN");
          c.len(`${kind} pane move distance`, dx, want.dx);
        }
      }
      await eventually(() => desk.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getComputedTiming().activeDuration !== Infinity).length), (count) => count === 0, { timeoutMs: 3_000, what: "the collapse to end" });
      const [shifts, frames] = await desk.evaluate(() => [window.__shifts, window.__frames]);
      const said = shifts.map((shift) => `${shift.value.toExponential(2)}: ${shift.sources.join(", ")}`).join("; ");
      console.log(`collapse layout shifts: ${shifts.length}${said ? ` (${said})` : ""}`);
      // A part that is moved by transform and then snapped to its new place shows no jump between two frames: the
      // largest step is the motion's own, well under the 104px a snap without the motion would take.
      const steps = Object.fromEntries(["composer", "message", "title"].map((name) => [name, largestStep(frames, name)]));
      console.log(`collapse largest step between frames: ${JSON.stringify(steps)} over ${frames.length} frames`);
      for (const problem of frameProblems(frames, Math.abs(P.paneMove[0].dx) / 2)) c.ok(problem, false);
      // Every shift Chromium reports must come from a part whose drawn place did not change: the composer inside the
      // thread's sticky footer is reported at its layout place under the moved page, not where it is drawn.
      const unexplained = shifts.filter((shift) => shift.sources.some((source) => !/^form /.test(source)));
      c.ok(`the collapse shifted the layout ${unexplained.length} times outside the composer (${said})`, unexplained.length === 0);
      const panel = await read(desk, S.panel);
      if (c.has("sidebar panel", panel)) c.len("rail width (the panel's visible edge)", panel.right, P.rail.width);
      const expand = await read(desk, 'aside button[aria-label="Open sidebar"]');
      if (c.has("Open sidebar in the rail", expand)) c.len("rail toggle left", expand.left, P.rail.collapsePlace.left);
      const square = await read(desk, S.settings, "::before");
      c.len("rail Settings square", square?.width, P.rail.item.width);
      const list = await read(desk, S.list);
      if (c.has("chat list", list)) c.len("chat list in the rail", list.opacity, P.rail.listOpacity, 0.01).ok("the chat list in the rail is not inert", list.inert);
      const title = await read(desk, S.title);
      if (c.has("header title", title)) c.len("title left beside the rail", title.left, P.rail.titleLeft);
      const settingsLink = await read(desk, S.settings);
      c.ok("the rail's Settings link is inert or hidden", settingsLink && !settingsLink.inert);
      // A rail row's tooltip opens to the right of its square.
      if (await desk.locator(S.newChat).count()) await desk.locator(S.newChat).hover({ timeout: 5_000 });
      const tip = desk.locator('[data-slot="tooltip-content"][data-state$="open"]').first();
      if (await tip.waitFor({ timeout: 3_000 }).then(() => true, () => false)) {
        const [tipBox, searchBox, icon] = [await tip.boundingBox(), await desk.locator(S.search).boundingBox(), await desk.locator(`${S.newChat} svg`).boundingBox()];
        // The prototype opens a rail tooltip beside the row's icon (js/tooltip.js), by the gap the fixture holds.
        c.len("rail New chat tooltip from its icon", tipBox.x - (icon.x + icon.width), P.rail.tooltipGap, 1);
        c.ok("the rail New chat tooltip covers Search", !overlaps({ left: tipBox.x, right: tipBox.x + tipBox.width, top: tipBox.y, bottom: tipBox.y + tipBox.height }, searchBox && { left: searchBox.x, right: P.rail.width, top: searchBox.y, bottom: searchBox.y + searchBox.height }));
      } else c.ok("no tooltip on the rail's New chat", false);
      await desk.mouse.move(DESKTOP.width - 20, DESKTOP.height / 2);
      await settled(desk);
      await shot("sidebar-collapsed-1440-dark", desk);
      step("rail: collapse slides the panel to a 56px rail by translate, moves the pane's parts by transform (half and full), shifts nothing, and the rail's tooltips open to the right", c.problems.length === 0, c.text());
      const back = desk.locator('aside button[aria-label="Open sidebar"]');
      if (await back.count()) await back.click();
    });

    // 3. The command palette at 1440.
    await part("palette", async () => {
      const desk = await open();
      await goto(desk, `/c/${openId}`);
      const c = checker();
      const dialog = desk.getByRole("dialog", { name: "Command palette" });
      const enter = await motion(desk, '[data-slot="dialog-content"], [data-slot="dialog-overlay"]', () => desk.keyboard.press("Control+k"), (list) => list.length >= 2);
      await dialog.waitFor({ timeout: 10_000 });
      await desk.locator("[cmdk-input]").waitFor({ timeout: 10_000 });
      await settled(desk);
      const surface = await read(desk, S.palette);
      if (c.has("palette", surface)) {
        c.len("palette width", surface.width, P.palette.parts.place.width).len("palette top", surface.top, P.palette.parts.place.top).len("palette radius", surface.radius, P.palette.parts.surface.radius);
        c.color("palette surface", surface.background, P.palette.parts.surface.background);
      }
      const content = enter.find((record) => record.target === "dialog-content");
      c.timing("palette in", timed(content), P.palette.enter.opacity);
      c.len("palette starts at scale", scaleValue(content?.enter.scale), P.palette.rest.scale, 0.001);
      c.timing("scrim in", timed(enter.find((record) => record.target === "dialog-overlay")), P.palette.backdrop.enter.opacity);
      const row = await read(desk, '[data-slot="palette-search"]');
      if (c.has("palette search row", row)) c.len("search row height", row.height, P.palette.parts.input.height).lens("search row padding", row.padding, P.palette.parts.input.padding).len("search row gap", row.gap, P.palette.parts.input.gap);
      const icon = await read(desk, '[data-slot="palette-search"] svg');
      if (c.has("search icon", icon)) c.len("search icon", icon.width, P.palette.parts.icon.width).color("search icon color", icon.color, P.palette.parts.icon.color);
      const input = await read(desk, "[cmdk-input]");
      if (c.has("search field", input)) c.len("field size", input.fontSize, FIXTURE.parts.palette.field.fontSize).color("caret", input.caret ?? [0, 0, 0, 0], P.palette.parts.caret);
      const list = await read(desk, "[cmdk-list]");
      if (c.has("palette list", list)) c.lens("list padding", list.padding, P.palette.parts.list.padding);
      const heading = await read(desk, "[cmdk-group-heading]");
      if (c.has("group label", heading)) c.len("label size", heading.fontSize, P.palette.parts.label.fontSize).lens("label padding", heading.padding, P.palette.parts.label.padding).color("label color", heading.color, P.palette.parts.label.color);
      const item = await read(desk, "[cmdk-item]");
      if (c.has("palette row", item)) {
        c.len("row height", item.height, P.palette.parts.row.height).lens("row padding", item.padding, P.palette.parts.row.padding).len("row radius", item.radius, P.palette.parts.row.radius).len("row gap", item.gap, P.palette.parts.row.gap);
        c.color("row text", item.color, P.palette.parts.row.color);
      }
      const selected = await read(desk, '[cmdk-item][data-selected="true"]');
      c.color("selected row fill", selected?.background ?? null, P.palette.parts.selected.background);
      // The final pass: the shortcut in the selected row is text on the selected fill, and reads at 4.5:1 or more.
      const hint = await read(desk, '[cmdk-item][data-selected="true"] [data-slot="kbd"]');
      if (c.has("selected row shortcut", hint) && selected && surface) {
        const ratio = contrast(hint.color, composite(selected.background, surface.background));
        c.ok(`the shortcut in the selected row reads ${ratio.toFixed(2)}:1, under 4.5:1`, ratio >= 4.5);
      }
      const rowIcon = await read(desk, "[cmdk-item] svg");
      if (c.has("row icon", rowIcon)) c.len("row icon", rowIcon.width, P.palette.parts.rowIcon.width).color("row icon color", rowIcon.color, P.palette.parts.rowIcon.color);
      const headings = await desk.locator("[cmdk-group-heading]").allInnerTexts();
      c.ok(`the group labels read ${JSON.stringify(headings)}`, headings[0] === "Actions" && headings[1] === "Chats");
      await shot("palette-1440-dark", desk);
      await desk.locator("[cmdk-input]").fill("zzqqxxnothing");
      const empty = desk.locator("[cmdk-empty]");
      if (await empty.waitFor({ timeout: 10_000 }).then(() => true, () => false)) {
        const read2 = await read(desk, "[cmdk-empty]");
        c.lens("No results padding", read2.padding, P.paletteEmpty.padding).color("No results color", read2.color, P.paletteEmpty.color);
      } else c.ok("No results did not show", false);
      const exit = await motion(desk, '[data-slot="dialog-content"], [data-slot="dialog-overlay"]', () => desk.keyboard.press("Escape"), (list) => list.length >= 2);
      c.timing("palette out", timed(exit.find((record) => record.target === "dialog-content")), P.palette.exit.opacity);
      c.timing("scrim out", timed(exit.find((record) => record.target === "dialog-overlay")), P.palette.backdrop.exit.opacity);
      step("palette: 640 wide, radius 16, 14dvh from the top, a 56px search row, 40px rows with Actions and Chats labels, in from 0.98 over 160ms and out over 110ms", c.problems.length === 0, c.text());
    });

    // 4. The toast at 1440: 12px over the composer, rising 60% of its height over 320ms and leaving over 220ms.
    await part("toast", async () => {
      const desk = await open();
      await goto(desk, `/c/${openId}`);
      const c = checker();
      const trigger = desk.locator(`aside [data-chat-row="${otherId}"] button[aria-label^="Actions for"]`);
      await desk.locator(`aside [data-chat-row="${otherId}"]`).hover();
      await trigger.click();
      await desk.getByRole("menuitem", { name: "Delete" }).waitFor();
      await settled(desk);
      await desk.mouse.move(DESKTOP.width / 2, DESKTOP.height - 40);
      const enter = await motion(desk, "[data-undo-toast]", () => desk.getByRole("menuitem", { name: "Delete" }).click());
      const toast = desk.getByRole("status").filter({ hasText: "Chat deleted" });
      await toast.waitFor({ timeout: 5_000 });
      await desk.locator("[data-undo-toast]").hover();
      await settled(desk);
      const surface = await read(desk, "[data-undo-toast]");
      if (c.has("toast", surface)) {
        c.len("toast radius", surface.radius, P.toast.surface.radius).lens("toast padding", surface.padding, P.toast.surface.padding).len("toast min width", surface.minWidth, P.toast.surface.width).len("toast gap", surface.gap, P.toast.surface.gap);
        c.len("toast text", surface.fontSize, P.toast.surface.fontSize).color("toast surface", surface.background, P.toast.surface.background).shadow("toast shadow", surface.boxShadow, P.toast.surface.boxShadow);
        const form = await desk.evaluate(() => {
          const rect = document.querySelector("textarea[data-chat-composer]")?.closest("form")?.getBoundingClientRect();
          return rect ? { top: rect.top, center: rect.left + rect.width / 2 } : null;
        });
        if (c.has("composer form", form)) c.len("toast over the composer", form.top - surface.bottom, P.toast.gap, 1).len("toast centered on the composer", surface.left + surface.width / 2 - form.center, P.toast.centerOff, 1);
      }
      const undo = await read(desk, "[data-undo-toast] button");
      if (c.has("Undo", undo)) c.len("Undo height", undo.height, P.toast.action.height);
      const rise = enter.find((record) => record.name !== "opacity");
      c.timing("toast in", timed(rise), P.toast.motion.transform);
      const travel = (rise?.first?.translate ?? "").split(/\s+/)[1] ?? "";
      c.ok(`the toast rises from ${travel || "nowhere"}, not 60% of its height`, travel.endsWith("%") && Math.abs(parseFloat(travel) - P.toast.rise * 100) < 0.5);
      await shot("toast-1440-dark", desk);
      const exit = await motion(desk, "[data-toast-exit]", () => desk.locator("[data-undo-toast]").getByRole("button", { name: "Undo" }).click());
      c.timing("toast out", timed(exit[0]), P.toast.leaving.opacity);
      await eventually(() => desk.locator(`aside [data-chat-row="${otherId}"]`).count(), (count) => count === 1, { timeoutMs: 5_000, what: "Undo to bring the row back" });
      step("toast: radius 12, padding 8 6 8 14, at least 260 wide, 12px over the composer and centered on it, a 28px Undo, rising 60% over 320ms and leaving over 220ms", c.problems.length === 0, c.text());
    });

    // 5. The phone: the 48px header, the drawer over its scrim, the palette 8px from the top, the toast 56px from the top.
    await part("phone", async () => {
      const phone = await open({ viewport: PHONE, hasTouch: true, isMobile: true });
      await goto(phone, `/c/${openId}`);
      const c = checker();
      const header = await read(phone, S.header);
      if (c.has("chat header", header)) c.len("phone header height", header.height, P.phone.header.height).lens("phone header padding", header.padding, P.phone.header.padding);
      const title = await read(phone, S.title);
      if (c.has("header title", title)) c.len("phone title size", title.fontSize, P.phone.title.fontSize);
      for (const name of ["Open sidebar", "Share", "Files", "New chat"]) {
        const button = phone.locator(S.header).getByRole("button", { name, exact: true });
        const b = (await button.count()) ? await button.first().boundingBox() : null;
        if (c.has(`phone header ${name}`, b)) c.len(`phone ${name} width`, b.width, P.phone.button.width).len(`phone ${name} height`, b.height, P.phone.button.height);
      }
      const opener = phone.getByRole("button", { name: "Open sidebar", exact: true });
      const enter = await motion(phone, '[role="dialog"], [data-slot="dialog-overlay"]', () => opener.click(), (list) => list.length >= 2);
      const drawer = phone.getByRole("dialog", { name: "Chats" });
      await drawer.waitFor({ timeout: 10_000 });
      await settled(phone);
      const box = await drawer.boundingBox();
      c.len("drawer width", box?.width, P.phone.drawer.sidebar.width);
      const top = await read(phone, '[role="dialog"] [data-slot="sidebar-top"]');
      if (c.has("drawer top bar", top)) c.len("drawer top bar", top.height, P.phone.drawer.top.height);
      const overlay = await read(phone, '[data-slot="dialog-overlay"]');
      if (c.has("scrim", overlay)) c.color("scrim", overlay.background, P.phone.drawer.scrim.background);
      const panel = enter.find((record) => record.target !== "dialog-overlay");
      c.timing("drawer in", timed(panel), P.phone.drawer.enter.translate).timing("scrim in", timed(enter.find((record) => record.target === "dialog-overlay")), P.phone.drawer.scrimEnter.opacity);
      await shot("drawer-open-375-dark", phone);
      const exit = await motion(phone, '[role="dialog"], [data-slot="dialog-overlay"]', () => phone.keyboard.press("Escape"), (list) => list.length >= 2);
      c.timing("drawer out", timed(exit.find((record) => record.target !== "dialog-overlay")), P.phone.drawer.exit.translate).timing("scrim out", timed(exit.find((record) => record.target === "dialog-overlay")), P.phone.drawer.scrimExit.opacity);
      await drawer.waitFor({ state: "detached", timeout: 5_000 });

      await openDrawer(phone);
      await phone.getByRole("dialog", { name: "Chats" }).getByRole("button", { name: /^Search/ }).click();
      const palette = phone.getByRole("dialog", { name: "Command palette" });
      await palette.waitFor({ timeout: 10_000 });
      await settled(phone);
      const palBox = await read(phone, S.palette);
      c.len("phone palette top", palBox?.top, P.phone.palette.top);
      await shot("palette-375-dark", phone);
      await phone.keyboard.press("Escape");
      await palette.waitFor({ state: "detached", timeout: 5_000 });
      step("phone: a 48px header with 40px buttons, the drawer min(304px, 86vw) over the scrim in over 320ms and out over 220ms, a 56px top bar, the palette 8px from the top", c.problems.length === 0, c.text());
    });

    // 6. The live dot on the open chat's row while its reply is written.
    await part("live dot", async () => {
      const desk = await open();
      const { id } = await (await desk.request.post(`${origin}/api/chats`)).json();
      ids.push(id);
      await goto(desk, `/c/${id}`);
      const composer = desk.getByPlaceholder("Ask anything");
      await eventually(() => composer.isEnabled(), Boolean, { timeoutMs: 15_000, what: "the composer" });
      await composer.fill("[qa:slow-long] Shell live dot");
      await composer.press("Enter");
      await desk.waitForURL(/\/c\/[0-9a-f-]{36}$/, { timeout: 15_000 });
      const live = new URL(desk.url()).pathname.split("/").pop();
      if (!ids.includes(live)) ids.push(live);
      const c = checker();
      const dot = `aside [data-chat-row="${live}"] [data-slot="live-dot"]`;
      const shown = await desk.locator(dot).waitFor({ timeout: 15_000 }).then(() => true, () => false);
      if (c.has("live dot on the open chat's row", shown)) {
        const [part, row] = [await read(desk, dot), await read(desk, `aside [data-chat-row="${live}"]`)];
        c.len("dot size", part.width, P.live.width).len("dot from the row's end", row.right - part.right, P.live.right).color("dot color", part.background, P.live.background);
      }
      await desk.getByRole("button", { name: "Stop", exact: true }).click().catch(() => {});
      const gone = await desk.locator(dot).waitFor({ state: "detached", timeout: 15_000 }).then(() => true, () => false);
      c.ok("the dot stays after the reply stops", gone);
      step("live dot: a 6px accent dot 12px from the row's end while the open chat writes a reply, gone after", c.problems.length === 0, c.text());
    });

    // 7. Every size: nothing scrolls sideways, overlaps or clips, touch targets hold 40px, focus rings stay inside the
    //    window, and the palette and the row menu open inside it.
    await part("sizes", async () => {
      const sizes = [...WIDTHS.flatMap((width) => HEIGHTS.map((height) => ({ width, height, textSize: "md" }))), ...WIDTHS.map((width) => ({ width, height: 812, textSize: "xl" }))];
      const failures = [];
      for (const size of sizes) {
        await prefs({ ...BASE, textSize: size.textSize });
        const phone = size.width <= 720;
        const sizer = await open({ viewport: { width: size.width, height: size.height }, ...(phone ? { hasTouch: true, isMobile: true } : {}) });
        const problems = [];
        try {
          await goto(sizer, `/c/${openId}`);
          problems.push(...(await sizer.evaluate(auditShell, { touch: phone ? TOUCH_TARGET : 0 })));
          if (phone) {
            await openDrawer(sizer);
            problems.push(...(await sizer.evaluate(auditShell, { touch: TOUCH_TARGET, scope: '[role="dialog"]' })).map((problem) => `drawer: ${problem}`));
            await sizer.keyboard.press("Escape");
            await sizer.getByRole("dialog", { name: "Chats" }).waitFor({ state: "detached", timeout: 5_000 });
          }
          await sizer.keyboard.press("Control+k");
          await sizer.getByRole("dialog", { name: "Command palette" }).waitFor({ timeout: 10_000 });
          await settled(sizer);
          problems.push(...(await sizer.evaluate(auditFloating, S.palette)).map((problem) => `palette: ${problem}`));
          await sizer.keyboard.press("Escape");
          await sizer.getByRole("dialog", { name: "Command palette" }).waitFor({ state: "detached", timeout: 5_000 });
          if (phone) await openDrawer(sizer);
          const menuButton = sizer.locator(`${phone ? '[role="dialog"]' : "aside"} [data-chat-row="${openId}"] button[aria-label^="Actions for"]`);
          await menuButton.scrollIntoViewIfNeeded();
          await menuButton.click();
          const menu = phone ? '[data-slot="sheet-content"]' : '[data-slot="dropdown-menu-content"]';
          await sizer.locator(menu).waitFor({ timeout: 5_000 });
          await settled(sizer);
          problems.push(...(await sizer.evaluate(auditFloating, menu)).map((problem) => `row menu: ${problem}`));
          await sizer.keyboard.press("Escape");
        } catch (error) {
          problems.push(String(error.message).split("\n")[0]);
        } finally {
          await sizer.context().close();
        }
        const label = `${size.width}x${size.height} ${size.textSize}`;
        if (problems.length) failures.push(`${label}: ${problems.slice(0, 4).join("; ")}`);
        console.log(`sizes ${label}: ${problems.length ? problems.join("; ") : "ok"}`);
      }
      step(`sizes: the shell scrolls nowhere sideways, overlaps and clips nothing, keeps ${TOUCH_TARGET}px touch targets and its focus rings inside the window, and opens the palette and the row menu inside it, at ${sizes.length} sizes`, failures.length === 0, failures.slice(0, 6).join(" | "));
    });

    // 9. Touch: every row shows its menu button at a 44px target, a tap on it opens that row's menu, and a tap on the
    //    rest of the row opens the chat. No button is left that takes a tap and is not drawn.
    await part("touch rows", async (c) => {
      const phone = await open({ viewport: PHONE, hasTouch: true, isMobile: true });
      if (process.env.DESIGN_SHELL_THROTTLE) await (await phone.context().newCDPSession(phone)).send("Emulation.setCPUThrottlingRate", { rate: Number(process.env.DESIGN_SHELL_THROTTLE) });
      await goto(phone, `/c/${openId}`);
      const drawer = await openDrawer(phone);
      // The drawer is at rest (slid in, not drawn mid-slide) before any tap is placed on a row.
      await eventually(() => drawer.boundingBox(), (box) => Boolean(box) && Math.abs(box.x) < 0.5, { timeoutMs: 10_000, what: "the drawer to slide in" });
      const sheet = phone.locator('[data-slot="sheet-content"]');
      const row = (id) => drawer.locator(`[data-chat-row="${id}"]`);
      const endOf = async (id) => {
        const box = await row(id).boundingBox({ timeout: 10_000 });
        if (!box) throw new Error(`the row ${id} has no box in the drawer`);
        return { x: box.width - 10, y: box.height / 2 };
      };
      for (const [what, id] of [["the open chat's row", openId], ["a row that is not open", otherId]]) {
        c.ok(`the drawer is open for ${what}`, await drawer.isVisible());
        const button = row(id).locator('button[aria-label^="Actions for"]');
        const shown = await button.evaluate((node) => Number(getComputedStyle(node).opacity), undefined, { timeout: 10_000 }).catch(() => null);
        c.ok(`${what} shows its menu button (opacity ${shown})`, shown !== null && shown >= 0.5);
        const target = await button.evaluate((node) => {
          const after = getComputedStyle(node, "::after");
          const box = node.getBoundingClientRect();
          return { width: Math.max(box.width, parseFloat(after.width) || 0), height: Math.max(box.height, parseFloat(after.height) || 0) };
        }, undefined, { timeout: 10_000 }).catch(() => ({ width: 0, height: 0 }));
        c.ok(`${what} has a ${round(target.width)}x${round(target.height)} touch target, 44x44 needed`, target.width >= 43.5 && target.height >= 43.5);
        // A tap at the right end of the row hits the button, and opens the menu of that row.
        const position = await endOf(id);
        const before = await phone.evaluate(tapProbe, { id, position });
        await row(id).tap({ position, timeout: 10_000 }).catch((error) => c.ok(`the tap at the right end of ${what} could not land: ${String(error.message).split("\n")[0]}`, false));
        const opened = await sheet.waitFor({ timeout: 5_000 }).then(() => true, () => false);
        c.ok(`a tap at the right end of ${what} opens its menu and leaves the page where it is`, opened && new URL(phone.url()).pathname === `/c/${openId}`);
        if (!opened) {
          // Escape would close the drawer and hide this failure behind the next row's missing box.
          c.ok(`before the tap ${JSON.stringify(before)}; after it ${JSON.stringify(await phone.evaluate(tapProbe, { id, position }))}`, false);
          await shot("touch-rows-no-menu", phone).catch(() => {});
          break;
        }
        // A person presses Escape on a menu they see open, after it slides in. For a frame or two after the sheet takes
        // focus, the drawer under it still holds Radix's Escape listener, and an Escape then closes the drawer: 4 of 4
        // times at once or one frame later, 0 of 4 four frames later. A fast CI runner sent it inside that window.
        const focused = await eventually(() => phone.evaluate(() => Boolean(document.activeElement?.closest('[data-slot="sheet-content"]'))), Boolean, { timeoutMs: 5_000, what: "the menu to take focus" }).then(() => true, () => false);
        c.ok(`the menu of ${what} takes focus`, focused);
        await settled(phone);
        await phone.evaluate(watchEscape);
        await phone.keyboard.press("Escape");
        await sheet.waitFor({ state: "detached", timeout: 5_000 }).catch(() => {});
        await settled(phone);
        const kept = await drawer.isVisible();
        c.ok(`Escape closes the menu of ${what} and keeps the drawer open`, kept);
        if (!kept) {
          c.ok(`after Escape ${JSON.stringify(await phone.evaluate(escapeReport))}`, false);
          await shot("touch-rows-escape", phone).catch(() => {});
          break;
        }
      }
      // A tap on the rest of the row opens that chat.
      await row(otherId).tap({ position: { x: 60, y: 20 }, timeout: 10_000 }).catch((error) => c.ok(`the tap on a row's title could not land: ${String(error.message).split("\n")[0]}`, false));
      const landed = await eventually(() => phone.evaluate(() => location.pathname), (path) => path === `/c/${otherId}`, { timeoutMs: 10_000, what: "the tap to open the chat" }).then(() => true, () => false);
      c.ok("a tap on a row's title opens that chat", landed);
      step("touch rows: every row shows a 44px menu button that a tap opens, and a tap on the title opens the chat", c.problems.length === 0, c.text());
    });

    // 10. One phone step: the sidebar, the open button, the pane's offset and the page's margin agree at 720 and 721 at
    //     the default text size, and at 800 with a 20px browser default text size, where rem media queries move.
    await part("breakpoint", async () => {
      const layout = (target) =>
        target.evaluate(() => {
          const shown = (node) => Boolean(node) && getComputedStyle(node).display !== "none";
          const shell = document.querySelector('[data-slot="app-shell"]');
          // A page root takes the offset as its margin; a frame's thread column moves by half of it.
          const content = document.querySelector("#content > :not([data-pane-frame])");
          const column = document.querySelector("#content > [data-pane-frame] .thread-column");
          return {
            sidebar: shown(document.querySelector("aside")),
            opener: shown(document.querySelector('[data-slot="chat-header"] button[aria-label="Open sidebar"]')),
            offset: getComputedStyle(shell).getPropertyValue("--offset").trim(),
            margin: content ? parseFloat(getComputedStyle(content).marginInlineStart) : 2 * (parseFloat(getComputedStyle(column).translate) || 0),
          };
        });
      const cases = [
        { width: 720, defaultSize: 16, phone: true },
        { width: 721, defaultSize: 16, phone: false },
        { width: 800, defaultSize: 20, phone: true },
        { width: 902, defaultSize: 20, phone: false },
      ];
      const c = checker();
      for (const { width, defaultSize, phone } of cases) {
        const target = await open({ viewport: { width, height: 900 } });
        const cdp = await target.context().newCDPSession(target);
        await cdp.send("Page.setFontSizes", { fontSizes: { standard: defaultSize, fixed: defaultSize } });
        await goto(target, `/c/${openId}`);
        const got = await layout(target);
        const what = `${width}px wide, default text ${defaultSize}px`;
        c.ok(`${what}: ${phone ? "phone" : "desktop"} layout expected, got sidebar ${got.sidebar ? "shown" : "hidden"}, open button ${got.opener ? "shown" : "hidden"}, offset ${got.offset}, page margin ${got.margin}px`, got.sidebar === !phone && got.opener === phone && (got.offset === "0px") === phone && (got.margin === 0) === phone);
        await target.context().close();
      }
      // Resizing across the step with the drawer open leaves no modal over the desktop layout.
      const resized = await open({ viewport: { width: 720, height: 900 } });
      await goto(resized, `/c/${openId}`);
      await openDrawer(resized);
      await resized.setViewportSize({ width: 721, height: 900 });
      const closed = await resized.getByRole("dialog", { name: "Chats" }).waitFor({ state: "detached", timeout: 5_000 }).then(() => true, () => false);
      c.ok("resizing from 720 to 721 with the drawer open closes the drawer", closed);
      // The overlay fades out and the body takes pointer events back after the drawer leaves, so this waits for that end
      // state and reports what still blocks the page if it never comes.
      const blocker = () =>
        resized.evaluate(() => {
          const hit = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
          if (hit?.closest('[data-slot="dialog-overlay"], [data-radix-dialog-overlay]')) return "an overlay at the page's center";
          return getComputedStyle(document.body).pointerEvents === "none" ? "pointer-events: none on the body" : "";
        });
      const blocked = await eventually(blocker, (found) => found === "", { timeoutMs: 5_000, what: "the page to take pointer events after the resize" }).then(
        () => "",
        (error) => String(error.message),
      );
      c.ok(`nothing covers or blocks the page after the resize${blocked ? `: ${blocked}` : ""}`, blocked === "");
      step("breakpoint: the sidebar, the open button, the offset and the page margin switch together at 721px, also at a 20px browser text size", c.problems.length === 0, c.text());
    });

    // 11. The first run keeps its own page: only the pane's positioning is the shell's.
    await part("first run", async () => {
      const memberContext = await signInMember();
      contexts.push(memberContext);
      const member = await memberContext.newPage();
      await goto(member, `/c/${randomUUID()}?new`);
      const c = checker();
      const main = member.locator("main");
      const heading = main.getByRole("heading", { level: 1 });
      const text = await heading.first().innerText({ timeout: 10_000 }).catch(() => "");
      c.ok(`the first-run page has its heading (got "${text}")`, /Connect a provider|Choose a model|Provider unavailable/.test(text));
      // Slice 32 gave the first run the page frame and a 22px title, and took its drawing away (design-entry checks the rest).
      const style = await heading.first().evaluate((node) => ({ size: parseFloat(getComputedStyle(node).fontSize), weight: Number(getComputedStyle(node).fontWeight) })).catch(() => null);
      c.ok(`the heading is the 22px page title at weight 650 (got ${style?.size}px at ${style?.weight})`, style?.size === 22 && style?.weight === 650);
      c.ok("the first run is not in the page frame", (await main.locator("[data-page-frame] [data-first-run]").count()) === 1);
      step("first run: the setup page keeps its heading and form in the page frame while the shell offsets it", c.problems.length === 0, c.text());
    });

    // 12. Expanding from the rail: a long title stays clear of Share and Files, and a reversal starts where the title is.
    await part("rail expand", async () => {
      const { id: longId } = await (await page.request.post(`${origin}/api/chats`)).json();
      ids.push(longId);
      await page.goto(`${origin}/c/${longId}`);
      await send(page, "[qa:plain] Shell long title");
      await page.request.patch(`${origin}/api/chats/${longId}`, { data: { title: "A chat title that runs on across the whole header and then some more words past that ".repeat(2).slice(0, 120) } });
      const desk = await open({ viewport: { width: 1024, height: 800 } });
      await goto(desk, `/c/${longId}`);
      const c = checker();
      const toggle = '(document.querySelector(\'aside button[aria-label="Open sidebar"]\') ?? document.querySelector(\'aside button[aria-label="Close sidebar"]\'))';
      await desk.locator('aside button[aria-label="Close sidebar"]').click();
      await settled(desk);
      await eventually(() => desk.locator("[data-slot='app-shell']").getAttribute("data-pane"), (pane) => pane === "rail", { timeoutMs: 5_000, what: "the rail" });
      const frames = await desk.evaluate(
        (toggleSource) =>
          new Promise((resolve) => {
            const title = document.querySelector('[data-slot="header-left"]');
            const bar = document.querySelector('[role="toolbar"][aria-label="Chat actions"]');
            const out = [];
            // eslint-disable-next-line no-eval
            eval(toggleSource).click();
            const tick = () => {
              out.push({ right: title.getBoundingClientRect().right, bar: bar.getBoundingClientRect().left });
              const running = document.getAnimations().some((animation) => animation.playState === "running" && animation.effect?.getComputedTiming().activeDuration !== Infinity);
              if (running && out.length < 120) requestAnimationFrame(tick);
              else resolve(out);
            };
            requestAnimationFrame(tick);
          }),
        toggle,
      );
      const worst = Math.max(...frames.map((frame) => frame.right - frame.bar));
      c.ok(`the title's box passes ${round(worst)}px under Share and Files while the sidebar opens (${frames.length} frames)`, frames.length >= 2 && worst <= 0.5);
      await settled(desk);
      await eventually(() => desk.locator("[data-slot='app-shell']").getAttribute("data-pane"), (pane) => pane === "full", { timeoutMs: 5_000, what: "the full pane" });
      // A reversal part of the way through the slide: the title does not move in the click, from either pane.
      for (const start of ["full", "rail"]) {
        const pane = () => desk.locator("[data-slot='app-shell']").getAttribute("data-pane");
        if ((await pane()) !== start) {
          await desk.evaluate((source) => eval(source).click(), toggle);
          await settled(desk);
          await eventually(pane, (value) => value === start, { timeoutMs: 5_000, what: `the ${start} pane` });
        }
        const before = await desk.evaluate(() => document.querySelector('[data-slot="header-left"]').getBoundingClientRect().left);
        await desk.evaluate((source) => eval(source).click(), toggle);
        const moved = await eventually(() => desk.evaluate(() => document.querySelector('[data-slot="header-left"]').getBoundingClientRect().left), (left) => Math.abs(left - before) > 30, { timeoutMs: 3_000, what: "the slide to get going" }).then(() => true, () => false);
        // React applies the click in a microtask, so the title is read after two, still before the next frame.
        const jump = await desk.evaluate(async (source) => {
          const left = () => document.querySelector('[data-slot="header-left"]').getBoundingClientRect().left;
          const drawn = left();
          eval(source).click();
          await Promise.resolve();
          await Promise.resolve();
          return Math.abs(left() - drawn);
        }, toggle);
        c.ok(`reversing the slide from the ${start} pane midway (${moved ? "after the title moved" : "the title never moved"}) moves the title ${round(jump)}px at once`, moved && jump <= 1);
        await settled(desk);
        await eventually(pane, (value) => value === start, { timeoutMs: 5_000, what: `the ${start} pane back` });
      }
      step("rail expand: the title stays clear of Share and Files while the sidebar opens, and a reversal midway starts from where the title is", c.problems.length === 0, c.text());
    });

    // 13. A row pressed while hovered shows the pressed fill, not the hover fill.
    await part("press", async () => {
      const desk = await open();
      await goto(desk, `/c/${openId}`);
      const c = checker();
      for (const [what, selector] of [["New chat", S.newChat], ["Search", S.search], ["a chat row", `aside a[data-chat-link="${otherId}"]`]]) {
        await desk.locator(selector).hover();
        await settled(desk);
        const hover = (await read(desk, selector, "::before"))?.background;
        await desk.mouse.down();
        await settled(desk);
        const pressed = (await read(desk, selector, "::before"))?.background;
        c.color(`${what} pressed fill`, pressed ?? null, TOKENS["--fill-press"]);
        c.ok(`${what} shows the hover fill ${hover?.join(",")} while pressed`, !hover || !pressed || !closeColor(hover, pressed));
        await desk.mouse.move(DESKTOP.width - 20, DESKTOP.height / 2);
        await desk.mouse.up();
      }
      step("press: New chat, Search and a chat row show the pressed fill over the hover fill", c.problems.length === 0, c.text());
    });

    // 14. The header's hairline follows the thread's own vertical scroll, not a code block's sideways scroll, and the
    //     scroll handler reads no computed style.
    await part("header line", async () => {
      const desk = await open();
      await goto(desk, `/c/${openId}`);
      const result = await desk.evaluate(async () => {
        const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const header = document.querySelector('[data-slot="chat-header"]');
        const line = () => Number(getComputedStyle(header, "::after").opacity);
        const scroller = [...document.querySelectorAll("#content *")].find((node) => ["auto", "scroll"].includes(getComputedStyle(node).overflowY) && node.clientHeight > 100);
        if (!scroller) return { error: "no vertical scroller in the page" };
        const spacer = document.createElement("div");
        spacer.style.cssText = "height:3000px;flex:none";
        scroller.append(spacer);
        scroller.scrollTop = 60;
        await frame();
        const scrolled = line();
        const wide = document.createElement("div");
        wide.style.cssText = "overflow-x:auto;width:80px;flex:none";
        wide.innerHTML = '<div style="width:2000px;height:10px"></div>';
        scroller.append(wide);
        wide.scrollLeft = 300;
        await frame();
        const afterSideways = line();
        const original = window.getComputedStyle;
        let rootReads = 0;
        window.getComputedStyle = (node, ...rest) => {
          if (node === document.documentElement) rootReads += 1;
          return original(node, ...rest);
        };
        scroller.scrollTop = 20;
        await frame();
        window.getComputedStyle = original;
        spacer.remove();
        wide.remove();
        return { scrolled, afterSideways, rootReads };
      });
      const c = checker();
      c.ok(`${result.error ?? "the hairline shows once the thread scrolls"} (opacity ${result.scrolled})`, !result.error && result.scrolled > 0.99);
      c.ok(`a code block's sideways scroll cleared the hairline (opacity ${result.afterSideways})`, result.afterSideways > 0.99);
      c.ok(`the scroll handler read the root's computed style ${result.rootReads} times`, result.rootReads === 0);
      step("header line: it tracks the thread's vertical scroll alone and the scroll handler reads no computed style", c.problems.length === 0, c.text());
    });

    // 15. A toast inside the drawer: inside the drawer's width at 320px, and no fading copy when it moves in or out.
    await part("drawer toast", async () => {
      const { id: rowId } = await (await page.request.post(`${origin}/api/chats`)).json();
      ids.push(rowId);
      await page.goto(`${origin}/c/${rowId}`);
      await send(page, "[qa:plain] Shell toast row");
      const phone = await open({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
      await goto(phone, `/c/${rowId}`);
      const c = checker();
      await phone.evaluate(() => {
        window.__exits = 0;
        new MutationObserver((records) => {
          for (const record of records) for (const node of record.addedNodes) if (node.nodeType === 1 && node.matches("[data-toast-exit]")) window.__exits += 1;
        }).observe(document.body, { childList: true });
      });
      let drawer = await openDrawer(phone);
      await drawer.locator(`[data-chat-row="${rowId}"] button[aria-label^="Actions for"]`).tap();
      await phone.getByRole("menuitem", { name: "Delete" }).tap();
      // Deleting the open chat opens a draft and closes the drawer; the toast stays for Undo.
      const toast = phone.locator("[data-undo-toast]");
      await toast.waitFor({ timeout: 10_000 });
      await eventually(() => phone.evaluate(() => location.search), (search) => search === "?new", { timeoutMs: 15_000, what: "the draft" });
      await eventually(() => phone.getByRole("dialog", { name: "Chats" }).count(), (count) => count === 0, { timeoutMs: 10_000, what: "the drawer to close" });
      await settled(phone);
      const exitsBefore = await phone.evaluate(() => window.__exits);
      drawer = await openDrawer(phone);
      await settled(phone);
      const inside = await phone.evaluate(() => {
        const toastBox = document.querySelector("[data-undo-toast]")?.getBoundingClientRect();
        const drawerBox = document.querySelector('[role="dialog"]')?.getBoundingClientRect();
        return toastBox && drawerBox ? { left: toastBox.left - drawerBox.left, right: drawerBox.right - toastBox.right, drawer: drawerBox.width } : null;
      });
      c.ok(`the toast sits inside the ${inside ? Math.round(inside.drawer) : "?"}px drawer (${inside ? `${round(inside.left)}px from its left, ${round(inside.right)}px from its right` : "no toast in the drawer"})`, Boolean(inside) && inside.left >= -0.5 && inside.right >= -0.5);
      await phone.keyboard.press("Escape");
      await drawer.waitFor({ state: "detached", timeout: 5_000 });
      await settled(phone);
      const exits = (await phone.evaluate(() => window.__exits)) - exitsBefore;
      c.ok(`opening and closing the drawer left ${exits} fading copies of the toast`, exits === 0);
      c.ok("the toast is still there to Undo", (await toast.count()) === 1);
      await toast.getByRole("button", { name: "Undo" }).tap();
      step("drawer toast: the toast sits inside the drawer at 320px and leaves no fading copy when the drawer opens or closes", c.problems.length === 0, c.text());
    });

    // 8. Screenshots for the side-by-side with the prototype's shots, in Dark and Light.
    await part("screenshots", async () => {
      for (const theme of ["dark", "light"]) {
        await prefs({ ...BASE, theme });
        const sharp = await open({ deviceScaleFactor: 2 });
        await goto(sharp, `/c/${openId}`);
        await sharp.locator(`aside [data-chat-row="${otherId}"]`).hover();
        await settled(sharp);
        await shot(`hover-row-1440-${theme}`, sharp, { clip: { x: 0, y: 0, width: 520, height: 300 } });
        await sharp.locator(`aside [data-chat-row="${otherId}"] button[aria-label^="Actions for"]`).click();
        await sharp.getByRole("menu").waitFor();
        await settled(sharp);
        await shot(`menu-row-1440-${theme}`, sharp, { clip: { x: 0, y: 0, width: 520, height: 360 } });
        await sharp.keyboard.press("Escape");
        await shot(`header-1440-${theme}`, sharp, { clip: { x: 0, y: 0, width: 1440, height: 120 } });
        await shot(`chat-1440-${theme}`, sharp);
        const collapse = sharp.locator('aside button[aria-label="Close sidebar"]');
        if (await collapse.count()) {
          await collapse.click();
          await settled(sharp);
          await sharp.mouse.move(720, 450);
          await shot(`sidebar-collapsed-1440-${theme}`, sharp);
          await sharp.locator('aside button[aria-label="Open sidebar"]').click();
          await settled(sharp);
        }
        await sharp.keyboard.press("Control+k");
        await sharp.getByRole("dialog", { name: "Command palette" }).waitFor();
        await sharp.locator("[cmdk-item]").first().waitFor({ timeout: 10_000 });
        await settled(sharp);
        await shot(`palette-1440-${theme}`, sharp);
        await sharp.keyboard.press("Escape");
        const phone = await open({ viewport: PHONE, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
        await goto(phone, `/c/${openId}`);
        await shot(`chat-375-${theme}`, phone);
        await openDrawer(phone);
        await shot(`drawer-open-375-${theme}`, phone);
        await phone.getByRole("dialog", { name: "Chats" }).getByRole("button", { name: /^Search/ }).click();
        await phone.getByRole("dialog", { name: "Command palette" }).waitFor();
        await phone.locator("[cmdk-item]").first().waitFor({ timeout: 10_000 });
        await settled(phone);
        await shot(`palette-375-${theme}`, phone);
        await phone.keyboard.press("Escape");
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
    for (const id of ids) await attempt("delete a chat", () => page.request.delete(`${origin}/api/chats/${id}`));
    if (outcome.length > 0) step("cleanup: every change the run made is undone", false, outcome.join("; "));
  }
}

// Runs in the page: in the shell (the sidebar or `scope`, and the header), a page that scrolls sideways, a control
// that runs past the window, text that clips without an ellipsis, the header title over its buttons, a touch target
// under `touch` px, and a focus ring that would fall outside the window.
export function auditShell({ touch, scope }) {
  const problems = [];
  const width = innerWidth;
  if (document.documentElement.scrollWidth > width + 0.5) problems.push(`the page scrolls sideways (${document.documentElement.scrollWidth} in ${width})`);
  const roots = [scope ? document.querySelector(scope) : document.querySelector("aside"), document.querySelector('[data-slot="chat-header"]') ?? document.querySelector("header")].filter(Boolean);
  const shown = (node) => node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && node.getClientRects().length > 0 && !node.closest("[inert]");
  const name = (node) => `${node.tagName.toLowerCase()} "${(node.getAttribute("aria-label") || node.textContent || "").trim().slice(0, 24)}"`;
  for (const root of roots) {
    if (!shown(root)) continue;
    const rootBox = root.getBoundingClientRect();
    for (const node of root.querySelectorAll("a, button, h1, h2, [data-slot='header-model'], [data-slot='account-email']")) {
      // On touch a control with no opacity is not seen and must not take a tap meant for the row under it. A mouse reaches
      // the same control only by hovering the row, which shows it.
      if (touch && (node.tagName === "A" || node.tagName === "BUTTON") && !node.closest("[inert]") && node.getClientRects().length > 0 && getComputedStyle(node).opacity === "0") {
        const hidden = node.getBoundingClientRect();
        const taken = [[0.5, 0.5], [0.15, 0.5], [0.85, 0.5], [0.5, 0.15], [0.5, 0.85]].some(([x, y]) => {
          const hit = document.elementFromPoint(hidden.left + hidden.width * x, hidden.top + hidden.height * y);
          return hit !== null && node.contains(hit);
        });
        if (taken) problems.push(`${name(node)} is not drawn but takes taps`);
      }
      if (!shown(node)) continue;
      const box = node.getBoundingClientRect();
      // A row the list scrolls past is not on screen, and a screen reader's heading has no box.
      if (box.bottom < rootBox.top || box.top > rootBox.bottom || (box.width <= 1 && box.height <= 1)) continue;
      if (box.left < -0.5 || box.right > width + 0.5) problems.push(`${name(node)} runs past the window (${Math.round(box.left)} to ${Math.round(box.right)})`);
      const ellipsis = [node, ...node.querySelectorAll("*")].some((child) => getComputedStyle(child).textOverflow === "ellipsis");
      if (!ellipsis && node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== "visible") problems.push(`${name(node)} clips its text (${node.scrollWidth} in ${node.clientWidth})`);
      if (touch && (node.tagName === "A" || node.tagName === "BUTTON")) {
        const after = getComputedStyle(node, "::after");
        const grows = after.content !== "none" && after.position === "absolute";
        const w = Math.max(box.width, grows ? parseFloat(after.width) : 0);
        const h = Math.max(box.height, grows ? parseFloat(after.height) : 0);
        if (w < touch - 0.5 || h < touch - 0.5) problems.push(`${name(node)} is a ${Math.round(w)}x${Math.round(h)} touch target`);
      }
      // The focus ring reaches 4px past the control (2px offset, 2px wide); it must stay inside the window.
      if (node.tagName === "A" || node.tagName === "BUTTON") {
        const style = getComputedStyle(node);
        const reach = Math.max(0, parseFloat(style.outlineOffset) || 0) + 2;
        if (box.left - reach < -0.5 || box.right + reach > width + 0.5) problems.push(`${name(node)}'s focus ring leaves the window`);
      }
    }
  }
  const header = document.querySelector('[data-slot="chat-header"]');
  const title = header?.querySelector('[data-slot="header-title"]');
  if (title && shown(title)) {
    const titleBox = title.getBoundingClientRect();
    for (const button of header.querySelectorAll("button, a")) {
      if (!shown(button)) continue;
      const box = button.getBoundingClientRect();
      if (Math.min(box.right, titleBox.right) - Math.max(box.left, titleBox.left) > 0.5 && Math.min(box.bottom, titleBox.bottom) - Math.max(box.top, titleBox.top) > 0.5) problems.push(`the header title lies under ${name(button)}`);
    }
  }
  return problems;
}
