// Helpers the artifact design scenarios share. Not a scenario: ci-e2e.sh runs every file in scenarios/, so this sits beside it.
import { eventually } from "../../../src/lib/eventually.mjs";
import { composite, contrast, ms, parseColor, parseEasing, parseShadow, splitTop } from "../../../scripts/parity/color.mjs";

export { composite, contrast, ms, parseColor, parseEasing, parseShadow, splitTop };

export const UI_WAIT = 10_000;
export const REPLY_WAIT = 30_000;

export const UI = {
  aside: (page) => page.getByRole("complementary", { name: "Artifact", exact: true }),
  sheet: (page) => page.getByRole("dialog", { name: "Artifact", exact: true }),
  rename: (scope) => scope.getByRole("button", { name: "Rename artifact", exact: true }),
  titleInput: (scope) => scope.getByRole("textbox", { name: "Artifact title", exact: true }),
  versionGroup: (scope) => scope.getByRole("group", { name: "Versions", exact: true }),
  version: (scope, number) => UI.versionGroup(scope).getByRole("button", { name: `v${number}`, exact: true }),
  tablist: (scope) => scope.getByRole("tablist", { name: "Artifact view", exact: true }),
  tab: (scope, name) => scope.getByRole("tab", { name, exact: true }),
  tabpanel: (scope, name) => scope.getByRole("tabpanel", { name, exact: true }),
  button: (scope, name) => scope.getByRole("button", { name, exact: true }),
  card: (scope, title) => scope.getByRole("button", { name: `Open ${title}`, exact: true }),
  cards: (scope) => scope.getByRole("button", { name: /^Open / }),
  search: (scope) => scope.getByRole("searchbox", { name: "Search artifacts", exact: true }),
  rows: (scope) => scope.locator("[data-artifact-row]"),
};

export async function need(locator, what, timeout = UI_WAIT) {
  try {
    await locator.waitFor({ timeout });
  } catch {
    throw new Error(`no ${what} within ${timeout}ms`);
  }
  return locator;
}

export const BASE = { theme: "dark", accent: "pear", textSize: "md", chatWidth: "normal", replyFont: "sans" };

export async function prefs(page, origin, data) {
  const response = await page.request.patch(`${origin}/api/preferences`, { data, headers: { origin } });
  if (!response.ok()) throw new Error(`PATCH /api/preferences answered ${response.status()}`);
}

async function json(response, what) {
  if (!response.ok()) throw new Error(`${what} answered ${response.status()}`);
  return response.json();
}

const APPEARANCE = ["theme", "accent", "textSize", "chatWidth", "replyFont"];

/**
 * What a scenario makes and changes, so `cleanup` undoes it however far the run got. A chat is registered by `track` the
 * moment it exists, a failed deletion does not skip the others, and the preferences the account had before the first
 * `setPrefs` come back at the end, passing or failing.
 */
export function scenarioScope(page, origin) {
  const chats = [];
  let saved = null;
  const scope = {
    chats,
    track(id) {
      chats.push(id);
      return id;
    },
    async setPrefs(data) {
      saved ??= Object.fromEntries(Object.entries(await json(await page.request.get(`${origin}/api/preferences`), "GET /api/preferences")).filter(([key]) => APPEARANCE.includes(key)));
      await prefs(page, origin, data);
    },
    async cleanup() {
      const failed = [];
      for (const id of [...chats].reverse()) {
        try {
          const response = await page.request.delete(`${origin}/api/chats/${id}`, { headers: { origin } });
          if (!response.ok() && response.status() !== 404) throw new Error(`DELETE /api/chats/${id} answered ${response.status()}`);
        } catch (error) {
          failed.push(error instanceof Error ? error.message : String(error));
        }
      }
      chats.length = 0;
      if (saved) {
        try {
          await prefs(page, origin, saved);
        } catch (error) {
          failed.push(error instanceof Error ? error.message : String(error));
        }
        saved = null;
      }
      if (failed.length > 0) throw new Error(failed.join("; "));
    },
  };
  return scope;
}

