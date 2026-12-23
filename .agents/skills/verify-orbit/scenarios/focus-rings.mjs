import { randomUUID } from "node:crypto";
import { errors } from "playwright";
import { settled } from "../animation-kit.mjs";
import { eventually } from "../../../../src/lib/eventually.mjs";

// Tab from the skip link through the pages and the open dialogs and read the outline a keyboard user sees on every stop.
// Focus is one outline from the base layer: 2px solid in the accent, 2px from the control (proto/core/css/base.css).
// Each stop must show it, or be on the list of controls that mark focus another way. A scroller that clips its children
// draws the outline inside itself. The outline's outer box must stay inside every ancestor that clips, so no part of it
// is cut. An invalid control that is not focused shows the same outline in the error color.

const PAGES = ["/settings", "/tools", "/memory", "/files", "/artifacts", "/admin"];
const MAX_STOPS = 150;
const THEMES = { light: "Light", dark: "Dark" };

const DIALOG = '[role="dialog"]';
const D = (role, name) => ({ role, name });
const SIDEBAR = [D("link", /^Settings$/), D("button", /^Sign out$/)];

// Controls the keyboard must reach in each region, by role and name. A region fails when Tab runs out of presses first.
const REGIONS = {
  chat: [D("textbox", /^Ask anything$/), D("button", /^Share$/), D("button", /^Wrap$/), D("button", /^Copy code$/), D("button", /more lines$/), D("button", /^Thought for/), D("button", /^Open Signup form$/), D("button", /^Regenerate$/), ...SIDEBAR],
  artifactPanel: [D("button", /^Rename artifact$/), D("button", /^Close$/), D("tab", /^Preview$/), D("button", /^Download$/), D("iframe", /^Artifact preview$/), ...SIDEBAR],
  share: [D("combobox", /^Expires$/), D("button", /^Create link$/), D("button", /^Close$/)],
  palette: [D("combobox", /^Search$/)],
  "/settings": (theme) => [D("radio", new RegExp(`^${theme}$`)), D("button", /^Add$/), D("button", /^Edit Mock$/), D("combobox", /^Model$/), D("switch", /^Memory$/), D("textbox", /^Token$/), D("button", /^Check$/), ...SIDEBAR],
  "/tools": [D("button", /^Web search/), D("button", /^Code sandbox/), D("button", /^Memory/), D("button", /^Generated UI/), D("button", /^Add server$/), ...SIDEBAR],
  "/memory": [D("textbox", /^Search$/), D("button", /^Edit$/), D("button", /^Delete$/), ...SIDEBAR],
  "/files": (name) => [D("searchbox", /^Search files$/), D("link", new RegExp(`^${name}$`)), D("link", new RegExp(`^Download ${name}$`)), D("button", new RegExp(`^Delete ${name}$`)), ...SIDEBAR],
  "/artifacts": [D("searchbox", /^Search artifacts$/), D("radio", /^All$/), D("button", /^Rename artifact$/), D("link", /^Open in chat$/), D("button", /^Download$/), D("iframe", /^Artifact preview$/), ...SIDEBAR],
  "/admin": [D("combobox", /^Hosting mode$/), D("textbox", /^SearXNG URL$/), D("textbox", /^Tavily key$/), D("button", /^Save$/), D("combobox", /^Hour$/), ...SIDEBAR],
  memoryEditor: [D("textbox", /^Memory$/), D("combobox", /^Kind$/), D("button", /^Save$/), D("button", /^Cancel$/)],
  connection: [D("textbox", /^Name$/), D("textbox", /^Server address$/), D("textbox", /^API key$/), D("button", /^Cancel$/), D("button", /^Save$/), D("button", /^Close$/)],
};

// Controls that mark focus without the ring, each with why.
const OTHER_MARKS = [
  { test: (stop) => stop.tag === "textarea" && stop.composer, why: "the composer marks focus on its own border" },
  { test: (stop) => stop.palette, why: "the command palette's search field shows a caret, with no ring, as on every search box in a dialog" },
  { test: (stop) => stop.tag === "iframe", why: "an artifact draws its own focus inside its frame" },
  { test: (stop) => stop.wrapper && ["textbox", "searchbox", "combobox"].includes(stop.role), why: "a field in a box that changes its border or fill while the field has focus" },
  { test: (stop) => stop.tabindex === "-1", why: "a container focused by script, not by Tab, has no outline" },
];

