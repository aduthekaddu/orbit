import { readFileSync } from "node:fs";
import { eventually } from "../../../../src/lib/eventually.mjs";
import { parseColor, parseEasing, parseShadow } from "../../../../scripts/parity/color.mjs";

// Stage 27: the thread against the core prototype's thread.css, message.css, reply.css, activity.css, table.css and
// empty.css, as scripts/parity/extract-prototype.mjs read them into data/prototype-core.json (`thread`). Lengths are
// compared within 0.5px, colors within 1 of 255, durations within 5ms and curves within 0.001. Gaps between blocks are
// read from the boxes, so a margin that collapses into another counts as the space a reader sees. Then the thread at
// every window and text size. scripts/parity/audit.mjs is not on main yet, so the size audit lives in this file.

const FIXTURE = JSON.parse(readFileSync(new URL("../data/prototype-core.json", import.meta.url), "utf8"));
const P = FIXTURE.thread;
const TOKENS = FIXTURE.tokens.dark.pear;
const BASE = { theme: "dark", accent: "pear", textSize: "md", chatWidth: "normal", replyFont: "sans" };
const WIDTHS = [320, 375, 390, 480, 768, 1024, 1440, 1920, 2560];
const HEIGHTS = [375, 812];
const CSS_EASE = { kind: "cubic-bezier", points: [0.25, 0.1, 0.25, 1] };
const CURVES = ["--ease-out", "--ease-out-strong", "--ease-move", "--ease-standard", "--ease-pop"].map((name) => TOKENS[name]);
const MARKDOWN = "[qa:markdown] Write a deploy guide for Orbit.";
const LAST_WORDS = "only a guess about the future";
const LONG_PROMPT = `[qa:plain] ${Array.from({ length: 24 }, (_, i) => `Line ${i + 1} of a long prompt that asks for a plan and keeps going so the bubble wraps.`).join("\n")}`;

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
    equal(what, got, want) {
      if (got !== want) problems.push(`${what} ${got}, expected ${want}`);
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
  let opacity = 1;
  for (let node = el; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
  return {
    width: pseudo ? px(style.width) : rect.width,
    height: pseudo ? px(style.height) : rect.height,
    left: rect.left,
    right: rect.right,
    top: rect.top,
    bottom: rect.bottom,
    insetLeft: px(style.left),
    insetTop: px(style.top),
    minWidth: px(style.minWidth),
    radii: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius].map(px),
    borders: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].map(px),
    padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(px),
    margin: [style.marginTop, style.marginRight, style.marginBottom, style.marginLeft].map(px),
    gap: px(style.columnGap),
    fontSize: px(style.fontSize),
    lineHeight: px(style.lineHeight),
    fontWeight: Number(style.fontWeight),
    fontFamily: style.fontFamily,
    letterSpacing: px(style.letterSpacing),
    color: style.color,
    background: style.backgroundColor,
    boxShadow: style.boxShadow,
    borderLeftColor: style.borderLeftColor,
    decorationColor: style.textDecorationColor,
    decorationThickness: px(style.textDecorationThickness),
    underlineOffset: px(style.textUnderlineOffset),
    listStyle: style.listStyleType,
    whiteSpace: style.whiteSpace,
    numeric: style.fontVariantNumeric,
    position: style.position,
    textAlign: style.textAlign,
    opacity,
    ownOpacity: Number(style.opacity),
    transition: { property: style.transitionProperty, duration: style.transitionDuration, easing: style.transitionTimingFunction },
    gridRows: style.gridTemplateRows,
    outlineOffset: px(style.outlineOffset),
    tabIndex: el.tabIndex,
    text: (el.innerText ?? "").trim(),
    mono: /Commit Mono/i.test(style.fontFamily),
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
  return { ...raw, color: color(raw.color), background: color(raw.background), borderLeftColor: color(raw.borderLeftColor), decorationColor: color(raw.decorationColor), boxShadow: parseShadow(raw.boxShadow), transitions };
}

async function read(locator, pseudo) {
  if ((await locator.count()) === 0) return null;
  return normalize(await locator.first().evaluate(styleIn, pseudo));
}

// Runs in the page: the parts of one assistant reply's Markdown, found by the elements a reader sees, not by class.
function replyParts(index) {
  const reply = document.querySelectorAll('[data-message-role="assistant"]')[index];
  if (!reply) return null;
  const root = reply.querySelector(".font-reply");
  const blockOf = (el) => {
    for (let node = el; node && node !== root; node = node.parentElement) if (node.parentElement === root) return node;
    return null;
  };
  const mark = (el, name) => {
    if (el) el.setAttribute("data-design-probe", `${el.getAttribute("data-design-probe") ?? ""} ${name}`.trim());
    return Boolean(el);
  };
  document.querySelectorAll("[data-design-probe]").forEach((el) => el.removeAttribute("data-design-probe"));
  const copy = reply.querySelector('button[aria-label="Copy code"]');
  const head = copy ? blockOf(copy) : null;
  const table = root?.querySelector("table");
  const blocks = root ? [...root.children] : [];
  const h2 = root?.querySelector(":scope > h2");
  const quote = root?.querySelector(":scope > blockquote");
  const found = {
    root: mark(root, "root"),
    h1: mark(root?.querySelector(":scope > h1"), "h1"),
    h2: mark(h2, "h2"),
    beforeH2: mark(h2?.previousElementSibling, "before-h2"),
    afterH2: mark(h2?.nextElementSibling, "after-h2"),
    h3: mark(root?.querySelector(":scope > h3"), "h3"),
    h4: mark(root?.querySelector(":scope > h4"), "h4"),
    p: mark(root?.querySelector(":scope > p"), "p"),
    pNext: mark(blocks.find((el, i) => el.tagName === "P" && blocks[i - 1]?.tagName === "P"), "p-next"),
    ul: mark(root?.querySelector(":scope > ol ul"), "ul"),
    li: mark(root?.querySelector(":scope > ol ul > li"), "li"),
    liNext: mark(root?.querySelector(":scope > ol ul > li + li"), "li-next"),
    ol: mark(root?.querySelector(":scope > ol"), "ol"),
    olLi: mark(root?.querySelector(":scope > ol > li"), "ol-li"),
    strong: mark(root?.querySelector("strong"), "strong"),
    link: mark(root?.querySelector("a[href]"), "link"),
    code: mark(root?.querySelector(":scope > p code"), "code"),
    codeParent: mark(root?.querySelector(":scope > p code")?.parentElement, "code-parent"),
    quote: mark(quote, "quote"),
    beforeQuote: mark(quote?.previousElementSibling, "before-quote"),
    head: mark(head, "code-head"),
    beforeHead: mark(head?.previousElementSibling, "before-code"),
    body: mark(head?.nextElementSibling, "code-body"),
    afterBody: mark(head?.nextElementSibling?.nextElementSibling, "after-code"),
    lang: mark(head?.querySelector("span:not(.sr-only)"), "code-lang"),
    pre: mark(head?.nextElementSibling?.querySelector("pre"), "code-pre"),
    copy: mark(copy, "code-copy"),
    copyIcon: mark(copy?.querySelector("svg"), "code-copy-icon"),
    wrap: mark([...(head?.querySelectorAll("button") ?? [])].find((button) => button.textContent.trim() === "Wrap"), "code-wrap"),
    tableBlock: mark(table ? blockOf(table) : null, "table-block"),
    beforeTable: mark(table ? blockOf(table)?.previousElementSibling : null, "before-table"),
    afterTable: mark(table ? blockOf(table)?.nextElementSibling : null, "after-table"),
    tableScroll: mark(table?.parentElement, "table-scroll"),
    th: mark(table?.querySelector("thead th:nth-child(2)"), "th"),
    thFirst: mark(table?.querySelector("thead th:first-child"), "th-first"),
    td: mark(table?.querySelector("tbody td:nth-child(2)"), "td"),
    tdFirst: mark(table?.querySelector("tbody td:first-child, tbody th:first-child"), "td-first"),
    regenerate: mark(reply.querySelector('button[aria-label="Regenerate"]'), "regenerate"),
    label: mark(reply.querySelector("[data-reply-label]"), "label"),
    branch: mark(reply.querySelector("[data-branch-picker]"), "branch"),
    branchCount: mark(reply.querySelector("[data-branch-picker] span"), "branch-count"),
    reply: mark(reply, "reply"),
  };
  const regenerate = reply.querySelector('button[aria-label="Regenerate"]');
  let foot = regenerate;
  while (foot && foot.parentElement !== reply) foot = foot.parentElement;
  found.foot = mark(foot, "foot");
  found.footButton = mark(reply.querySelector('button[aria-label="Copy"]'), "foot-button");
  found.lastBlock = mark(foot?.previousElementSibling, "last-block");
  return found;
}