/** Runs a scenario body with a scope, and undoes what it made whether the body passed or threw. */
export async function withScope(context, body) {
  const scope = scenarioScope(context.page, context.origin);
  try {
    await body(scope);
  } finally {
    await scope.cleanup().catch((error) => context.step("the scenario's chats are deleted and its preferences restored", false, error.message));
  }
}

/** A chat with `[qa:...]` replies sent through the composer, one helper set per page. */
export function chatKit(page, origin, scope) {
  const composer = page.getByPlaceholder("Ask anything");
  const replies = page.locator('[data-message-role="assistant"]');
  const reply = replies.last();
  async function newChat() {
    const { id } = await json(await page.request.post(`${origin}/api/chats`), "POST /api/chats");
    scope.track(id);
    await page.goto(`${origin}/c/${id}`);
    return id;
  }
  async function settled() {
    await reply.getByRole("button", { name: "Regenerate", exact: true }).waitFor({ timeout: REPLY_WAIT });
    await reply.locator('[data-status="complete"]').waitFor({ timeout: REPLY_WAIT });
    return reply.getAttribute("data-message-id");
  }
  async function send(text) {
    const before = await replies.count();
    await composer.fill(text);
    await composer.press("Enter");
    await replies.nth(before).waitFor({ timeout: REPLY_WAIT });
    return settled();
  }
  return { composer, replies, reply, newChat, settled, send };
}

/** Code long enough that Diff folds the unchanged lines around the one that differs. */
export const longPage = (marker) => ["```html", "<title>Counter</title>", ...Array.from({ length: 12 }, (_, i) => `<p>Head ${i + 1}</p>`), `<p>${marker}</p>`, ...Array.from({ length: 12 }, (_, i) => `<p>Tail ${i + 1}</p>`), "```"].join("\n");

// Not the title other scenarios look for, so a search in them never finds this fixture.
export const FIXTURE_TITLE = "Ledger design";

/**
 * One chat holding one artifact with three versions (a regenerate and an edited prompt), each with a long page, and an SVG
 * artifact in a second chat. Leaves the page on the first chat, with the card of v3 on screen.
 */
export async function seedLineage(page, origin, scope) {
  const kit = chatKit(page, origin, scope);
  const svgChatId = await kit.newChat();
  await kit.send("[qa:artifact-svg]");
  const chatId = await kit.newChat();
  const first = await kit.send("[qa:artifact-version]");
  await kit.reply.getByRole("button", { name: "Regenerate", exact: true }).click();
  await kit.reply.locator("[data-branch-picker]").getByText("2 / 2", { exact: true }).waitFor({ timeout: REPLY_WAIT });
  const second = await kit.settled();
  const prompt = page.locator("[data-turn-id]").first();
  await prompt.hover();
  await prompt.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: "Edit message" }).fill("[qa:artifact-version]");
  await page.getByRole("button", { name: "Send", exact: true }).first().click();
  await page.locator("[data-turn-id] [data-branch-picker]").getByText("2 / 2", { exact: true }).waitFor({ timeout: REPLY_WAIT });
  const third = await kit.settled();
  const messages = [first, second, third];
  for (const [index, messageId] of messages.entries()) {
    await json(await page.request.patch(`${origin}/api/chats/${chatId}/messages/${messageId}`, { data: { text: longPage(`Edit ${index + 1}`) }, headers: { origin } }), `PATCH message ${messageId}`);
  }
  const stored = (await json(await page.request.get(`${origin}/api/chats/${chatId}/artifacts`), "GET artifacts")).artifacts;
  const entry = stored[`${third}.0.0`];
  if (!entry) throw new Error(`no stored artifact for ${third}.0.0: ${JSON.stringify(Object.keys(stored))}`);
  const rename = async (title) => json(await page.request.patch(`${origin}/api/artifacts/${encodeURIComponent(entry.id)}`, { data: { title }, headers: { origin } }), "PATCH artifact");
  await rename(FIXTURE_TITLE);
  await page.goto(`${origin}/c/${chatId}`);
  await need(UI.cards(kit.reply).first(), "artifact card in the seeded chat");
  return { ...kit, chatId, messages, lineageId: entry.lineageId, ids: entry.versions.map((version) => version.id), openId: entry.id, rename };
}