// A row the keyboard highlights draws a 2px outline in the accent, and a row the pointer highlights draws none. This reads
// the row matched by `row` and an unfocused sibling matched by `other`: each one's outline, and the contrast of the row's
// outline color with the row's own background (its fill composited over everything under it), as WCAG 2 ratios.
async function readKeyboardRow(page, selectors) {
  let nodes;
  try {
    nodes = await page.waitForFunction(({ row, other }) => {
      const focused = document.querySelector(row);
      return focused && [focused, document.querySelector(other)];
    }, selectors, { timeout: 4_000 });
  } catch (error) {
    if (error instanceof errors.TimeoutError) return { missing: "row" };
    throw error;
  }
  try {
    const animations = await settled(nodes, { filter: "all", capture: true });
    const fading = animations.filter((animation) => animation.name === "outline-color").length;
    return await nodes.evaluate(keyboardRowAtRest, fading);
  } finally {
    await nodes.dispose();
  }
}

function keyboardRowAtRest([node, sibling], fading) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const rgba = (css) => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "#000";
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = (top, under) => {
    const a = top[3] + under[3] * (1 - top[3]);
    return a === 0 ? [0, 0, 0, 0] : [0, 1, 2].map((i) => (top[i] * top[3] + under[i] * under[3] * (1 - top[3])) / a).concat(a);
  };
  const background = (el) => {
    let acc = [0, 0, 0, 0];
    for (let at = el; at && acc[3] < 1; at = at.parentElement) acc = over(acc, rgba(getComputedStyle(at).backgroundColor));
    return over(acc, rgba(getComputedStyle(document.body).backgroundColor));
  };
  const luminance = ([r, g, b]) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  const outlineOf = (el) => {
    const style = getComputedStyle(el);
    return { style: style.outlineStyle, width: parseFloat(style.outlineWidth), offset: parseFloat(style.outlineOffset), color: style.outlineColor };
  };
  // A transparent outline paints nothing, so it is not a drawn one.
  const clear = (color) => /rgba?\(\s*\d+,\s*\d+,\s*\d+,\s*0\s*\)|\/\s*0\s*\)/.test(color);
  const outline = outlineOf(node);
  const drawn = outline.style !== "none" && outline.width >= 2 && !clear(outline.color);
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;visibility:hidden;color:rgb(255 0 255);outline-color:var(--accent)";
  document.body.append(probe);
  const accent = getComputedStyle(probe).outlineColor;
  probe.remove();
  const other_ = sibling ? outlineOf(sibling) : null;
  return {
    missing: null,
    name: (node.getAttribute("aria-label") ?? node.textContent ?? "").trim().slice(0, 40),
    tag: node.tagName.toLowerCase(),
    outline,
    drawn,
    inset: outline.offset < 0,
    fading,
    accent: outline.color === accent,
    // An outline outside the row sits on what is around the row; one inside sits on the row.
    contrast: Math.round(ratio(rgba(outline.color), background(outline.offset >= 0 ? (node.parentElement ?? node) : node)) * 100) / 100,
    siblingDrawn: other_ ? other_.style !== "none" && other_.width >= 2 && !clear(other_.color) : null,
  };
}

// Each row's outline and fill, for the steps that move the pointer after the keyboard has the highlight. Forced colors make a
// transparent outline visible, so a row counts as outlined on its style and width alone when `forced` is set.
function rowStates({ rows, forced }) {
  const clear = (color) => /rgba?\(\s*\d+,\s*\d+,\s*\d+,\s*0\s*\)|\/\s*0\s*\)/.test(color);
  return [...document.querySelectorAll(rows)].map((node, index) => {
    const style = getComputedStyle(node);
    const outlined = style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 2;
    return { index, drawn: outlined && (forced || !clear(style.outlineColor)), filled: !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(style.backgroundColor) };
  });
}