// Runs in the page: the person's bubble in a user message, the element with the fill around the text.
function bubbleOf(index) {
  const message = document.querySelectorAll("[data-turn-id]")[index];
  if (!message) return null;
  document.querySelectorAll("[data-design-bubble]").forEach((el) => el.removeAttribute("data-design-bubble"));
  const filled = [...message.querySelectorAll("div")].filter((el) => {
    const background = getComputedStyle(el).backgroundColor;
    return background !== "rgba(0, 0, 0, 0)" && background !== "transparent" && el.innerText.trim().length > 0 && !el.closest("button");
  });
  const bubble = filled.at(-1) ?? null;
  bubble?.setAttribute("data-design-bubble", String(index));
  return Boolean(bubble);
}

function scrollerOf() {
  const message = document.querySelector("[data-message-id]");
  for (let node = message?.parentElement; node; node = node.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) {
      node.setAttribute("data-design-scroller", "");
      return true;
    }
  }
  return false;
}

// Runs in the page: what a reader would call broken in the thread at this size.
function auditThread({ touch }) {
  const problems = [];
  const width = innerWidth;
  if (document.documentElement.scrollWidth > width + 0.5) problems.push(`the page scrolls sideways (${document.documentElement.scrollWidth} in ${width})`);
  const message = document.querySelector("[data-message-id]");
  let scroller = null;
  for (let node = message?.parentElement; node; node = node.parentElement) if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) { scroller = node; break; }
  if (!scroller) return ["no thread scroller"];
  const port = scroller.getBoundingClientRect();
  if (scroller.scrollWidth > scroller.clientWidth + 1) {
    // Name the element that runs furthest past the edge and is not inside a scroller of its own.
    const inScroller = (el) => {
      for (let node = el.parentElement; node && node !== scroller; node = node.parentElement) if (getComputedStyle(node).overflowX !== "visible") return true;
      return false;
    };
    const widest = [...scroller.querySelectorAll("*")].filter((el) => !inScroller(el)).map((el) => ({ el, right: el.getBoundingClientRect().right })).sort((a, b) => b.right - a.right)[0];
    const what = widest ? `${widest.el.tagName.toLowerCase()} "${(widest.el.textContent ?? "").trim().slice(0, 30)}" to ${Math.round(widest.right)}` : "nothing found";
    problems.push(`the thread scrolls sideways (${scroller.scrollWidth} in ${scroller.clientWidth}: ${what})`);
  }
  const replies = [...document.querySelectorAll('[data-message-role="assistant"]')];
  const column = replies[0]?.getBoundingClientRect();
  for (const reply of replies) {
    for (const block of reply.querySelectorAll(".font-reply > *")) {
      const box = block.getBoundingClientRect();
      if (box.width === 0) continue;
      if (box.left < column.left - 0.5 || box.right > column.right + 0.5) problems.push(`a ${block.tagName.toLowerCase()} runs out of the column (${Math.round(box.left)} to ${Math.round(box.right)}, column ${Math.round(column.left)} to ${Math.round(column.right)})`);
    }
  }
  for (const table of document.querySelectorAll(".font-reply table")) {
    const scroll = table.parentElement;
    if (getComputedStyle(scroll).overflowX !== "auto") problems.push("a table does not scroll inside its own box");
  }
  const name = (node) => `"${(node.getAttribute("aria-label") || node.textContent || "").trim().slice(0, 24)}"`;
  const visible = (node) => node.checkVisibility({ opacityProperty: false }) && node.getClientRects().length > 0;
  // The thread's own buttons; the composer and the Jump to latest strip are other stages', and content scrolls under them.
  const footer = document.querySelector("[data-jump-strip]")?.parentElement?.parentElement;
  const buttons = [...scroller.querySelectorAll("button")].filter((button) => visible(button) && !footer?.contains(button));
  // Text that runs past its button. A touch hit area (::after) makes scrollWidth larger, so the text's own boxes are read.
  const clipsText = (button) => {
    const box = button.getBoundingClientRect();
    const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim() || node.parentElement.closest(".sr-only")) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const text = range.getBoundingClientRect();
      if (text.left < box.left - 1 || text.right > box.right + 1) return `${Math.round(text.width)} in ${Math.round(box.width)}`;
    }
    return null;
  };
  for (const button of buttons) {
    const box = button.getBoundingClientRect();
    const ellipsis = [button, ...button.querySelectorAll("*")].some((child) => getComputedStyle(child).textOverflow === "ellipsis");
    const clipped = ellipsis ? null : clipsText(button);
    if (clipped) problems.push(`${name(button)} clips its text (${clipped})`);
    if (box.left < port.left - 0.5 || box.right > port.right + 0.5) problems.push(`${name(button)} runs out of the thread (${Math.round(box.left)} to ${Math.round(box.right)})`);
    if (touch && button.closest('[data-message-role="assistant"]') && !button.closest("table, pre, .font-reply") && (box.width < 39.5 || box.height < 39.5)) problems.push(`${name(button)} is ${Math.round(box.width)} by ${Math.round(box.height)} on touch`);
  }
  for (let i = 0; i < buttons.length; i++) {
    for (let j = i + 1; j < buttons.length; j++) {
      const [p, q] = [buttons[i].getBoundingClientRect(), buttons[j].getBoundingClientRect()];
      const x = Math.min(p.right, q.right) - Math.max(p.left, q.left);
      const y = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
      if (x > 1 && y > 1 && !buttons[i].contains(buttons[j]) && !buttons[j].contains(buttons[i])) problems.push(`${name(buttons[i])} overlaps ${name(buttons[j])}`);
    }
  }
  for (const message of document.querySelectorAll("[data-turn-id]")) {
    const actions = [...message.querySelectorAll("button")].filter(visible);
    const text = [...message.querySelectorAll("[data-folded], div")].find((el) => el.querySelector("[data-folded]") === null && el.hasAttribute("data-folded"));
    const textBox = (text ?? message).getBoundingClientRect();
    for (const action of actions) {
      if (action.closest("[data-branch-picker]") || /Show (more|less)/.test(action.textContent)) continue;
      const box = action.getBoundingClientRect();
      if (text && Math.min(box.right, textBox.right) - Math.max(box.left, textBox.left) > 1 && Math.min(box.bottom, textBox.bottom) - Math.max(box.top, textBox.top) > 1) problems.push(`${name(action)} lies on the message text`);
    }
  }
  // At least four reply lines stay visible above the composer.
  if (footer) {
    const room = footer.getBoundingClientRect().top - port.top;
    const line = parseFloat(getComputedStyle(document.querySelector(".font-reply") ?? document.body).lineHeight) || 26;
    if (room < 4 * line - 0.5) problems.push(`only ${Math.round(room)}px of thread above the composer, under four lines of ${line}px`);
  }
  return problems;
}