/** Waits for the open panel's preview frame to appear, so a check never reads a panel that is still loading. */
export function panelReady(scope) {
  return eventually(() => scope.getByRole("tab", { name: "Preview", exact: true }).count(), (count) => count === 1, { timeoutMs: UI_WAIT, what: "the artifact panel's tabs" });
}

const round = (value) => Math.round(value * 100) / 100;
export const closeColor = (a, b) => a.slice(0, 3).every((channel, i) => Math.abs(channel - b[i]) <= 1) && Math.abs(a[3] - b[3]) <= 0.005;
const visibleLayers = (layers) => layers.filter((layer) => layer.color[3] > 0);
const sameShadow = (a, b) =>
  a.length === b.length && a.every((layer, i) => layer.inset === b[i].inset && ["x", "y", "blur", "spread"].every((key) => Math.abs(layer[key] - b[i][key]) < 0.01) && closeColor(layer.color, b[i].color));
export const sameEasing = (a, b) => a.kind === b.kind && a.points.length === b.points.length && a.points.every((point, i) => Math.abs(point - b.points[i]) <= 0.001);

/** A list of problems for one step: each compare adds a line when the app is off. Lengths 0.5px, colors 1 of 255. */
export function checker() {
  const problems = [];
  const self = {
    problems,
    len(what, got, want, tolerance = 0.5) {
      if (!(Math.abs(got - want) <= tolerance)) problems.push(`${what} ${round(got)}, expected ${round(want)}`);
      return self;
    },
    lens(what, got, want) {
      want.forEach((value, i) => self.len(`${what}[${i}]`, got[i], value));
      return self;
    },
    color(what, got, want) {
      if (!closeColor(got, want)) problems.push(`${what} ${got.join(",")}, expected ${want.join(",")}`);
      return self;
    },
    shadow(what, got, want) {
      if (!sameShadow(visibleLayers(got), visibleLayers(want))) problems.push(`${what} has ${visibleLayers(got).length} visible layers (${JSON.stringify(visibleLayers(got))}), expected ${visibleLayers(want).length}`);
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
    duration(what, got, want) {
      if (!(Math.abs(got - want) <= 5)) problems.push(`${what} ${round(got)}ms, expected ${round(want)}ms`);
      return self;
    },
    text() {
      return problems.join("; ");
    },
  };
  return self;
}

/** Runs in the page: the style a check compares. */
export function styleIn(el, pseudo) {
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
    radius: px(style.borderTopLeftRadius),
    radiusTop: [px(style.borderTopLeftRadius), px(style.borderTopRightRadius)],
    radiusBottom: [px(style.borderBottomLeftRadius), px(style.borderBottomRightRadius)],
    padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(px),
    margin: [style.marginTop, style.marginRight, style.marginBottom, style.marginLeft].map(px),
    border: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].map(px),
    borderColor: [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor],
    gap: px(style.columnGap),
    fontSize: px(style.fontSize),
    lineHeight: px(style.lineHeight),
    fontWeight: Number(style.fontWeight),
    fontFamily: style.fontFamily,
    fontVariantNumeric: style.fontVariantNumeric,
    color: style.color,
    background: style.backgroundColor,
    boxShadow: style.boxShadow,
    outlineColor: style.outlineColor,
    content: style.content,
    display: style.display,
    transitionProperty: style.transitionProperty,
    transitionDuration: style.transitionDuration,
    transitionTimingFunction: style.transitionTimingFunction,
    translate: style.translate,
    animationName: style.animationName,
    backgroundClip: style.backgroundClip,
    text: (el.textContent ?? "").trim().slice(0, 80),
  };
}

export const color = (text) => parseColor(text);
export const shadow = (text) => parseShadow(text);

/** One transition on `property` from a style bag: its duration in ms and its curve. `all` covers any property. */
export function transitionOf(bag, property) {
  const properties = splitTop(bag.transitionProperty);
  const durations = splitTop(bag.transitionDuration);
  const easings = splitTop(bag.transitionTimingFunction);
  const at = properties.findIndex((name) => name === property || name === "all");
  if (at === -1) return null;
  return { duration: ms(durations[at % durations.length]), easing: parseEasing(easings[at % easings.length]) };
}