// Reads the outline on the focused control, or on a blurred control marked invalid. The expected colors are read from
// probes in the page, so a token that does not resolve fails the color check. The outline's outer box is the border box
// grown by offset plus width (shrunk for an inside outline); it must lie inside every ancestor that clips its overflow.
async function inspectRing(page, selector) {
  const nodes = await page.evaluateHandle((selector) => {
    if (selector) {
      const el = [...document.querySelectorAll(selector)].find((node) => node.getClientRects().length > 0);
      if (!el) return [];
      el.blur();
      el.setAttribute("aria-invalid", "true");
      return [el];
    }
    const el = document.activeElement;
    if (!el || el === document.body) return [];
    const host = el.closest("label") ?? el;
    const sibling = [...(el.parentElement?.children ?? [])].find((node) => node !== el && node.tagName === el.tagName && node.getClientRects().length > 0);
    return [el, host, sibling];
  }, selector);
  try {
    await settled(nodes, { filter: "all" });
    const ring = await nodes.evaluate(ringAtRest, selector);
    if (selector || !ring) return ring;
    // Blurring can change a wrapper's border or fill. Measure the same boxes after the transition.
    const boxes = await nodes.evaluateHandle(([el]) => {
      const parents = [el.parentElement, el.parentElement?.parentElement].filter(Boolean);
      return parents;
    });
    try {
      const focusedPaint = await boxes.evaluate(boxPaint);
      await nodes.evaluate(([el]) => el.blur());
      await settled(boxes, { filter: "all" });
      const after = await nodes.evaluate(([el]) => {
        const style = getComputedStyle(el);
        return style.outlineStyle === "none" || parseFloat(style.outlineWidth) === 0;
      });
      const wrapper = await boxes.evaluate(boxPaint) !== focusedPaint;
      return { ...ring, blurred: after, wrapper };
    } finally {
      await nodes.evaluate(([el]) => el.focus({ focusVisible: true, preventScroll: true }));
      await boxes.dispose();
    }
  } finally {
    await nodes.dispose();
  }
}

function boxPaint(boxes) {
  return boxes.map((box) => `${getComputedStyle(box).borderTopColor} ${getComputedStyle(box).backgroundColor}`).join("|");
}

function ringAtRest([el, host, sibling], selector) {
  if (!el) return selector ? { missing: true } : null;
  const probe = (token) => {
    const el = document.createElement("div");
    el.style.cssText = `position:absolute;visibility:hidden;color:rgb(255 0 255);outline-color:var(${token})`;
    document.body.append(el);
    const color = getComputedStyle(el).outlineColor;
    el.remove();
    return color;
  };
  const accent = probe("--accent");
  const error = probe("--status-error");
  const outlineOf = (node) => {
    const style = getComputedStyle(node);
    return { style: style.outlineStyle, width: parseFloat(style.outlineWidth), offset: parseFloat(style.outlineOffset), color: style.outlineColor };
  };
  const clippedBy = (node, outline) => {
    const grow = outline.offset + outline.width;
    const rect = node.getBoundingClientRect();
    const box = { left: rect.left - grow, top: rect.top - grow, right: rect.right + grow, bottom: rect.bottom + grow };
    const cut = [];
    for (let at = node.parentElement; at && at !== document.documentElement; at = at.parentElement) {
      const style = getComputedStyle(at);
      if (style.overflowX === "visible" && style.overflowY === "visible") continue;
      const clip = at.getBoundingClientRect();
      if (box.left < clip.left - 0.5 || box.top < clip.top - 0.5 || box.right > clip.right + 0.5 || box.bottom > clip.bottom + 0.5) cut.push(`${at.tagName.toLowerCase()}${at.getAttribute("data-slot") ? `[${at.getAttribute("data-slot")}]` : ""}`);
    }
    return cut;
  };
  if (selector) {
    const outline = outlineOf(el);
    const focused = document.activeElement === el;
    el.removeAttribute("aria-invalid");
    return { missing: false, outline, focused, error };
  }

  // The color a row shows: its own background composited over every background under it, as four channels.
  const paintOf = (node) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#808080";
    ctx.fillRect(0, 0, 1, 1);
    const chain = [];
    for (let at = node; at; at = at.parentElement) chain.unshift(at);
    for (const at of chain) {
      ctx.fillStyle = getComputedStyle(at).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
    }
    return [...ctx.getImageData(0, 0, 1, 1).data];
  };
  const fill = sibling ? paintOf(el).map((value, i) => Math.abs(value - paintOf(sibling)[i])) : [];
  const rect = el.getBoundingClientRect();
  const implicit = { BUTTON: "button", A: "link", TEXTAREA: "textbox", SELECT: "combobox", SUMMARY: "button", IFRAME: "iframe" };
  const typed = { checkbox: "checkbox", radio: "radio", range: "slider", search: "searchbox", file: "button" };
  const role = el.getAttribute("role") ?? (el.tagName === "INPUT" ? (typed[el.type] ?? "textbox") : (implicit[el.tagName] ?? el.tagName.toLowerCase()));
  const labelled = el.getAttribute("aria-labelledby")?.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ").trim();
  const labels = el.labels ? [...el.labels].map((label) => label.textContent).join(" ").trim() : "";
  const name = (el.getAttribute("aria-label") ?? labelled ?? "") || labels || el.textContent?.trim().slice(0, 60) || el.getAttribute("placeholder") || el.getAttribute("title") || "";
  return {
    tag: el.tagName.toLowerCase(),
    slot: el.dataset?.slot ?? null,
    role,
    name,
    background: fill.some((delta) => delta >= 4),
    palette: el.hasAttribute("cmdk-input"),
    composer: el.tagName === "TEXTAREA" && el.getAttribute("placeholder") === "Ask anything",
    outline: outlineOf(el),
    accent,
    cut: clippedBy(el, outlineOf(el)),
    // The clips the plan names: a scroller, a sidebar row and a diff line must keep their whole outline.
    clipCase: (() => {
      const style = getComputedStyle(el);
      const scrolls = ["auto", "scroll"].includes(style.overflowX) || ["auto", "scroll"].includes(style.overflowY);
      return scrolls || Boolean(el.closest("[data-chat-row]")) || Boolean(el.closest("[data-diff-line]"));
    })(),
    tabindex: el.getAttribute("tabindex"),
    cls: String(el.className).slice(0, 120),
    id: `${el.tagName}|${name}|${Math.round(rect.x)},${Math.round(rect.y)}`,
  };
}