export default async function designThread({ page, origin, mockUrl, step, shot }) {
  if (!mockUrl) throw new Error("design-thread needs launch --mock");
  const browser = page.context().browser();
  const prefs = (data) => page.request.patch(`${origin}/api/preferences`, { data });
  const saved = await (await page.request.get(`${origin}/api/preferences`)).json();
  const contexts = [];
  const chats = [];
  let storageState = null;
  const open = async (options = {}) => {
    // Copy writes to the clipboard, which a headless window allows only with the permission.
    const context = await browser.newContext({ storageState, viewport: { width: 1440, height: 900 }, permissions: ["clipboard-read", "clipboard-write"], ...options });
    contexts.push(context);
    return context.newPage();
  };
  // DESIGN_THREAD_ONLY=footer,table runs only the named parts, for a quick look while restyling.
  const only = process.env.DESIGN_THREAD_ONLY?.split(",").map((name) => name.trim());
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
  const send = async (target, text) => {
    const before = await target.locator('[data-message-role="assistant"]').count();
    const composer = target.getByPlaceholder("Ask anything");
    await eventually(() => composer.isEnabled(), Boolean, { timeoutMs: 15_000, what: "the composer to accept input" });
    await composer.fill(text);
    await composer.press("Enter");
    await target.waitForFunction((count) => document.querySelectorAll('[data-message-role="assistant"]').length > count, before, { timeout: 30_000 });
    await target.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden", timeout: 60_000 });
  };
  const probe = (target, name) => target.locator(`[data-design-probe~="${name}"]`);
  const goto = async (target, path) => {
    await target.goto(`${origin}${path}`);
    await target.locator('[data-message-role="assistant"]').first().waitFor({ timeout: 30_000 });
    await target.evaluate(() => document.fonts.ready);
    await quiet(target);
  };

  try {
    await prefs(BASE);
    await page.setViewportSize({ width: 1440, height: 900 });
    storageState = await page.context().storageState();
    // One chat: the markdown reply, regenerated so it has a branch picker; a reply with reasoning; a long prompt last.
    const id = await newChat();
    await page.goto(`${origin}/c/${id}`);
    await send(page, MARKDOWN);
    await page.getByText(LAST_WORDS).first().waitFor({ timeout: 60_000 });
    await page.locator('[data-message-role="assistant"]').last().getByRole("button", { name: "Regenerate" }).click();
    await page.locator("[data-branch-picker]").first().waitFor({ timeout: 30_000 });
    await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden", timeout: 60_000 });
    await page.getByText(LAST_WORDS).first().waitFor({ timeout: 60_000 });
    await send(page, "[qa:think-now] A short answer after some thought.");
    await send(page, "[qa:accents] A short answer with a bold word.");
    await send(page, LONG_PROMPT);
    // A third chat, so the empty chat has three recent chats to list.
    await newChat();
    const chatPath = `/c/${id}`;
    const tab = await open();
    await goto(tab, chatPath);

    // 1. The column and the thread's top padding.
    await part("column", async () => {
      const c = checker();
      const reply = await read(tab.locator('[data-message-role="assistant"]'));
      c.len("column width", reply.width, FIXTURE.column.normal);
      await prefs({ ...BASE, chatWidth: "wide" });
      const wide = await open();
      await goto(wide, chatPath);
      c.len("wide column width", (await read(wide.locator('[data-message-role="assistant"]'))).width, FIXTURE.column.wide);
      await wide.close();
      await prefs(BASE);
      await tab.evaluate(scrollerOf);
      const scroller = tab.locator("[data-design-scroller]");
      await scroller.evaluate((el) => { el.scrollTop = 0; });
      await tab.evaluate(bubbleOf, 0);
      const top = await tab.evaluate(() => document.querySelector('[data-design-bubble="0"]').getBoundingClientRect().top - document.querySelector("[data-design-scroller]").getBoundingClientRect().top);
      c.len("thread top padding (scroller top to the first bubble)", top, P.thread.padding[0]);
      const gutter = await scroller.evaluate((el) => getComputedStyle(el).scrollbarGutter);
      c.equal("scrollbar gutter", gutter, "stable both-edges");
      step(`column: ${FIXTURE.column.normal}px (wide ${FIXTURE.column.wide}), ${P.thread.padding[0]}px above the first message, a stable scrollbar gutter on both edges`, c.problems.length === 0, c.text());
    });

    // 2. The person's message.
    await part("bubble", async () => {
      await tab.evaluate(bubbleOf, 0);
      const bubble = await read(tab.locator('[data-design-bubble="0"]'));
      const c = checker()
        .lens("bubble radius", bubble.radii, P.bubble.radii)
        .lens("bubble padding", bubble.padding, P.bubble.padding)
        .len("bubble size", bubble.fontSize, P.bubble.fontSize)
        .len("bubble line height", bubble.lineHeight, P.bubble.lineHeight)
        .len("bubble weight", bubble.fontWeight, P.bubble.fontWeight, 0)
        .color("bubble fill", bubble.background, P.bubble.background)
        .lens("bubble border", bubble.borders, [0, 0, 0, 0]);
      const last = (await tab.locator("[data-turn-id]").count()) - 1;
      await tab.evaluate(bubbleOf, last);
      const long = await read(tab.locator(`[data-design-bubble="${last}"]`));
      const column = (await read(tab.locator('[data-message-role="assistant"]'))).width;
      c.len("long bubble width over the column", long.width / column, P.bubble.maxWidth / 100, 0.005);
      step("bubble: the prototype's quiet bubble (fill, radius 16 with a 6px tail, 10 14, 15.5/24, no border, 85% at most)", c.problems.length === 0, c.text());
    });

    // 3. Turn rhythm: 20px from a prompt to its reply, 40px from a reply to the next prompt.
    await part("rhythm", async () => {
      await tab.evaluate(bubbleOf, 1);
      const gaps = await tab.evaluate(() => {
        const bubble = document.querySelector('[data-design-bubble="1"]');
        const prompt = bubble.closest("[data-turn-id]");
        const replies = [...document.querySelectorAll('[data-message-role="assistant"]')];
        const before = replies.filter((reply) => reply.compareDocumentPosition(prompt) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1);
        const after = replies.find((reply) => prompt.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING);
        const firstBox = (el) => [...el.children].map((child) => child.getBoundingClientRect()).find((box) => box.height > 0);
        const lastBox = (el) => [...el.children].map((child) => child.getBoundingClientRect()).filter((box) => box.height > 0).at(-1);
        return { toReply: firstBox(after).top - bubble.getBoundingClientRect().bottom, toPrompt: bubble.getBoundingClientRect().top - lastBox(before).bottom };
      });
      const c = checker().len("prompt to reply", gaps.toReply, P.turnReply.margin[0]).len("reply to the next prompt", gaps.toPrompt, P.turnPerson.margin[0]);
      step(`rhythm: ${P.turnReply.margin[0]}px from a prompt to its reply, ${P.turnPerson.margin[0]}px from a reply to the next prompt`, c.problems.length === 0, c.text());
    });

    // 4. Reply text, headings, lists, links, inline code and the quote.
    await part("reply text", async () => {
      await tab.evaluate(replyParts, 0);
      const r = async (name, pseudo) => {
        const part = await read(probe(tab, name), pseudo);
        if (!part) throw new Error(`no ${name} in the markdown reply`);
        return part;
      };
      const p = await r("p");
      const c = checker()
        .len("reply size", p.fontSize, P.reply.fontSize)
        .len("reply line height", p.lineHeight, P.reply.lineHeight)
        .len("reply weight", p.fontWeight, P.reply.fontWeight, 0)
        .color("reply ink", p.color, P.reply.color)
        .ok(`reply family ${p.fontFamily} is not Schibsted Grotesk`, /Schibsted/.test(p.fontFamily));
      const pNext = await r("p-next");
      c.len("paragraph gap", pNext.top - (await tab.evaluate(() => document.querySelector('[data-design-probe~="p-next"]').previousElementSibling.getBoundingClientRect().bottom)), P.gaps.paragraph.above);
      const h2 = await r("h2");
      c.len("h2 size", h2.fontSize, P.h2.fontSize).len("h2 line height", h2.lineHeight, P.h2.lineHeight).len("h2 weight", h2.fontWeight, P.h2.fontWeight, 0).len("h2 tracking", h2.letterSpacing, parseFloat(P.h2.letterSpacing), 0.05);
      c.len("gap above h2", h2.top - (await r("before-h2")).bottom, P.gaps.heading.above);
      c.len("gap under h2", (await r("after-h2")).top - h2.bottom, P.gaps.heading.below);
      const h1 = await r("h1");
      c.len("h1 size", h1.fontSize, 22).len("h1 line height", h1.lineHeight, 28).len("h1 weight", h1.fontWeight, P.h2.fontWeight, 0);
      const h3 = await r("h3");
      c.len("h3 size", h3.fontSize, 16.5).len("h3 line height", h3.lineHeight, 24).len("h3 weight", h3.fontWeight, P.h2.fontWeight, 0);
      const h4 = await r("h4");
      c.len("h4 size", h4.fontSize, 16).len("h4 line height", h4.lineHeight, 26).len("h4 weight", h4.fontWeight, P.h2.fontWeight, 0);
      for (const heading of [h1, h2, h3, h4]) c.ok(`a heading in ${heading.fontFamily} is not the sans`, /Schibsted/.test(heading.fontFamily));
      const ul = await r("ul");
      c.len("list indent", ul.padding[3], P.ul.padding[3]).equal("list marker", ul.listStyle, "none");
      const bullet = await r("li", "::before");
      c.len("bullet size", bullet.width, P.bullet.width).len("bullet height", bullet.height, P.bullet.height).len("bullet left", bullet.insetLeft, P.bullet.left).len("bullet top", bullet.insetTop, P.bullet.top).color("bullet color", bullet.background, P.bullet.background);
      c.len("gap between items", (await r("li-next")).top - (await r("li")).bottom, P.liNext.margin[0]);
      const olLi = await r("ol-li");
      const marker = normalize(await probe(tab, "ol-li").evaluate((el) => {
        const style = getComputedStyle(el, "::marker");
        return { ...Object.fromEntries(["color", "fontWeight", "fontVariantNumeric"].map((key) => [key, style[key]])), background: "transparent", borderLeftColor: "transparent", decorationColor: "transparent", boxShadow: "none", transition: { property: "none", duration: "0s", easing: "ease" } };
      }));
      c.color("number color", marker.color, TOKENS["--ink-3"]).ok(`number is not tabular (${marker.fontVariantNumeric})`, /tabular-nums/.test(marker.fontVariantNumeric)).equal("number weight", Number(marker.fontWeight), 450);
      c.ok("numbered item has no hang", olLi.margin[3] + (await r("ol")).padding[3] > 0);
      const link = await r("link");
      c.color("link color", link.color, P.link.color).color("link underline", link.decorationColor, P.link.decorationColor).len("link underline thickness", link.decorationThickness, P.link.decorationThickness).len("link underline offset", link.underlineOffset, P.link.underlineOffset);
      c.transition("link underline transition", link.transitions["text-decoration-color"], P.link.transitions["text-decoration-color"]);
      const code = await r("code");
      const codeParent = await r("code-parent");
      c.len("inline code size over its paragraph", code.fontSize / codeParent.fontSize, P.inlineCode.fontSize / P.inlineCodeParent.fontSize, 0.005).lens("inline code padding", code.padding, P.inlineCode.padding).len("inline code radius", code.radii[0], P.inlineCode.radius).color("inline code fill", code.background, P.inlineCode.background).lens("inline code border", code.borders, [0, 0, 0, 0]).equal("inline code wrap", code.whiteSpace, P.inlineCode.whiteSpace).ok("inline code is not Commit Mono", code.mono);
      const quote = await r("quote");
      const rule = quote.borders[3] > 0 ? { width: quote.borders[3], color: quote.borderLeftColor } : quote.boxShadow.find((layer) => layer.inset && layer.x > 0) ? { width: quote.boxShadow.find((layer) => layer.inset && layer.x > 0).x, color: quote.boxShadow.find((layer) => layer.inset && layer.x > 0).color } : { width: 0, color: [0, 0, 0, 0] };
      const want = P.callout.boxShadow.find((layer) => layer.inset && layer.x > 0);
      c.len("quote rule", rule.width, want.x).color("quote rule color", rule.color, want.color).len("quote text inset", quote.padding[3] + Math.max(0, quote.borders[3]), P.callout.padding[3] + 0).color("quote fill", quote.background, [0, 0, 0, 0]).color("quote ink", quote.color, P.callout.color);
      c.len("gap above the quote", quote.top - (await r("before-quote")).bottom, P.gaps.callout.above);
      await tab.evaluate(replyParts, 2);
      c.len("bold weight", (await r("strong")).fontWeight, P.strong.fontWeight, 0);
      step("reply text: 16/26 in the reply face, 14px between blocks, the prototype's headings, bullets, link, inline code and quote", c.problems.length === 0, c.text());
    });

    // 5. The code block.
    await part("code block", async () => {
      await tab.evaluate(replyParts, 0);
      const r = async (name, pseudo) => read(probe(tab, name), pseudo);
      const head = await r("code-head");
      const body = await r("code-body");
      const pre = await r("code-pre");
      const lang = await r("code-lang");
      const c = checker()
        .len("code head height", head.height, P.codeHead.height)
        .lens("code head padding", head.padding, P.codeHead.padding)
        .len("code block radius (top)", head.radii[0], P.code.radius)
        .len("code block radius (bottom)", body.radii[2], P.code.radius)
        .color("code block surface", head.background.length ? (head.background[3] > 0 ? head.background : body.background) : body.background, P.code.background)
        .color("code body surface", body.background, P.code.background)
        .lens("code block border", [...head.borders, ...body.borders], [0, 0, 0, 0, 0, 0, 0, 0])
        .len("language size", lang.fontSize, P.codeLang.fontSize)
        .len("language line height", lang.lineHeight, P.codeLang.lineHeight)
        .color("language ink", lang.color, P.codeLang.color)
        .ok("the language label is in Commit Mono", !lang.mono)
        .len("code size", pre.fontSize, P.codePre.fontSize)
        .len("code line height", pre.lineHeight, P.codePre.lineHeight)
        .len("code text inset", (await probe(tab, "code-pre").evaluate((el) => el.querySelector("code").getBoundingClientRect().left - el.closest('[data-design-probe~="code-body"]').getBoundingClientRect().left)), P.codePre.padding[3])
        .len("code under the head", (await probe(tab, "code-pre").evaluate((el) => el.querySelector("code").getBoundingClientRect().top)) - head.bottom, P.codePre.padding[0])
        .len("gap above the code block", head.top - (await r("before-code")).bottom, P.gaps.code.above)
        .len("gap under the code block", (await r("after-code")).top - body.bottom, P.gaps.code.below);
      const copy = await r("code-copy");
      const icon = await r("code-copy-icon");
      c.equal("Copy reads", copy.text, "Copy").len("Copy icon", icon.width, P.copyIcon.width).len("Copy height", copy.height, FIXTURE.controls.textButton.height);
      await probe(tab, "code-copy").click();
      const done = await eventually(() => probe(tab, "code-copy").evaluate((el) => ({ text: el.innerText.trim(), label: el.getAttribute("aria-label"), check: el.querySelector("svg")?.getAnimations().map((a) => ({ name: a.animationName, duration: a.effect.getComputedTiming().duration })) ?? [] })), (value) => value.text === "Copied" || value.label === "Copied", { timeoutMs: 3000, what: "Copy to read Copied" }).catch((error) => ({ text: String(error.message).slice(0, 80), label: "", check: [] }));
      c.equal("Copy after a click reads", done.text, "Copied").equal("Copy after a click is named", done.label, "Copied");
      c.ok(`the check does not scale in over ${TOKENS["--dur-2"]}ms (${JSON.stringify(done.check)})`, done.check.some((a) => Math.abs(a.duration - TOKENS["--dur-2"]) <= 5));
      await probe(tab, "code-wrap").click();
      await settle(tab);
      const wrap = await r("code-wrap");
      c.color("pressed Wrap fill", wrap.background, TOKENS["--fill-selected"]);
      await probe(tab, "code-wrap").click();
      step("code block: the prototype's sunken block (radius 12, a 40px head with the language in 12.5 ink-3, Copy that reads Copied, 13.5/21 code with 16px sides, 28 above and 24 below)", c.problems.length === 0, c.text());
    });

    // 6. The table.
    await part("table", async () => {
      await quiet(tab);
      await tab.evaluate(replyParts, 0);
      const r = async (name) => read(probe(tab, name));
      const block = await r("table-block");
      const th = await r("th");
      const td = await r("td");
      const first = await r("td-first");
      const thFirst = await r("th-first");
      const scroll = await r("table-scroll");
      const rule = (part) => part.boxShadow.find((layer) => layer.inset && layer.y < 0);
      const c = checker()
        .lens("table border", block.borders, [0, 0, 0, 0])
        .len("table radius", block.radii[0], 0)
        .len("header height", th.height, P.th.height)
        .len("header size", th.fontSize, P.th.fontSize)
        .len("header line height", th.lineHeight, P.th.lineHeight)
        .len("header weight", th.fontWeight, P.th.fontWeight, 0)
        .color("header ink", th.color, P.th.color)
        .color("header rule", rule(th)?.color ?? null, rule(P.th).color)
        .len("row height", td.height, P.td.height)
        .len("cell size", td.fontSize, P.td.fontSize)
        .len("cell line height", td.lineHeight, P.td.lineHeight)
        .color("cell ink", td.color, P.td.color)
        .color("row rule", rule(td)?.color ?? null, rule(P.td).color)
        .len("cell inset", td.padding[3], P.td.padding[3])
        .ok(`cells are not tabular (${td.numeric})`, /tabular-nums/.test(td.numeric))
        .equal("first column", first.position, P.thFirst.position)
        .len("first column minimum", Math.max(first.minWidth, thFirst.minWidth), P.thFirst.minWidth)
        .color("first column fill", first.background, P.thFirst.background)
        .equal("header alignment", th.textAlign === "start" ? "left" : th.textAlign, "left")
        .equal("scroller takes focus", scroll.tabIndex, 0)
        .len("gap above the table", block.top - (await r("before-table")).bottom, P.gaps.table.above)
        .len("gap under the table", (await r("after-table")).top - block.bottom, (await probe(tab, "after-table").evaluate((el) => /^H[1-6]$/.test(el.tagName))) ? P.gaps.heading.above : P.gaps.table.below);
      await tab.keyboard.press("Tab");
      await probe(tab, "table-scroll").focus();
      await tab.keyboard.press("Shift+Tab");
      await tab.keyboard.press("Tab");
      const focused = await probe(tab, "table-scroll").evaluate((el) => ({ focused: document.activeElement === el, visible: el.matches(":focus-visible"), offset: parseFloat(getComputedStyle(el).outlineOffset) }));
      c.ok("the table scroller does not take keyboard focus", focused.focused && focused.visible).len("table focus outline offset", focused.offset, P.tableScrollFocusOffset);
      step("table: rules only, a 12.5/550 header on the strong rule, 40px rows of 14.5/22 tabular cells, 28px cell inset, a sticky first column on the page, a focusable scroller with its outline 4px out", c.problems.length === 0, c.text());
    });

    // 7. The reply footer, the branch picker and the model label.
    await part("footer", async () => {
      await quiet(tab);
      const count = await tab.locator('[data-message-role="assistant"]').count();
      await tab.evaluate(replyParts, 0);
      const r = async (name) => read(probe(tab, name));
      const older = await r("regenerate");
      const foot = await r("foot");
      const button = await r("foot-button");
      const last = await r("last-block");
      const label = await r("label");
      const branchCount = await r("branch-count");
      const reply = await r("reply");
      const c = checker()
        .ok("an older reply has no Regenerate in the DOM", Boolean(older))
        .len("older reply's actions at rest", older?.opacity ?? 1, P.footOlder.opacity, 0.01)
        .len("footer height", foot.height, P.footLast.height)
        .len("footer under the last block", foot.top - last.bottom, P.footLast.margin[0])
        .len("footer hang", foot.left - reply.left, P.footLast.margin[3])
        .len("footer button", button.width, P.footButton.width)
        .len("footer button height", button.height, P.footButton.height)
        .len("footer button radius", button.radii[0], P.footButton.radius)
        .len("branch count size", branchCount.fontSize, P.branchCount.fontSize)
        .color("branch count ink", branchCount.color, P.branchCount.color)
        .ok(`branch count is not tabular (${branchCount.numeric})`, /tabular-nums/.test(branchCount.numeric))
        .len("branch count width", branchCount.width, P.branchCount.minWidth, 2)
        .ok("the branch picker is not on the footer's line", Math.abs((await r("branch")).top + (await r("branch")).height / 2 - (foot.top + foot.height / 2)) <= 1);
      c.ok("the reply label is in Commit Mono", label && !label.mono).len("reply label size", label?.fontSize ?? 0, P.modelAtRest.fontSize).color("reply label ink", label?.color ?? null, P.modelAtRest.color).len("reply label at rest", label?.opacity ?? 1, P.modelAtRest.opacity, 0.01);
      // The fade is on the box between the button and the reply that waits at no strength.
      const fader = await probe(tab, "regenerate").evaluate((el) => {
        for (let node = el; node && !node.matches('[data-message-role="assistant"]'); node = node.parentElement) {
          if (Number(getComputedStyle(node).opacity) < 1) {
            node.setAttribute("data-design-fader", "");
            return true;
          }
        }
        return false;
      });
      const fade = fader ? await read(tab.locator("[data-design-fader]")) : null;
      c.transition("footer fade out", fade?.transitions?.opacity ?? fade?.transitions?.all ?? null, P.footOlder.transitions.opacity);
      await tab.evaluate(() => document.querySelectorAll("[data-design-fader]").forEach((el) => el.removeAttribute("data-design-fader")));
      await probe(tab, "reply").hover();
      await settle(tab);
      const hovered = await r("regenerate");
      const labelHovered = await r("label");
      c.len("older reply's actions on hover", hovered.opacity, P.footOnHover.opacity, 0.01).len("reply label on hover", labelHovered?.opacity ?? 0, P.modelOnHover.opacity, 0.01);
      await quiet(tab);
      // The last finished reply keeps its actions.
      await tab.evaluate(replyParts, count - 1);
      const lastRegenerate = await read(probe(tab, "regenerate"));
      c.len("last reply's actions at rest", lastRegenerate?.opacity ?? 0, P.footLast.opacity, 0.01);
      step("footer: 28px under 16px of air with a 6px hang, 28px buttons, the branch count in 12.5 ink-2, the model label in 12.5 ink-3 shown on hover, an older reply's actions waiting at 0", c.problems.length === 0, c.text());
    });

    // 8. The activity line.
    await part("activity line", async () => {
      await quiet(tab);
      const line = tab.getByRole("button", { name: /^Thought/ }).first();
      await line.scrollIntoViewIfNeeded();
      await quiet(tab);
      const box = await read(line);
      const icon = await read(line.locator("svg").first());
      const caret = await read(line.locator("svg").last());
      const c = checker()
        .len("line height", box.height, P.actLine.height)
        .len("line size", box.fontSize, P.actLine.fontSize)
        .len("line line height", box.lineHeight, P.actLine.lineHeight)
        .color("line ink", box.color, P.actLine.color)
        .lens("line border", box.borders, [0, 0, 0, 0])
        .color("line fill", box.background, [0, 0, 0, 0])
        .len("line icon", icon.width, P.actIcon.width)
        .len("caret", caret.width, P.actCaret.width)
        .transition("line settle", box.transitions.color, P.actLine.transitions.color)
        .transition("caret turn", caret.transitions.rotate ?? caret.transitions.transform ?? caret.transitions.translate, P.actCaret.transitions.rotate);
      const next = await line.evaluate((el) => {
        let reasoning = el;
        while (reasoning.parentElement && !reasoning.parentElement.matches('[data-message-role="assistant"]')) reasoning = reasoning.parentElement;
        const text = reasoning.nextElementSibling;
        return text ? text.getBoundingClientRect().top - el.getBoundingClientRect().bottom : null;
      });
      c.len("line to the reply text", next ?? 0, P.activity.margin[2]);
      // The body opens by its grid rows: a transition, or a keyframe animation on them (which Radix waits for on close).
      const opening = line.evaluate((el) => new Promise((resolve) => {
        const seen = [];
        const look = () => {
          const body = el.nextElementSibling;
          for (const animation of body?.getAnimations() ?? []) {
            const frames = animation.effect.getKeyframes();
            const rows = animation.transitionProperty === "grid-template-rows" || frames.some((frame) => "gridTemplateRows" in frame);
            if (rows) seen.push({ duration: animation.effect.getComputedTiming().duration, easing: animation.transitionProperty ? animation.effect.getTiming().easing : getComputedStyle(body).animationTimingFunction });
          }
          if (seen.length || performance.now() - started > 1500) resolve(seen[0] ?? null);
          else requestAnimationFrame(look);
        };
        const started = performance.now();
        requestAnimationFrame(look);
      }));
      await line.click();
      const opened = await opening;
      const body = line.locator("xpath=following-sibling::*[1]");
      await body.waitFor();
      await settle(tab);
      c.transition("body opens", opened ? { duration: opened.duration, easing: parseEasing(opened.easing) } : null, P.actBody.transitions["grid-template-rows"]);
      const inner = await read(body.locator(".reply-prose, .font-reply").first());
      c.len("reasoning size", inner?.fontSize ?? 0, P.actReason.fontSize).len("reasoning line height", inner?.lineHeight ?? 0, P.actReason.lineHeight).color("reasoning ink", inner?.color ?? null, P.actReason.color);
      const ruleBox = await body.evaluate((el) => {
        for (const node of [el, ...el.querySelectorAll("*")]) {
          const style = getComputedStyle(node);
          if (parseFloat(style.borderLeftWidth) > 0 || /inset/.test(style.boxShadow)) return { padding: parseFloat(style.paddingLeft), border: parseFloat(style.borderLeftWidth), color: style.borderLeftWidth !== "0px" ? style.borderLeftColor : style.boxShadow };
        }
        return null;
      });
      c.ok("the open body has no rule at its left", Boolean(ruleBox)).len("reasoning inset", ruleBox?.padding ?? 0, P.actContent.padding[3]);
      await line.click();
      step("activity line: one 28px line of 14/22 ink-3 with a 14px icon and a turning caret, no box, 16px above the reply, the body sliding open on grid rows", c.problems.length === 0, c.text());
    });

    // 9. What the old look left: mono labels and the mark in messages.
    await part("leftovers", async () => {
      const found = await tab.evaluate(() => ({
        marks: document.querySelectorAll('[data-message-id] svg[viewBox="0 0 24 24"], [data-message-role] svg[viewBox="0 0 24 24"]').length,
        mono: [...document.querySelectorAll("[data-reply-label], [data-branch-picker], [data-branch-picker] *")].filter((el) => /Commit Mono/.test(getComputedStyle(el).fontFamily)).length,
        rise: document.querySelectorAll("[data-message-id].animate-rise, [data-message-role].animate-rise").length,
      }));
      step("leftovers: no OrbitMark, no animate-rise and no mono label in a message", found.marks === 0 && found.mono === 0 && found.rise === 0, JSON.stringify(found));
    });

    // 10. A new prompt lands with the pop curve, and nothing else in the thread animates in.
    await part("landing", async () => {
      const lander = await open();
      await goto(lander, chatPath);
      await lander.evaluate(() => {
        window.__landings = [];
        new MutationObserver(() => {
          for (const animation of document.getAnimations()) {
            const target = animation.effect?.target;
            if (!target?.closest?.("[data-message-id], [data-message-role]") || window.__landings.some((seen) => seen.animation === animation)) continue;
            const [from] = animation.effect.getKeyframes();
            window.__landings.push({ animation, name: animation.animationName ?? animation.transitionProperty, user: Boolean(target.closest("[data-turn-id]")), duration: animation.effect.getComputedTiming().duration, easing: animation.animationName ? getComputedStyle(target).animationTimingFunction : animation.effect.getTiming().easing, opacity: from?.opacity, transform: from?.transform, origin: getComputedStyle(target).transformOrigin, size: [target.offsetWidth, target.offsetHeight] });
          }
        }).observe(document.body, { subtree: true, childList: true, attributes: true });
      });
      await send(lander, "[qa:plain] landing");
      const landings = await lander.evaluate(() => window.__landings.filter((record) => record.name !== "opacity" || record.user).map(({ animation: _animation, ...rest }) => rest));
      const user = landings.filter((record) => record.user && record.name && !["opacity", "color", "background-color"].includes(record.name));
      const c = checker().equal("landing animations on the new prompt", user.length, 1);
      const land = user[0];
      if (land) {
        c.equal("landing name", land.name, "message-land").ms("landing duration", land.duration, P.landing.duration);
        c.ok(`landing curve ${land.easing}, prototype --ease-pop`, sameEasing(parseEasing(land.easing), P.landing.easing));
        // A length in rem reads as px at the 16px root the prototype is read at.
        const inPx = (text) => String(text).replace(/(-?[\d.]+)rem/g, (_, value) => `${Number(value) * 16}px`);
        c.equal("landing from opacity", Number(land.opacity), P.landing.fromOpacity).equal("landing from", inPx(land.transform), P.landing.fromTransform);
        const [x, y] = land.origin.split(" ").map(parseFloat);
        c.ok(`landing origin ${land.origin} is not the bottom right`, Math.abs(x - land.size[0]) <= 1 && Math.abs(y - land.size[1]) <= 1);
      }
      const reply = landings.filter((record) => !record.user && ["rise", "rise-fade", "enter"].includes(record.name));
      c.equal("animations that bring the reply in", reply.length, 0);
      await lander.close();
      step("landing: a new prompt lands once on message-land over 220ms on --ease-pop from 0.96 and 8px lower at its bottom right; the reply does not rise", c.problems.length === 0, c.text());
    });

    // 11. While a reply thinks: one loop, the sweep on the label.
    await part("thinking", async () => {
      const thinker = await open();
      const other = await newChat();
      await thinker.goto(`${origin}/c/${other}`);
      const composer = thinker.getByPlaceholder("Ask anything");
      await eventually(() => composer.isEnabled(), Boolean, { timeoutMs: 15_000, what: "the composer to accept input" });
      await composer.fill("[qa:think-slow] thinking look");
      await composer.press("Enter");
      const line = thinker.getByRole("button", { name: /^Thinking/ });
      await line.waitFor({ timeout: 15_000 });
      const live = await line.evaluate((el) => ({
        loops: document.getAnimations().filter((a) => a.playState === "running" && a.effect.getComputedTiming().activeDuration === Infinity).map((a) => ({ name: a.animationName, duration: a.effect.getComputedTiming().duration, inLine: el.contains(a.effect.target), easing: getComputedStyle(a.effect.target).animationTimingFunction })),
        color: getComputedStyle(el).color,
        height: el.getBoundingClientRect().height,
      }));
      await shot("thinking-1440-dark", thinker, { clip: await line.evaluate((el) => { const box = el.closest('[data-message-role="assistant"]').getBoundingClientRect(); return { x: Math.max(0, box.left - 40), y: Math.max(0, box.top - 140), width: Math.min(900, box.width + 80), height: 240 }; }) });
      const c = checker().equal("loops while a reply thinks", live.loops.length, 1);
      const sweep = live.loops[0];
      if (sweep) {
        c.equal("the loop", sweep.name, "shimmer-text").ok("the loop is not on the Thinking label", sweep.inLine).ms("sweep", sweep.duration, P.shimmer.duration);
        c.ok(`sweep curve ${sweep.easing} is not linear`, sameEasing(parseEasing(sweep.easing), P.shimmer.easing));
      }
      c.color("running line ink", parseColor(live.color), P.actRunning.color).len("running line height", live.height, P.actLine.height);
      await thinker.getByRole("button", { name: "Stop", exact: true }).click();
      await thinker.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 10_000 });
      await thinker.close();
      step("thinking: exactly one looping animation while a reply thinks, the 1.6s linear sweep on the Thinking label in ink-2", c.problems.length === 0, c.text());
    });

    // 12. The empty chat.
    await part("empty chat", async () => {
      const blank = await open();
      const empty = await newChat();
      await blank.goto(`${origin}/c/${empty}`);
      await blank.getByPlaceholder("Ask anything").waitFor();
      await blank.evaluate(() => document.fonts.ready);
      await quiet(blank);
      const found = await blank.evaluate(() => {
        const main = document.querySelector("#content");
        const form = document.querySelector('textarea[placeholder="Ask anything"]')?.closest("form");
        const rows = [...main.querySelectorAll('a[href^="/c/"]')];
        return {
          composer: Boolean(form),
          figures: main.querySelectorAll("[data-figure], .hairline, figure").length + [...main.querySelectorAll("svg")].filter((svg) => svg.getBoundingClientRect().width > 100).length,
          chips: [...main.querySelectorAll("button")].filter((button) => ["Make a table", "Explain code", "Summarize", "Brainstorm"].includes(button.textContent.trim())).length,
          rows: rows.length,
          composerBottom: form?.getBoundingClientRect().bottom ?? 0,
          firstTop: rows[0]?.getBoundingClientRect().top ?? 0,
          self: rows.some((row) => row.getAttribute("href") === location.pathname),
        };
      });
      // Three rows when the account has three other chats, fewer when it has fewer.
      const others = (await (await page.request.get(`${origin}/api/chats`)).json()).chats.filter((chat) => chat.id !== empty).length;
      const c = checker().ok("no composer", found.composer).equal("figures on the empty chat", found.figures, 0).equal("starter chips", found.chips, 0).equal("recent chats", found.rows, Math.min(P.empty.rows, others)).ok("the draft lists itself", !found.self);
      if (found.rows > 0) {
        const row = await read(blank.locator('#content a[href^="/c/"]').first());
        const time = await read(blank.locator('#content a[href^="/c/"]').first().locator("> *").last());
        c.len("recent row height", row.height, P.empty.row.height).lens("recent row padding", row.padding, P.empty.row.padding).color("recent row ink", row.color, P.empty.row.color).color("recent time ink", time.color, P.empty.rowTime.color).ok(`recent time is not tabular (${time.numeric})`, /tabular-nums/.test(time.numeric)).len("rows under the composer", found.firstTop - found.composerBottom, P.empty.gap);
      }
      await shot("empty-1440-dark", blank);
      await blank.close();
      step("empty chat: the composer and three recent chats in the sidebar's row look, no figure, no chips", c.problems.length === 0, c.text());
    });

    // 13. The serif reply face runs 1px larger; headings, code and tables stay in the sans (reply.css 223-225).
    await part("serif", async () => {
      await prefs({ ...BASE, replyFont: "serif" });
      const serif = await open();
      await goto(serif, chatPath);
      await serif.evaluate(replyParts, 0);
      const p = await read(probe(serif, "p"));
      const sans = async (name) => (await read(probe(serif, name)))?.fontFamily ?? "";
      const c = checker()
        .ok(`the reply is in ${p.fontFamily}, not Newsreader`, /Newsreader/.test(p.fontFamily))
        .len("serif reply size", p.fontSize, P.reply.fontSize + 1)
        .len("serif reply line height", p.lineHeight, P.reply.lineHeight);
      for (const name of ["h2", "code-head", "th", "td", "label"]) {
        const family = await sans(name);
        c.ok(`${name} is in ${family}, not the sans`, /Schibsted/.test(family));
      }
      await shot("serif-1440-dark", serif);
      await serif.close();
      step("serif: the reply in Newsreader 1px larger on the same line height, headings, code, tables and the model label in the sans", c.problems.length === 0, c.text());
    });

    // 14. A phone: the touch sizes.
    await part("phone", async () => {
      const phone = await open({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
      await goto(phone, chatPath);
      await phone.evaluate(replyParts, 0);
      const head = await read(probe(phone, "code-head"));
      const button = await read(probe(phone, "foot-button"));
      const foot = await read(probe(phone, "foot"));
      const line = await read(phone.getByRole("button", { name: /^Thought/ }).first());
      // Cells keep one line on a phone, so a wide table scrolls instead of growing tall rows.
      const rows = await phone.locator('[data-message-role="assistant"]').first().locator("tbody tr").evaluateAll((list) => list.map((row) => Math.round(row.getBoundingClientRect().height)));
      await phone.evaluate(scrollerOf);
      await phone.locator("[data-design-scroller]").evaluate((el) => { el.scrollTop = 0; });
      await phone.evaluate(bubbleOf, 0);
      const top = await phone.evaluate(() => document.querySelector('[data-design-bubble="0"]').getBoundingClientRect().top - document.querySelector("[data-design-scroller]").getBoundingClientRect().top);
      const c = checker()
        .len("phone code head", head.height, P.phone.codeHead.height)
        .len("phone footer", foot.height, P.phone.footLast.height)
        .len("phone footer button", button.width, P.phone.footButton.width)
        .len("phone activity line", line.height, P.phone.actLine.height)
        .len("phone thread top", top, P.phone.thread.padding[0])
        .ok(`phone table rows are ${rows.join(", ")}px, not ${P.td.height}`, rows.length > 0 && rows.every((height) => Math.abs(height - P.td.height) <= 0.5));
      step("phone: a 48px code head, a 40px footer with 40px buttons, a 40px activity line, 40px table rows, 20px above the first message", c.problems.length === 0, c.text());
    });

    // 15. Every size, at Medium and the largest text.
    await part("sizes", async () => {
      const sizes = [...WIDTHS.flatMap((width) => HEIGHTS.map((height) => ({ width, height, textSize: "md" }))), ...WIDTHS.map((width) => ({ width, height: 812, textSize: "xl" }))];
      const failures = [];
      for (const size of sizes) {
        await prefs({ ...BASE, textSize: size.textSize });
        const touch = size.width <= 480;
        const sizer = await open({ viewport: { width: size.width, height: size.height }, hasTouch: touch, isMobile: touch });
        await goto(sizer, chatPath);
        const problems = [];
        for (const at of ["top", "middle", "bottom"]) {
          await sizer.evaluate((where) => {
            const message = document.querySelector("[data-message-id]");
            let node = message?.parentElement;
            while (node && !/(auto|scroll)/.test(getComputedStyle(node).overflowY)) node = node.parentElement;
            if (node) node.scrollTop = where === "top" ? 0 : where === "middle" ? node.scrollHeight / 2 : node.scrollHeight;
          }, at);
          await settle(sizer);
          problems.push(...(await sizer.evaluate(auditThread, { touch })).map((problem) => `${at}: ${problem}`));
        }
        await sizer.context().close();
        const label = `${size.width}x${size.height} ${size.textSize}`;
        const unique = [...new Set(problems)];
        if (unique.length) failures.push(`${label}: ${unique.slice(0, 3).join("; ")}`);
        console.log(`sizes ${label}: ${unique.length ? unique.slice(0, 6).join("; ") : "ok"}`);
      }
      step(`sizes: nothing clips, overlaps or scrolls sideways, tables scroll in their own box, 40px targets on touch and four lines above the composer at ${sizes.length} sizes from 320 to 2560 wide, 375 and 812 tall, Medium and XL`, failures.length === 0, failures.slice(0, 6).join(" | "));
    });

    // 16. Screenshots for the side-by-side with the prototype's shots.
    await part("screenshots", async () => {
      for (const theme of ["dark", "light"]) {
        await prefs({ ...BASE, theme });
        for (const view of [{ width: 1440, height: 900, touch: false }, { width: 375, height: 812, touch: true }]) {
          const sharp = await open({ viewport: { width: view.width, height: view.height }, deviceScaleFactor: 2, hasTouch: view.touch, isMobile: view.touch });
          await goto(sharp, chatPath);
          const tag = `${view.width}-${theme}`;
          await sharp.evaluate(scrollerOf);
          await sharp.locator("[data-design-scroller]").evaluate((el) => { el.scrollTop = 0; });
          await quiet(sharp);
          await shot(`resting-top-${tag}`, sharp);
          await sharp.locator("[data-design-scroller]").evaluate((el) => { el.scrollTop = el.scrollHeight; });
          await quiet(sharp);
          await shot(`resting-bottom-${tag}`, sharp);
          await sharp.evaluate(replyParts, 0);
          await probe(sharp, "code-head").scrollIntoViewIfNeeded();
          await probe(sharp, "code-copy").click();
          await settle(sharp);
          await shot(`code-copied-${tag}`, sharp);
          // The block alone, like the prototype's crop: the head, the code and 24px around them.
          const around = async (first, last) => {
            const a = await probe(sharp, first).boundingBox();
            const b = await probe(sharp, last).boundingBox();
            const pad = 24;
            const x = Math.max(0, a.x - pad);
            const y = Math.max(0, a.y - pad);
            return { x, y, width: Math.min(view.width - x, Math.max(a.x + a.width, b.x + b.width) + pad - x), height: Math.min(view.height - y, b.y + b.height + pad - y) };
          };
          await shot(`code-copied-crop-${tag}`, sharp, { clip: await around("code-head", "code-body") });
          await sharp.evaluate(replyParts, 0);
          await probe(sharp, "table-scroll").scrollIntoViewIfNeeded();
          await probe(sharp, "table-scroll").evaluate((el) => { el.scrollLeft = 120; });
          await settle(sharp);
          await shot(`table-scrolled-${tag}`, sharp);
          await shot(`table-scrolled-crop-${tag}`, sharp, { clip: await around("table-block", "table-block") });
          if (!view.touch) {
            await probe(sharp, "reply").hover({ position: { x: 40, y: 40 } });
            await probe(sharp, "foot").scrollIntoViewIfNeeded();
            await probe(sharp, "foot").hover();
            await settle(sharp);
            await shot(`reply-hover-${tag}`, sharp);
          }
          const blank = await newChat();
          await sharp.goto(`${origin}/c/${blank}`);
          await sharp.getByPlaceholder("Ask anything").waitFor();
          await quiet(sharp);
          await shot(`empty-resting-${tag}`, sharp);
          if (!view.touch) {
            // A prompt with a file: the chip above the bubble.
            const composer = sharp.getByPlaceholder("Ask anything");
            await eventually(() => composer.isEnabled(), Boolean, { timeoutMs: 15_000, what: "the composer to accept input" });
            const choosing = sharp.waitForEvent("filechooser");
            await sharp.getByRole("button", { name: "Attach files", exact: true }).click();
            await (await choosing).setFiles({ name: "budget-2026.csv", mimeType: "text/csv", buffer: Buffer.from("month,amount\nJan,200\nFeb,200\n") });
            await composer.fill("[qa:plain] Use my budget to pick a monthly deposit I can keep up.");
            await eventually(() => sharp.getByRole("button", { name: "Send", exact: true }).isEnabled(), Boolean, { timeoutMs: 15_000, what: "the upload to be ready" });
            await send(sharp, "[qa:plain] Use my budget to pick a monthly deposit I can keep up.");
            await quiet(sharp);
            const prompt = await sharp.locator("[data-turn-id]").first().boundingBox();
            await shot(`bubble-file-${tag}`, sharp, { clip: { x: Math.max(0, prompt.x - 40), y: Math.max(0, prompt.y - 40), width: Math.min(view.width - Math.max(0, prompt.x - 40), prompt.width + 80), height: prompt.height + 80 } });
          }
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
    for (const chat of chats) await attempt("delete a chat", () => page.request.delete(`${origin}/api/chats/${chat}`));
    if (outcome.length > 0) step("cleanup: every change the run made is undone", false, outcome.join("; "));
  }
}