/**
 * Runs in the page: the box of the panel's row that holds `el`. The panel is a column whose children are the rows and the
 * tab panels, so a row is the ancestor of `el` that is a direct child of the tab panels' parent.
 */
export function rowStyleIn(el) {
  const root = document.querySelector('[role="tabpanel"]').parentElement;
  let row = el;
  while (row.parentElement !== root) row = row.parentElement;
  const style = getComputedStyle(row);
  const rect = row.getBoundingClientRect();
  const px = (value) => parseFloat(value) || 0;
  return {
    height: rect.height,
    top: rect.top,
    bottom: rect.bottom,
    padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(px),
    border: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].map(px),
    borderColor: [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor],
    background: style.backgroundColor,
    boxShadow: style.boxShadow,
  };
}

export const WIDTHS = [320, 375, 390, 480, 768, 1024, 1440, 1920, 2560];
export const HEIGHTS = [375, 812];

/**
 * Runs in the page: what is wrong with the layout of `selector` (the document when null). The page must not scroll sideways,
 * no visible element may stick out of the window outside a scroller, no text may be cut without an ellipsis, a label must
 * fit its control, and no two controls in a row may overlap. `touch` adds the hit area of 44 by 44 that a control keeps on
 * a coarse pointer, drawn or reached by its ::after.
 */
export function probeIn({ selector, touch }) {
  const root = selector ? document.querySelector(selector) : document.body;
  if (!root) return [`no ${selector} to probe`];
  const problems = [];
  const name = (el) => `${el.tagName.toLowerCase()}${el.getAttribute("aria-label") ? `[${el.getAttribute("aria-label")}]` : ""} "${(el.textContent ?? "").trim().slice(0, 24)}"`;
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    // A 1 by 1 box is screen-reader-only text (`sr-only`, also behind a breakpoint), which draws nothing.
    if (rect.width <= 1 || rect.height <= 1) return false;
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || node.hidden) return false;
    }
    return true;
  };
  const inScroller = (el) => {
    for (let node = el.parentElement; node && node !== root; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) return true;
    }
    return false;
  };
  if (document.documentElement.scrollWidth > window.innerWidth + 0.5) problems.push(`the page scrolls sideways (${document.documentElement.scrollWidth} > ${window.innerWidth})`);
  const all = [root, ...root.querySelectorAll("*")].filter((el) => !el.classList.contains("sr-only") && !el.closest(".sr-only") && !el.closest("svg") && visible(el));
  for (const el of all) {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (!inScroller(el) && (rect.right > window.innerWidth + 1 || rect.left < -1) && !el.closest("[data-slot=dialog-overlay]")) problems.push(`${name(el)} sticks out of the window (${Math.round(rect.left)} to ${Math.round(rect.right)})`);
    const cuts = /(hidden|clip)/.test(style.overflowX) && style.textOverflow !== "ellipsis";
    if (cuts && el.scrollWidth > el.clientWidth + 1 && el.children.length === 0 && (el.textContent ?? "").trim() !== "") problems.push(`${name(el)} cuts its text`);
    // A row whose title ends in an ellipsis keeps its text in a clipped child, so its range is wider than the row by design.
    if (el.matches("button, a, [role=tab]") && !/(auto|scroll)/.test(style.overflowX) && ![...el.querySelectorAll("*")].some((node) => getComputedStyle(node).textOverflow === "ellipsis")) {
      // The label's own box, not the touch hit area that a ::after adds outside the control.
      const label = document.createRange();
      label.selectNodeContents(el);
      const text = label.getBoundingClientRect();
      if (text.width > 0 && (text.right > rect.right + 1 || text.left < rect.left - 1)) problems.push(`${name(el)} is narrower than its label`);
    }
    if (touch && el.matches("button, a, [role=tab], [role=combobox], input:not([type=hidden]), select")) {
      const after = getComputedStyle(el, "::after");
      const px = (value) => parseFloat(value) || 0;
      const reach = after.content !== "none" && after.position === "absolute" ? [px(after.width), px(after.height)] : [0, 0];
      const [width, height] = [Math.max(rect.width, reach[0]), Math.max(rect.height, reach[1])];
      if (width < 43.5 || height < 43.5) problems.push(`${name(el)} reaches ${Math.round(width)} by ${Math.round(height)}`);
    }
  }
  const apart = (a, b) => a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;
  for (const row of all.filter((el) => el.matches("[data-probe-row], header, h2") || getComputedStyle(el).display === "flex")) {
    const parts = [...row.children].filter((child) => visible(child) && !child.classList.contains("sr-only") && child.matches("button, a, h2, h1, p, input, [role=tablist], [role=group], div, span"));
    for (let i = 0; i < parts.length; i += 1) for (let j = i + 1; j < parts.length; j += 1) {
      const [a, b] = [parts[i].getBoundingClientRect(), parts[j].getBoundingClientRect()];
      if (!apart(a, b) && getComputedStyle(parts[i]).position !== "absolute" && getComputedStyle(parts[j]).position !== "absolute") problems.push(`${name(parts[i])} overlaps ${name(parts[j])}`);
    }
  }
  return [...new Set(problems)];
}