// Tab until every named control has had the keyboard focus, reading the ring at each stop on the way. A stop inside an
// iframe leaves the parent's focused element unchanged, so the walk keeps pressing Tab. Running out of presses with a
// control still unreached fails the region, so a walk that ends early or goes round in a loop cannot pass.
// With `within`, the walk starts at that container, so Tab goes to its first control. Chrome makes a list that scrolls
// focusable, so a walk that starts from a blurred field can land on the list and never come back to the field.
async function walk(page, targets, within) {
  await page.evaluate((selector) => {
    const root = selector ? document.querySelector(selector) : null;
    if (root) root.focus();
    else {
      // A blurred field still marks where Tab starts, so a composer that already had focus would hide the controls
      // before it. A throwaway element focused at the top of the page moves that start to the top.
      document.activeElement?.blur();
      const start = document.createElement("span");
      start.tabIndex = -1;
      document.body.prepend(start);
      start.focus();
      start.remove();
    }
  }, within);
  const maxStops = await page.evaluate(({ selector, floor }) => {
    const scope = selector ? document.querySelector(selector) : document;
    if (!scope) return floor;
    const focusables = scope.querySelectorAll("a[href], button, input, textarea, select, iframe, summary, [tabindex]:not([tabindex='-1'])").length;
    return Math.max(floor, focusables + 40);
  }, { selector: within ?? null, floor: MAX_STOPS });
  const stops = [];
  const missing = new Set(targets.map((target) => `${target.role} ${target.name}`));
  let last = null;
  for (let i = 0; i < maxStops && missing.size > 0; i += 1) {
    await page.keyboard.press("Tab");
    const stop = await inspectRing(page);
    if (!stop || stop.id === last) continue;
    last = stop.id;
    stops.push(stop);
    for (const target of targets) if (stop.role === target.role && target.name.test(stop.name)) missing.delete(`${target.role} ${target.name}`);
  }
  return { stops, missing: [...missing] };
}

const FIXTURE = randomUUID().slice(0, 8);
const NOTE = `I keep a focus ring fixture ${FIXTURE}`;
const FILE_NAME = `focus-ring-${FIXTURE}.txt`;