/** Waits for the artifact panel in either form, the aside beside the thread or the sheet, and returns its selector. */
export async function panelSelector(page) {
  await eventually(
    () => page.evaluate(() => Boolean(document.querySelector('aside[aria-label="Artifact"], [role="dialog"][aria-label="Artifact"], [role="dialog"]'))),
    Boolean,
    { timeoutMs: UI_WAIT, what: "the artifact panel in the aside or the sheet" },
  );
  return 'aside[aria-label="Artifact"], [role="dialog"]';
}

/**
 * Runs in the page: taps for a finger, two pixels inside every side of each control and of the 44 by 44 area a coarse
 * pointer reaches it by, centered on the control (what the base layer's ::after draws). A tap there must reach that control
 * and no neighbor or scroller: hit areas that overlap hand a tap to the later control, and a scroller shorter than the area
 * cuts it. With `mode: "points"` it returns the points and records the control each real click reaches in `window.__edgeTaps`
 * (the click goes no further, so the app does nothing); otherwise it asks `elementFromPoint` and returns the problems.
 */
export function edgeProbeIn({ selector, inset = 2, mode = "hit" }) {
  const root = selector ? document.querySelector(selector) : document.body;
  if (!root) return [`no ${selector} to probe`];
  const CONTROLS = "button, a[href], [role=tab], [role=combobox], [role=radio], [role=option], [role=menuitem]";
  const REACH = 44;
  const name = (el) => {
    const control = el?.closest?.(CONTROLS) ?? el;
    if (!control) return "nothing";
    return `${control.tagName.toLowerCase()}[${control.getAttribute("aria-label") ?? (control.textContent ?? "").trim().slice(0, 24)}]`;
  };
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return false;
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || node.hidden || node.getAttribute("aria-hidden") === "true") return false;
    }
    return true;
  };
  // The box that cuts what a control draws or reaches, when a scroller or a clip holds it.
  const clipOf = (el) => {
    let left = 0, top = 0, right = window.innerWidth, bottom = window.innerHeight;
    for (let node = el.parentElement; node && node !== document.documentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      const clips = [style.overflowX, style.overflowY].some((value) => /(auto|scroll|hidden|clip)/.test(value));
      if (!clips) continue;
      const rect = node.getBoundingClientRect();
      left = Math.max(left, rect.left); top = Math.max(top, rect.top); right = Math.min(right, rect.right); bottom = Math.min(bottom, rect.bottom);
    }
    return { left, top, right, bottom };
  };
  const controls = [...root.querySelectorAll(CONTROLS)].filter((el) => !el.closest(".sr-only") && !el.disabled && visible(el));
  const found = [];
  const points = [];
  controls.forEach((control, index) => {
    const rect = control.getBoundingClientRect();
    const clip = clipOf(control);
    // A control the scroller has moved partly out of sight is not on screen to tap.
    if (rect.left < clip.left - 0.5 || rect.right > clip.right + 0.5 || rect.top < clip.top - 0.5 || rect.bottom > clip.bottom + 0.5) return;
    const [cx, cy] = [(rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2];
    const [width, height] = [Math.max(rect.width, REACH), Math.max(rect.height, REACH)];
    const boxes = [
      ["drawn", { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }],
      ["reach", { left: cx - width / 2, right: cx + width / 2, top: cy - height / 2, bottom: cy + height / 2 }],
    ];
    for (const [which, box] of boxes) {
      if (which === "reach" && box.left === rect.left && box.right === rect.right && box.top === rect.top && box.bottom === rect.bottom) continue;
      const sides = [["top", cx, box.top + inset], ["bottom", cx, box.bottom - inset], ["left", box.left + inset, cy], ["right", box.right - inset, cy]];
      for (const [side, x, y] of sides) {
        if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) continue;
        points.push({ index, name: name(control), which, side, x, y });
        if (mode === "hit") {
          const hit = document.elementFromPoint(x, y);
          if (!hit || !control.contains(hit)) found.push(`${name(control)}: a tap ${inset}px inside its ${which} ${side} edge reaches ${name(hit)}`);
        }
      }
    }
  });
  if (mode !== "points") return [...new Set(found)];
  window.__edgeControls = controls;
  window.__edgeTaps = [];
  window.__edgeStop?.();
  const record = (event) => {
    const hit = event.target instanceof Element ? event.target.closest(CONTROLS) : null;
    window.__edgeTaps.push({ index: hit ? controls.indexOf(hit) : -1, name: name(event.target) });
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  window.addEventListener("click", record, true);
  window.__edgeStop = () => window.removeEventListener("click", record, true);
  return points;
}