export default async function focusRings({ page, origin, step, shot }) {
  const check = async (label, targets, within) => {
    const { stops, missing } = await walk(page, targets, within);
    // A segmented item's outline sits on its track's 2px edge, offset 0 (proto/core/css/base.css .seg).
    const offsetFits = (stop) => stop.outline.offset === 2 || stop.outline.offset === -2 || (stop.outline.offset === 0 && stop.slot === "toggle-group-item");
    const shows = (stop) => stop.outline.style === "solid" && stop.outline.width === 2 && offsetFits(stop) && stop.outline.color === stop.accent;
    const bare = stops.filter((stop) => !shows(stop) && !OTHER_MARKS.some((mark) => mark.test(stop)));
    const cut = stops.filter((stop) => shows(stop) && stop.cut.length > 0 && stop.clipCase);
    const clippedElsewhere = stops.filter((stop) => shows(stop) && stop.cut.length > 0 && !stop.clipCase);
    if (clippedElsewhere.length) console.log(`${label}: outline partly clipped on ${clippedElsewhere.map((stop) => `${stop.tag} "${stop.name.slice(0, 30)}" by ${stop.cut.join(" > ")}`).join("; ")}`);
    const stuck = stops.filter((stop) => shows(stop) && !stop.blurred);
    step(
      `${label}: Tab reaches ${targets.map((target) => `${target.role} ${target.name.source}`).join(", ")}`,
      missing.length === 0,
      `${stops.length} stops, unreached ${missing.join(", ")}, reached ${stops.map((stop) => `${stop.role} "${stop.name}"`).join("; ")}`,
    );
    step(
      `${label}: every focus stop shows a 2px solid outline in the accent, 2px out or 2px in`,
      bare.length === 0,
      bare.map((stop) => `${stop.tag} "${stop.name}" outline ${JSON.stringify(stop.outline)}, accent ${stop.accent}, tabindex ${stop.tabindex}, class ${stop.cls}`).join("; "),
    );
    step(`${label}: no scroller, sidebar row or diff line has its outline cut by an ancestor that clips`, cut.length === 0, cut.map((stop) => `${stop.tag} "${stop.name}" cut by ${stop.cut.join(" > ")}`).join("; "));
    step(`${label}: each outline goes away on blur`, stuck.length === 0, stuck.map((stop) => `${stop.tag} "${stop.name}"`).join("; "));
  };
  const invalid = async (label, selector) => {
    const ring = await inspectRing(page, selector);
    step(
      `${label}: an invalid control that is not focused shows a 2px solid outline in the error color`,
      !ring.missing && !ring.focused && ring.outline.style === "solid" && ring.outline.width === 2 && ring.outline.color === ring.error,
      ring.missing ? `no visible ${selector}` : `outline ${JSON.stringify(ring.outline)}, error ${ring.error}, focused ${ring.focused}`,
    );
  };
  const prompt = async (text, fileName) => {
    const replies = page.locator('[data-message-role="assistant"]');
    const before = await replies.count();
    const composer = page.getByPlaceholder("Ask anything");
    await composer.fill(text);
    if (fileName) {
      await composer.evaluate((element, name) => {
        const data = new DataTransfer();
        data.items.add(new File(["focus ring fixture"], name, { type: "text/plain" }));
        element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
      }, fileName);
      await page.getByText(fileName, { exact: true }).first().waitFor({ timeout: 10_000 });
      const send = page.getByRole("button", { name: "Send", exact: true });
      await eventually(() => send.isEnabled(), (enabled) => enabled, { timeoutMs: 10_000, what: "the attached file to finish uploading" });
    }
    await composer.press("Enter");
    await page.waitForFunction((count) => document.querySelectorAll('[data-message-role="assistant"]').length > count, before, { timeout: 30_000 });
    await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden", timeout: 30_000 });
  };

  const savedTheme = (await (await page.request.get(`${origin}/api/preferences`)).json()).theme;
  await page.request.patch(`${origin}/api/preferences`, { data: { theme: "dark" } });
  const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
  // Hydration focuses the composer. Wait before moving focus or clicking the chat controls.
  const chatReady = () => eventually(() => page.getByPlaceholder("Ask anything").isEnabled(), Boolean, { timeoutMs: 15_000, what: "the chat to hydrate" });
  const openChat = async () => {
    await page.goto(`${origin}/c/${id}`);
    await chatReady();
  };
  try {
    await openChat();
    await prompt("[qa:plain] one");
    await prompt("[qa:wide-code] show the script");
    await prompt("[qa:think-now] think");
    await prompt("[qa:artifact-form-now] build a signup form");
    await prompt(`[qa:remember] ${NOTE}`);
    await prompt("[qa:plain] a file", FILE_NAME);
    await page.reload();
    await chatReady();
    await check("chat with replies, a code block and an artifact card", REGIONS.chat);
    await shot("chat");

    await page.locator("[data-artifact-card]").last().getByRole("button", { name: /^Open / }).click();
    await page.getByRole("button", { name: "Close", exact: true }).first().waitFor({ timeout: 10_000 });
    await check("artifact panel", REGIONS.artifactPanel);
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Share", exact: true }).first().click();
    await page.getByRole("dialog").waitFor({ timeout: 10_000 });
    await page.getByRole("region", { name: "Preview" }).waitFor({ timeout: 15_000 });
    const create = page.getByRole("button", { name: "Create link", exact: true });
    await create.waitFor({ timeout: 15_000 });
    await eventually(() => create.isEnabled(), (enabled) => enabled, { timeoutMs: 15_000, what: "Create link to enable" });
    await check("Share dialog", REGIONS.share, DIALOG);
    await page.keyboard.press("Escape");

    await page.getByPlaceholder("Ask anything").click();
    await page.keyboard.press("Control+K");
    await page.getByRole("dialog", { name: "Command palette" }).waitFor({ timeout: 5_000 });
    await check("command palette", REGIONS.palette, DIALOG);
    await page.keyboard.press("Escape");

    for (const path of PAGES) {
      await page.goto(`${origin}${path}`);
      await page.waitForLoadState("networkidle").catch(() => {});
      if (path === "/settings") {
        for (const [theme, label] of Object.entries(THEMES)) {
          await page.request.patch(`${origin}/api/preferences`, { data: { theme } });
          await page.goto(`${origin}${path}`);
          await page.waitForLoadState("networkidle").catch(() => {});
          await check(`${path} in ${label}`, REGIONS[path](label));
          await invalid(`${path} select in ${label}`, '[data-slot="select-trigger"]');
        }
      } else {
        await check(path, path === "/files" ? REGIONS[path](FILE_NAME.replace(".", "\\.")) : REGIONS[path]);
      }
    }

    await page.goto(`${origin}/memory`);
    await page.getByRole("button", { name: "Edit" }).first().click();
    await page.getByRole("textbox", { name: "Memory" }).waitFor({ timeout: 10_000 });
    await check("memory editor", REGIONS.memoryEditor);

    await page.goto(`${origin}/settings`);
    await page.getByRole("button", { name: /^Edit / }).first().click();
    await page.getByRole("dialog").waitFor({ timeout: 10_000 });
    await check("connection dialog", REGIONS.connection, DIALOG);
    await invalid("connection dialog input", '[role="dialog"] [data-slot="input"]');
    await shot("connection-dialog");

    // The outline takes the chosen accent.
    for (const accent of ["cobalt", "ink"]) {
      await page.request.patch(`${origin}/api/preferences`, { data: { theme: "dark", accent } });
      await page.goto(`${origin}/settings`);
      await page.waitForLoadState("networkidle").catch(() => {});
      await check(`/settings in Dark with ${accent}`, REGIONS["/settings"]("Dark"));
    }
    await page.request.patch(`${origin}/api/preferences`, { data: { accent: "pear" } });
    await shot("settings-focus");

    // A row the keyboard highlights draws a 2px inset outline in the accent that contrasts 3:1 with the row's background,
    // and a row the pointer highlights draws none. Each surface opens by a click, so the pointer is the last input;
    // hovering a row must leave it bare, and an arrow key then must draw the outline on the row it reaches.
    for (const [theme, label] of [["dark", "Dark"], ["dim", "Dim"], ["light", "Light"]]) {
      await page.request.patch(`${origin}/api/preferences`, { data: { theme, accent: "pear" } });
      const surfaces = [
        {
          name: "chat row menu",
          open: async () => {
            await openChat();
            await page.getByRole("button", { name: /^Actions for / }).first().click();
            await page.getByRole("menu").waitFor({ timeout: 10_000 });
          },
          rows: '[role="menu"] [role="menuitem"]',
          hover: async () => page.getByRole("menuitem").nth(1).hover(),
          arrow: () => page.keyboard.press("ArrowDown"),
          focused: '[role="menu"] [role="menuitem"]:focus',
          unfocused: '[role="menu"] [role="menuitem"]:not(:focus)',
          // A point over the page behind the menu, on no row.
          empty: async () => page.mouse.move(4, 4),
        },
        {
          name: "select",
          open: async () => {
            await page.goto(`${origin}/settings`);
            await page.waitForLoadState("networkidle").catch(() => {});
            await page.locator('[data-slot="select-trigger"]').first().click();
            await page.getByRole("listbox").waitFor({ timeout: 10_000 });
          },
          rows: '[role="listbox"] [role="option"]',
          hover: async () => page.getByRole("option").last().hover(),
          arrow: () => page.keyboard.press("ArrowUp"),
          focused: '[role="listbox"] [role="option"][data-highlighted]',
          unfocused: '[role="listbox"] [role="option"]:not([data-highlighted])',
        },
        {
          name: "command palette",
          open: async () => {
            await openChat();
            await page.getByRole("button", { name: /^Search/ }).first().click();
            await page.getByRole("dialog", { name: "Command palette" }).waitFor({ timeout: 10_000 });
          },
          rows: "[cmdk-item]",
          hover: async () => page.locator("[cmdk-item]").nth(2).hover(),
          arrow: () => page.keyboard.press("ArrowDown"),
          focused: '[cmdk-item][data-selected="true"]',
          unfocused: '[cmdk-item][data-selected="false"]',
          // The search field above the results, which is no row.
          empty: async () => {
            const box = await page.getByRole("dialog", { name: "Command palette" }).getByRole("combobox").boundingBox();
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          },
        },
        {
          name: "model picker",
          open: async () => {
            await openChat();
            await page.locator("[data-model-chip]").first().click();
            await page.locator("[data-model-option]").first().waitFor({ timeout: 10_000 });
          },
          rows: "[data-model-option]",
          hover: async () => page.locator("[data-model-option]").nth(1).hover(),
          arrow: () => page.keyboard.press("Tab"),
          focused: "[data-model-option]:focus",
          unfocused: "[data-model-option]:not(:focus)",
        },
        {
          name: "tools sheet",
          open: async () => {
            await openChat();
            await page.locator("[data-tools-trigger]").first().click();
            await page.getByRole("switch").first().waitFor({ timeout: 10_000 });
          },
          rows: '[role="switch"]',
          hover: async () => page.getByRole("switch").first().hover(),
          arrow: async () => {
            await page.keyboard.press("Shift");
            await page.getByRole("switch").first().focus();
          },
          focused: '[role="switch"]:focus',
          unfocused: '[role="switch"]:not(:focus)',
        },
        {
          name: "sidebar row",
          open: async () => {
            await openChat();
            await page.locator("[data-chat-row] a").first().waitFor({ timeout: 10_000 });
          },
          rows: "[data-chat-row] a",
          hover: async () => page.locator("[data-chat-row] a").first().hover(),
          arrow: async () => {
            await page.keyboard.press("Shift");
            await page.locator("[data-chat-row] a").first().focus();
          },
          focused: "[data-chat-row] a:focus",
          unfocused: "[data-chat-row] a:not(:focus)",
        },
      ];
      for (const surface of surfaces) {
        await surface.open();
        await surface.hover();
        // The row the pointer is on: the row with focus or the selected mark, else the first row. It must show no outline.
        const underPointer = await page.evaluate((rowSelector) => {
          const all = [...document.querySelectorAll(rowSelector)];
          const node = all.find((candidate) => candidate.matches(":focus, [data-highlighted], [data-selected='true']")) ?? all[0];
          if (!node) return null;
          const style = getComputedStyle(node);
          const clear = /rgba?\(\s*\d+,\s*\d+,\s*\d+,\s*0\s*\)|\/\s*0\s*\)/.test(style.outlineColor);
          return { style: style.outlineStyle, width: parseFloat(style.outlineWidth), clear };
        }, surface.rows);
        step(`${label}: pointer hover on a ${surface.name} row draws no outline`, underPointer !== null && (underPointer.style === "none" || underPointer.width === 0 || underPointer.clear), JSON.stringify(underPointer));
        await surface.arrow();
        const reading = await readKeyboardRow(page, { row: surface.focused, other: surface.unfocused });
        step(
          `${label}: a keyboard-focused ${surface.name} row draws a 2px accent outline that contrasts 3:1 with the row`,
          !reading.missing && reading.drawn && reading.accent && reading.contrast >= 3 && reading.siblingDrawn !== true && reading.fading === 0,
          reading.missing ? `no ${surface.name} row had the keyboard` : `${reading.tag} "${reading.name}" outline ${JSON.stringify(reading.outline)}, contrast ${reading.contrast}, an unfocused sibling draws one: ${reading.siblingDrawn}, outline-color transitions running: ${reading.fading}`,
        );
        if (surface.name !== "sidebar row" && surface.name !== "tools sheet") step(`${label}: the keyboard-focused ${surface.name} row's outline is inside the row`, !reading.missing && reading.inset, `offset ${reading.outline?.offset}`);
        if (surface.empty) {
          // The keyboard moved the highlight. The pointer then moves over no row, which must change nothing, and then onto another
          // row, where hover takes over: that row shows the fill and no row shows the keyboard's outline.
          const rowsOf = () => page.evaluate(rowStates, { rows: surface.rows });
          const keyed = (await rowsOf()).filter((row) => row.drawn).map((row) => row.index);
          await surface.empty();
          const afterEmpty = (await rowsOf()).filter((row) => row.drawn).map((row) => row.index);
          step(`${label}: a ${surface.name} row the keyboard highlighted keeps its outline when the pointer moves over no row`, keyed.length === 1 && afterEmpty.length === 1 && afterEmpty[0] === keyed[0], `outlined before ${JSON.stringify(keyed)}, after ${JSON.stringify(afterEmpty)}`);
          const other = keyed[0] === 0 ? 1 : 0;
          await page.locator(surface.rows).nth(other).hover();
          const hovered = await eventually(
            rowsOf,
            (states) => states.filter((row) => row.drawn).length === 0,
            { timeoutMs: 3_000, what: `the ${surface.name} outline to leave when the pointer reaches a row` },
          ).catch(rowsOf);
          step(`${label}: moving the pointer onto another ${surface.name} row gives it the fill and leaves no outline`, hovered.filter((row) => row.drawn).length === 0 && hovered[other]?.filled === true, JSON.stringify(hovered.slice(0, 4)));
        }
        await page.keyboard.press("Escape");
      }
    }
    await page.request.patch(`${origin}/api/preferences`, { data: { theme: "dark", accent: "pear" } });

    // With forced colors every stop draws an outline the system paints, including a menu row.
    await page.emulateMedia({ forcedColors: "active" });
    await page.goto(`${origin}/settings`);
    await page.waitForLoadState("networkidle").catch(() => {});
    const forced = await walk(page, REGIONS["/settings"]("Dark"));
    // A fill does not survive forced colors, so only the composer, the palette, a frame and a script-focused container may lack an outline.
    const unpainted = forced.stops.filter((stop) => (stop.outline.style === "none" || stop.outline.width === 0) && !(stop.composer || stop.palette || stop.tag === "iframe" || stop.tabindex === "-1"));
    step("forced colors: every /settings stop has an outline the system can paint", forced.missing.length === 0 && unpainted.length === 0, unpainted.map((stop) => `${stop.tag} "${stop.name}" ${JSON.stringify(stop.outline)}`).join("; ") || `unreached ${forced.missing.join(", ")}`);
    // A menu or a select opened by the mouse has no keyboard highlight, so no row may carry an outline; forced colors paint a
    // transparent one. After an arrow key exactly one row has it.
    for (const [name, open, rows, arrow] of [
      [
        "menu",
        async () => {
          await openChat();
          await page.getByRole("button", { name: /^Actions for / }).first().click();
          await page.getByRole("menu").waitFor({ timeout: 10_000 });
        },
        '[role="menu"] [role="menuitem"]',
        "ArrowDown",
      ],
      [
        "select",
        async () => {
          await page.goto(`${origin}/settings`);
          await page.waitForLoadState("networkidle").catch(() => {});
          await page.locator('[data-slot="select-trigger"]').first().click();
          await page.getByRole("listbox").waitFor({ timeout: 10_000 });
        },
        '[role="listbox"] [role="option"]',
        "ArrowUp",
      ],
    ]) {
      await open();
      const byMouse = (await page.evaluate(rowStates, { rows, forced: true })).filter((row) => row.drawn);
      await page.keyboard.press(arrow);
      const byKey = await eventually(
        async () => (await page.evaluate(rowStates, { rows, forced: true })).filter((row) => row.drawn),
        (drawn) => drawn.length === 1,
        { timeoutMs: 3_000, what: `one ${name} row to take the keyboard outline` },
      ).catch(async () => (await page.evaluate(rowStates, { rows, forced: true })).filter((row) => row.drawn));
      step(`forced colors: a ${name} opened by the mouse has no row with an outline, and after an arrow key exactly one has`, byMouse.length === 0 && byKey.length === 1, `rows outlined after the mouse opened it: ${byMouse.length}; after ${arrow}: ${byKey.length}`);
      await page.keyboard.press("Escape");
    }
    await openChat();
    await page.getByRole("button", { name: /^Actions for / }).first().click();
    await page.getByRole("menu").waitFor({ timeout: 10_000 });
    await page.keyboard.press("ArrowDown");
    const forcedRow = await inspectRing(page);
    step("forced colors: a focused menu row has an outline the system can paint", forcedRow?.outline.style !== "none" && forcedRow?.outline.width > 0, JSON.stringify(forcedRow?.outline));
    await page.keyboard.press("Escape");
    await page.emulateMedia({ forcedColors: "none" });
  } finally {
    await page.request.delete(`${origin}/api/chats/${id}`);
    await page.request.patch(`${origin}/api/preferences`, { data: { theme: savedTheme } });
    const { items } = await (await page.request.get(`${origin}/api/files?q=${FIXTURE}`)).json();
    for (const file of items.filter((entry) => entry.name === FILE_NAME)) await page.request.delete(`${origin}/api/files/${file.id}`);
    const { memories } = await (await page.request.get(`${origin}/api/memories`)).json();
    for (const memory of memories.filter((entry) => entry.text === NOTE)) await page.request.delete(`${origin}/api/memories/${memory.id}`);
  }
}