/**
 * Taps each point `edgeProbeIn` lists with a real touch and returns the controls that got a tap meant for another, or none.
 * Chrome adjusts a touch toward a nearby control, so this reads what a finger gets, which `elementFromPoint` cannot.
 */
export async function tapEdges(page, selector) {
  const points = await page.evaluate(edgeProbeIn, { selector, mode: "points" });
  if (points.some((point) => typeof point !== "object")) throw new Error(points.join("; "));
  const found = [];
  try {
    for (const point of points) {
      await page.evaluate(() => { window.__edgeTaps = []; });
      await page.touchscreen.tap(point.x, point.y);
      const taps = await eventually(() => page.evaluate(() => window.__edgeTaps), (list) => list.length > 0, { timeoutMs: 1_000, what: `a click from the tap at ${point.x},${point.y}` }).catch(() => []);
      if (taps.length === 0) found.push(`${point.name}: a tap ${point.which === "drawn" ? "inside" : "on the reach of"} its ${point.side} edge reaches no control`);
      else if (taps[0].index !== point.index) found.push(`${point.name}: a tap 2px inside its ${point.which} ${point.side} edge reaches ${taps[0].name}`);
    }
  } finally {
    await page.evaluate(() => { window.__edgeStop?.(); window.__edgeStop = undefined; });
  }
  return { count: points.length, found: [...new Set(found)] };
}

/**
 * A session that reads the text Chromium's accessibility tree holds for an element, one entry per text node, as a screen
 * reader that speaks CSS-generated content gets it. Reading the DOM or the CSS cannot see a title that a ::after draws a
 * second time. Open it before the state to read arrives: a read is then two round trips, which a throttled CPU still
 * finishes inside the three seconds a card streams.
 */
export async function axSession(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Runtime.enable");
  await cdp.send("DOM.enable");
  await cdp.send("Accessibility.enable");
  return {
    async texts(selector) {
      const { result } = await cdp.send("Runtime.evaluate", { expression: `document.querySelector(${JSON.stringify(selector)})` });
      if (!result.objectId) throw new Error(`no ${selector} to read`);
      const { node } = await cdp.send("DOM.describeNode", { objectId: result.objectId });
      const { nodes } = await cdp.send("Accessibility.getFullAXTree");
      const byId = new Map(nodes.map((entry) => [entry.nodeId, entry]));
      const texts = [];
      const walk = (entry) => {
        if (!entry) return;
        if (entry.role?.value === "StaticText" && !entry.ignored) texts.push(entry.name?.value ?? "");
        for (const child of entry.childIds ?? []) walk(byId.get(child));
      };
      walk(nodes.find((entry) => entry.backendDOMNodeId === node.backendNodeId));
      return texts;
    },
    close: () => cdp.detach().catch(() => {}),
  };
}
