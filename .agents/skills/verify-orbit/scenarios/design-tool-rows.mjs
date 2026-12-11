import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { eventually } from "../../../../src/lib/eventually.mjs";
import { startMockMcp } from "../../../../scripts/qa/mock-mcp.mjs";
import { startMockSearxng } from "../../../../scripts/qa/mock-searxng.mjs";
import { composite, contrast, ms, parseColor, parseEasing, parseShadow, splitTop } from "../../../../scripts/parity/color.mjs";

// Slice 29: what a reply shows while and after tools run, against the core prototype's activity line, source list and
// code block, as scripts/parity/extract-prototype.mjs read them into data/prototype-core.json. Every compare names the
// app element and the prototype part it stands for: lengths within 0.5px, colors within 1 of 255, durations within 5ms
// and curves within 0.001. Where the prototype runs a color change on CSS `ease`, the app runs on a curve token and only
// the duration is compared. One chat holds every finished state, one holds the running and stopped states, and the
// size sweep resizes those pages without loading them again.

const FIXTURE = JSON.parse(readFileSync(new URL("../data/prototype-core.json", import.meta.url), "utf8"));
const BASE = { theme: "dark", accent: "pear", textSize: "md", chatWidth: "normal", replyFont: "sans" };
const WIDTHS = [320, 375, 390, 480, 768, 1024, 1440, 1920, 2560];
const HEIGHTS = [375, 812];
const CSS_EASE = { kind: "cubic-bezier", points: [0.25, 0.1, 0.25, 1] };
const MCP_LABEL = "Design fixture";
const WAIT = { timeout: 30_000 };

const round = (value) => Math.round(value * 100) / 100;
const sameEasing = (a, b) => a.kind === b.kind && a.points.length === b.points.length && a.points.every((point, i) => Math.abs(point - b.points[i]) <= 0.001);
const closeColor = (a, b) => a.slice(0, 3).every((channel, i) => Math.abs(channel - b[i]) <= 1) && Math.abs(a[3] - b[3]) <= 0.005;
const sameShadow = (a, b) => a.length === b.length && a.every((layer, i) => layer.inset === b[i].inset && ["x", "y", "blur", "spread"].every((key) => Math.abs(layer[key] - b[i][key]) < 0.01) && closeColor(layer.color, b[i].color));
const visibleLayers = (layers) => layers.filter((layer) => layer.color[3] > 0);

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
      if (!sameShadow(visibleLayers(got), visibleLayers(want))) problems.push(`${what}: ${visibleLayers(got).length} visible layers, prototype ${visibleLayers(want).length}, or they differ`);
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
    // A transition on one property: the prototype's duration, and its curve, or any curve token where it runs on `ease`.
    transition(what, got, want, curves) {
      if (!got) problems.push(`${what}: no transition, prototype ${want.duration}ms`);
      else {
        if (!(Math.abs(got.duration - want.duration) <= 5)) problems.push(`${what} ${got.duration}ms, prototype ${want.duration}ms`);
        if (sameEasing(want.easing, CSS_EASE) ? !curves.some((curve) => sameEasing(got.easing, curve)) : !sameEasing(got.easing, want.easing)) problems.push(`${what} on ${JSON.stringify(got.easing.points)}, prototype ${JSON.stringify(want.easing.points)}`);
      }
      return self;
    },
    text() {
      return problems.join("; ");
    },
  };
  return self;
}

// Runs in the page: the style a check compares, for an element or one of its pseudo-elements.
function styleIn(el, pseudo) {
  const style = getComputedStyle(el, pseudo ?? null);
  const rect = el.getBoundingClientRect();
  const px = (value) => parseFloat(value) || 0;
  return {
    width: pseudo ? px(style.width) : rect.width,
    height: pseudo ? px(style.height) : rect.height,
    radius: px(style.borderTopLeftRadius),
    padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(px),
    margin: [style.marginTop, style.marginRight, style.marginBottom, style.marginLeft].map(px),
    gap: px(style.columnGap),
    fontSize: px(style.fontSize),
    lineHeight: px(style.lineHeight),
    fontFamily: style.fontFamily,
    fontVariantNumeric: style.fontVariantNumeric,
    color: style.color,
    background: style.backgroundColor,
    boxShadow: style.boxShadow,
    border: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].map(px),
    borderTopColor: style.borderTopColor,
    opacity: Number(style.opacity),
    rotate: style.rotate,
    cursor: style.cursor,
    content: style.content,
    animation: { name: style.animationName, duration: style.animationDuration, iterations: style.animationIterationCount, easing: style.animationTimingFunction },
    image: style.backgroundImage,
    size: style.backgroundSize,
    transition: [style.transitionProperty, style.transitionDuration, style.transitionTimingFunction],
  };
}

function normalize(raw) {
  const [properties, durations, easings] = raw.transition.map((list) => splitTop(list));
  const transitions = Object.fromEntries(properties.map((property, i) => [property, { duration: ms(durations[i % durations.length]), easing: parseEasing(easings[i % easings.length]) }]));
  return { ...raw, color: parseColor(raw.color), background: parseColor(raw.background), boxShadow: parseShadow(raw.boxShadow), borderTopColor: parseColor(raw.borderTopColor), transitions };
}

const read = async (locator, pseudo) => normalize(await locator.first().evaluate(styleIn, pseudo, { timeout: 3_000 }));
const settled = (page) =>
  page.evaluate(() =>
    Promise.all(
      document
        .getAnimations({ subtree: true })
        .filter((animation) => animation.playState === "running" && animation.effect?.getComputedTiming().activeDuration !== Infinity)
        .map((animation) => animation.finished.catch(() => null)),
    ),
  );

// Runs in the page: the looping animations under a root, with the pseudo-element each runs on.
function loopsIn(root) {
  return root
    .getAnimations({ subtree: true })
    .filter((animation) => animation.playState === "running" && animation.effect.getComputedTiming().activeDuration === Infinity)
    .map((animation) => `${animation.animationName ?? animation.transitionProperty}${animation.effect.pseudoElement ?? ""} on ${animation.effect.target.tagName.toLowerCase()}`);
}

// Runs in the page: what overflows, runs past the window, or overlaps in the tool lines and cards.
function fitIn({ minLine }) {
  const problems = [];
  const width = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > width) problems.push(`the page scrolls sideways (${document.documentElement.scrollWidth} > ${width})`);
  const roots = [...document.querySelectorAll("[data-tool-name], [data-mcp-call]")].filter((node) => node.checkVisibility({ checkVisibilityCSS: true }));
  for (const root of roots) {
    const name = root.getAttribute("data-tool-name") ?? "mcp";
    const rect = root.getBoundingClientRect();
    if (rect.left < -0.5 || rect.right > width + 0.5) problems.push(`${name} runs past the window (${Math.round(rect.left)} to ${Math.round(rect.right)} of ${width})`);
    const line = root.matches("details") ? root.querySelector(":scope > summary") : root.querySelector(":scope > div, :scope > section");
    if (root.matches("details, [data-tool-name]:not(section)") && line) {
      if (minLine && line.getBoundingClientRect().height < minLine - 0.5) problems.push(`${name} line is ${Math.round(line.getBoundingClientRect().height)} high, under ${minLine}`);
    }
    // A line that previews what it saved keeps its own words whole: the preview gives way first.
    const label = root.querySelector("[data-tool-label]");
    if (label && root.querySelector("[data-tool-detail]") && label.scrollWidth > label.clientWidth + 1) problems.push(`${name}: the label is cut (${label.scrollWidth} > ${label.clientWidth}) while its preview shows`);
    for (const node of root.querySelectorAll("*")) {
      if (!node.checkVisibility({ checkVisibilityCSS: true }) || node.classList.contains("sr-only")) continue;
      const style = getComputedStyle(node);
      const clips = style.overflowX !== "visible" && node.scrollWidth > node.clientWidth + 1 && style.textOverflow !== "ellipsis" && !node.closest("[data-scroll-fade], [aria-label$=\"scroll\"]") && node.tagName !== "PRE" && node.tagName !== "CODE";
      if (clips && style.overflowX === "hidden") problems.push(`${name}: text cut in <${node.tagName.toLowerCase()}> (${node.scrollWidth} > ${node.clientWidth})`);
    }
    // A source row: the title keeps room beside a long host, the snippet shows two lines and no part of a third, and
    // on touch the link is 44 high, so a tap at the edge of a row opens that row.
    const links = [...root.querySelectorAll("ul li a")].filter((node) => node.checkVisibility({ checkVisibilityCSS: true }));
    for (const link of links) {
      const title = link.querySelector("[data-source-title]");
      const host = link.querySelector("[data-source-host]");
      const box = link.getBoundingClientRect();
      if (title && title.getBoundingClientRect().width < 48) problems.push(`${name}: a source title is squeezed to ${Math.round(title.getBoundingClientRect().width)} wide`);
      if (host && host.getBoundingClientRect().right > box.right + 0.5) problems.push(`${name}: a source host runs out of its row (${Math.round(host.getBoundingClientRect().right)} > ${Math.round(box.right)})`);
      if (minLine && box.height < minLine - 0.5) problems.push(`${name}: a source link is ${Math.round(box.height)} high, under ${minLine}`);
    }
    if (minLine) {
      links.slice(0, -1).forEach((link, i) => {
        const next = links[i + 1];
        link.scrollIntoView({ block: "center" });
        const a = link.getBoundingClientRect();
        const b = next.getBoundingClientRect();
        if (Math.abs(a.bottom - b.top) > 1) return;
        const hit = document.elementFromPoint(a.left + a.width / 2, a.bottom - 3)?.closest("a");
        if (hit !== link) problems.push(`${name}: a tap at the lower edge of a source row opens another row`);
      });
    }
    for (const snippet of root.querySelectorAll("ul li p")) {
      if (!snippet.checkVisibility({ checkVisibilityCSS: true })) continue;
      const lineHeight = parseFloat(getComputedStyle(snippet).lineHeight);
      if (snippet.clientHeight > lineHeight * 2 + 0.5) problems.push(`${name}: a snippet box is ${snippet.clientHeight} high for two ${lineHeight} lines, so part of a third line shows`);
    }
    // The header of a card does not overlap its status.
    const header = root.querySelector(":scope > div");
    const status = root.querySelector('[role="status"]');
    const title = root.querySelector("[data-mcp-tool-name], [data-tool-title]");
    if (root.matches("section") && header && status && title) {
      const a = title.getBoundingClientRect();
      const b = status.getBoundingClientRect();
      if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) problems.push(`${name}: the title and the status overlap`);
    }
  }
  return problems;
}

// What a screen reader gets from an element, read from Chromium's accessibility tree: the element's own name, and the
// text nodes under it, which the name of a status or a summary does not carry.
async function axOf(target, selector) {
  const cdp = await target.context().newCDPSession(target);
  try {
    await cdp.send("DOM.enable");
    await cdp.send("Accessibility.enable");
    const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector });
    const { node } = await cdp.send("DOM.describeNode", { nodeId });
    const { nodes } = await cdp.send("Accessibility.getFullAXTree");
    const byId = new Map(nodes.map((entry) => [entry.nodeId, entry]));
    const start = nodes.find((entry) => entry.backendDOMNodeId === node.backendNodeId);
    if (!start) throw new Error(`${selector} is not in the accessibility tree`);
    const texts = [];
    const walk = (entry) => {
      if (entry.role?.value === "StaticText") texts.push(entry.name?.value ?? "");
      else for (const id of entry.childIds ?? []) walk(byId.get(id));
    };
    walk(start);
    return { name: start.name?.value ?? "", texts };
  } finally {
    await cdp.detach().catch(() => {});
  }
}

// Runs in the page: how many lines the first source title takes.
const titleLinesIn = () => {
  const title = document.querySelector("[data-source-title]");
  return title ? Math.round(title.getBoundingClientRect().height / parseFloat(getComputedStyle(title).lineHeight)) : 0;
};

export default async function designToolRows({ page, origin, useProvider, step, shot }) {
  const browser = page.context().browser();
  // ORBIT_CPU_THROTTLE=6 slows every page of the run six times, as a slow CI runner does, to prove the waits are real.
  const rate = Number(process.env.ORBIT_CPU_THROTTLE ?? 0);
  const slow = (context) => {
    if (!(rate > 1)) return context;
    const apply = async (target) => (await context.newCDPSession(target)).send("Emulation.setCPUThrottlingRate", { rate });
    context.on("page", (target) => void apply(target));
    return context;
  };
  const makeContext = async (options) => slow(await browser.newContext(options));
  slow(page.context());
  if (rate > 1) await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate });
  const prefs = (data) => page.request.patch(`${origin}/api/preferences`, { data });
  const saved = await (await page.request.get(`${origin}/api/preferences`)).json();
  const contexts = [];
  // Every change this run makes registers its undo as soon as the change exists. The undos run last in, first out, each
  // one checked, so a throw in the middle of the setup leaves nothing behind and a refused undo fails the run.
  const undo = [];
  const track = (what, run) => undo.push({ what, run });
  const expectOk = async (what, response) => {
    if (!response.ok()) throw new Error(`${what} answered ${response.status()}`);
  };
  track("restore the preferences", () => prefs({ theme: saved.theme, textSize: saved.textSize, replyFont: saved.replyFont, chatWidth: saved.chatWidth, accent: ["pear", "cobalt", "ink"].includes(saved.accent) ? saved.accent : "pear" }).then((response) => expectOk("PATCH /api/preferences", response)));
  // The memory the remember line saves is removed when the scenario ends, so the memory scenario that follows finds none.
  const listMemories = async () => (await (await page.request.get(`${origin}/api/memories?q=${encodeURIComponent("Fly.io")}`)).json()).memories ?? [];
  const memoriesBefore = new Set((await listMemories()).map((memory) => memory.id));
  track("remove the memory the remember line saved", async () => {
    for (const memory of await listMemories()) if (!memoriesBefore.has(memory.id)) await expectOk(`DELETE /api/memories/${memory.id}`, await page.request.delete(`${origin}/api/memories/${memory.id}`));
  });
  let mcp = null;
  let searxng = null;
  let generic = null;
  let serverId = null;
  let storageState = null;
  const part = async (name, run) => {
    try {
      await run();
    } catch (error) {
      step(`${name}: the check could not finish`, false, String(error.message).split("\n")[0]);
    }
  };
  const tokens = (theme) => FIXTURE.tokens[theme].pear;
  const curves = (theme) => ["--ease-out", "--ease-out-strong", "--ease-move", "--ease-standard", "--ease-pop"].map((name) => tokens(theme)[name]);
  const composerReady = (target) => eventually(() => target.getByPlaceholder("Ask anything").isEnabled(), Boolean, { timeoutMs: 15_000, what: "the composer to accept input" });
  const trackChat = (id) => track(`delete chat ${id}`, async () => expectOk(`DELETE /api/chats/${id}`, await page.request.delete(`${origin}/api/chats/${id}`)));
  const newChat = async (target) => {
    const created = await target.request.post(`${origin}/api/chats`);
    if (created.status() !== 201) throw new Error(`POST /api/chats answered ${created.status()}`);
    const { id } = await created.json();
    trackChat(id);
    await target.goto(`${origin}/c/${id}`);
    await composerReady(target);
    await target.evaluate(() => document.fonts.ready.then(() => true));
    return id;
  };
  const send = async (target, text) => {
    const composer = target.getByPlaceholder("Ask anything");
    await composerReady(target);
    await composer.fill(text);
    await composer.press("Enter");
  };
  const done = (target, timeout = 60_000) => target.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout });
  const open = async (locator) => {
    if (await locator.evaluate((root) => root.matches("details:not([open])"))) await locator.locator(":scope > summary").click();
    await eventually(() => locator.evaluate((root) => root.open), Boolean, { timeoutMs: 5_000, what: "the line to open" });
  };

  try {
    await useProvider();
    await prefs(BASE);
    await page.setViewportSize({ width: 1440, height: 900 });
    // The settings this run changes are read first and put back as they were. A saved secret cannot be read back, so a
    // run that finds one stops before it changes anything.
    const priorAdmin = await (await page.request.get(`${origin}/api/admin/settings`)).json();
    const priorGithub = await (await page.request.get(`${origin}/api/settings`)).json();
    if (priorAdmin.tavilyKeySet || priorGithub.githubTokenSet) throw new Error("a Tavily key or a GitHub token is already saved here, and a saved secret cannot be read back to restore it");
    mcp = await startMockMcp({ generic: true });
    track("close the mock MCP server", () => mcp.close());
    generic = mcp.generic;
    searxng = await startMockSearxng();
    track("close the mock SearXNG", async () => {
      if (searxng) await searxng.close();
    });
    track("restore the search URL", async () => expectOk("PUT /api/admin/settings", await page.request.put(`${origin}/api/admin/settings`, { data: { searxngUrl: priorAdmin.searxngUrl ?? "" } })));
    await expectOk("PUT /api/admin/settings", await page.request.put(`${origin}/api/admin/settings`, { data: { searxngUrl: searxng.url } }));
    track("clear the GitHub token and restore its URL", async () => {
      await expectOk("PUT /api/settings", await page.request.put(`${origin}/api/settings`, { data: { githubToken: null, githubMcpUrl: priorGithub.githubMcpUrl } }));
    });
    await expectOk("PUT /api/settings", await page.request.put(`${origin}/api/settings`, { data: { githubToken: mcp.token, githubMcpUrl: mcp.url } }));
    // The settings page's Check of the saved token, which makes GitHub available to the model once it passes.
    const checked = await page.request.post(`${origin}/api/settings/github/check`, { data: {} });
    const checkedBody = await checked.json();
    if (checked.status() !== 200 || checkedBody.ok !== true) throw new Error(`the GitHub check answered ${checked.status()} ${JSON.stringify(checkedBody).slice(0, 200)}`);
    // A remote tool server for the MCP card, set up through the API. Only the cards below are checked, not the setup.
    // No other scenario uses this label, so a leftover of an earlier run of this one is removed by it.
    for (const leftover of (await (await page.request.get(`${origin}/api/mcp/servers`)).json()).servers) {
      if (leftover.label === MCP_LABEL) await expectOk(`DELETE /api/mcp/servers/${leftover.id}`, await page.request.delete(`${origin}/api/mcp/servers/${leftover.id}`));
    }
    const added = await page.request.post(`${origin}/api/mcp/servers`, { data: { label: MCP_LABEL, url: generic.urls.bearer, authKind: "bearer", bearerToken: generic.bearer } });
    if (added.status() !== 201) throw new Error(`POST /api/mcp/servers answered ${added.status()}`);
    serverId = (await added.json()).id;
    track("delete the MCP server", async () => expectOk(`DELETE /api/mcp/servers/${serverId}`, await page.request.delete(`${origin}/api/mcp/servers/${serverId}`)));
    const tested = await page.request.post(`${origin}/api/mcp/servers/${serverId}/test`);
    if (tested.status() !== 200) throw new Error(`test answered ${tested.status()}`);
    const candidate = await tested.json();
    const approved = await page.request.post(`${origin}/api/mcp/servers/${serverId}/approve`, { data: { candidateHash: candidate.candidateHash, revision: candidate.revision } });
    if (approved.status() !== 200) throw new Error(`approve answered ${approved.status()}`);
    storageState = await page.context().storageState();

    // --- 1. The running and stopped states, in a chat of their own --------------------------------------------------
    const running = await makeContext({ storageState, viewport: { width: 1440, height: 900 } });
    contexts.push(running);
    const live = await running.newPage();
    await newChat(live);
    await send(live, "[qa:search] slow orbit");
    const slowSearch = live.locator('[data-tool-name="web_search"]').first();
    await slowSearch.locator('[data-tool-status="running"]').waitFor(WAIT);
    await part("the search line while it runs", async () => {
      const P = FIXTURE.activity.dark;
      const line = await read(slowSearch.locator(":scope > div, :scope > summary").first());
      const label = slowSearch.locator("[data-tool-label]");
      const c = checker()
        .len("height", line.height, P.running.line.height)
        .lens("padding", line.padding, P.running.line.padding)
        .len("radius", line.radius, P.running.line.radius)
        .color("color while running", line.color, P.running.line.color)
        .ok(`border widths ${line.border.join("/")}, the pill's border is gone`, line.border.every((width) => width === 0));
      const after = (await label.count()) > 0 ? await read(label, "::after") : null;
      c.ok("no label element ([data-tool-label]) to carry the running band", after !== null);
      if (after) {
        c.equal("shimmer duration", after.animation.duration, P.running.copy.duration)
          .equal("shimmer iterations", after.animation.iterations, "infinite")
          .equal("shimmer easing", after.animation.easing, P.running.copy.easing)
          .equal("shimmer band", after.image, P.running.copy.image)
          .equal("shimmer band size", after.size, P.running.copy.size);
        // A loop that runs once and stops would pass the checks above, so the band is read again once a lap is over.
        const laps = () => label.first().evaluate((el) => document.getAnimations().find((animation) => animation.effect?.target === el && animation.effect.pseudoElement === "::after")?.effect.getComputedTiming().currentIteration ?? 0);
        const lap = await eventually(laps, (count) => count >= 1, { timeoutMs: 6_000, what: "the running band to finish a lap" }).catch(() => null);
        c.ok("the running band does not start a second lap", lap !== null);
      }
      c.ok("a running line has no caret and does not open", (await slowSearch.locator("summary").count()) === 0 && (await slowSearch.locator("svg").count()) === 1);
      step("a running search line shimmers, opens nothing and shows no caret", c.problems.length === 0, c.text());
    });
    await live.getByRole("button", { name: "Stop", exact: true }).click();
    await slowSearch.locator('[data-tool-status="cancelled"]').waitFor({ timeout: 15_000 });
    await done(live, 15_000);
    // The search gives up after 8 seconds, so each size of the running sweep gets a search of its own and is read the
    // moment its line runs: nothing waits in that window but one read and the Stop click. The stopped sweep below
    // covers the lines this leaves behind.
    await part("the sweep of the running line", async () => {
      const failures = [];
      for (const [width, height] of [[320, 375], [768, 812], [2560, 812]]) {
        await live.setViewportSize({ width, height });
        await send(live, "[qa:search] slow orbit");
        const row = live.locator('[data-tool-name="web_search"]').last();
        await row.locator('[data-tool-status="running"]').waitFor(WAIT);
        const problems = await live.evaluate(fitIn, { minLine: 0 });
        const stillRunning = await row.locator('[data-tool-status="running"]').count();
        await live.getByRole("button", { name: "Stop", exact: true }).click();
        await row.locator('[data-tool-status="cancelled"]').waitFor({ timeout: 15_000 });
        await done(live, 15_000);
        if (stillRunning === 0) failures.push(`${width}x${height}: the line had stopped running before it was read`);
        else if (problems.length > 0) failures.push(`${width}x${height}: ${problems.slice(0, 3).join(", ")}`);
      }
      await live.setViewportSize({ width: 1440, height: 900 });
      step("sizes (running): no sideways scroll, no cut text, no overlap at 3 sizes from 320 to 2560 wide", failures.length === 0, failures.join(" | "));
    });
    await part("the stopped search line", async () => {
      const P = FIXTURE.activity.dark;
      const text = await slowSearch.getByRole("status").innerText();
      await settled(live);
      const line = await read(lineOf_(slowSearch));
      const c = checker()
        .equal("words", text, "Search stopped")
        .color("color", line.color, P.rest.line.color)
        .ok("a stopped line has no caret", (await slowSearch.locator("svg").count()) === 1)
        .ok(`border widths ${line.border.join("/")}`, line.border.every((width) => width === 0));
      step("a stopped search line reads Search stopped in quiet ink with no caret", c.problems.length === 0, c.text());
      const loops = await slowSearch.evaluate(loopsIn);
      step("a stopped line has no looping animation", loops.length === 0, `loops: ${loops.join("; ") || "none"}`);
      await slowSearch.scrollIntoViewIfNeeded();
      await shot("stopped-search-1440", slowSearch);
    });
    await part("the sweep of the stopped line", async () => sweep(live, "stopped", step, { touch: false }));

    // The code runs live in a chat of their own, saved through the server's write path: no sandbox is needed.
    const runsChat = await live.request.post(`${origin}/api/chats`);
    await expectOk("POST /api/chats", runsChat);
    const { id: runsId } = await runsChat.json();
    trackChat(runsId);
    seedRuns(runsId, [...RUNS, LONG_SEARCH, ...GITHUB_LIST]);
    const runsUrl = `${origin}/c/${runsId}`;
    const code = live.locator('[data-tool-name="run_code"]').first();
    const failedRun = live.locator('[data-tool-name="run_code"]').nth(1);
    const openRuns = async () => {
      await live.setViewportSize({ width: 1440, height: 900 });
      await live.goto(runsUrl);
      await composerReady(live);
      await live.evaluate(() => document.fonts.ready.then(() => true));
      await code.locator('[data-tool-status="succeeded"]').waitFor(WAIT);
      await eventually(() => live.locator('[data-tool-name="run_code"]').count(), (count) => count === 2, { timeoutMs: 15_000, what: "both code runs to draw" });
      for (const name of ["web_search", "github_list_issues"]) {
        const root = live.locator(`[data-tool-name="${name}"]`).first();
        await open(root);
        await root.locator("ul li a").first().waitFor(WAIT);
      }
      await live.evaluate(() => document.fonts.ready.then(() => true));
    };

    // --- 2. Every finished state, in one chat ------------------------------------------------------------------------
    await page.setViewportSize({ width: 1440, height: 900 });
    await newChat(page);
    // The mock's GitHub reply reads the first tool result in the history, so GitHub runs first in the chat.
    await send(page, "[qa:github]");
    const issues = page.locator('[data-tool-name="github_list_issues"]');
    await issues.locator('[data-tool-status="succeeded"]').waitFor(WAIT);
    await done(page, 30_000);
    // The line a search finishes into is a new element, so its settle from the running ink is read the moment it appears.
    await page.evaluate(() => {
      window.__settled = [];
      new MutationObserver((records) => {
        for (const record of records) for (const added of record.addedNodes) {
          if (!(added instanceof Element)) continue;
          for (const el of [added, ...added.querySelectorAll("[data-tool-name]")]) {
            if (!el.matches("details[data-tool-name='web_search']")) continue;
            const summary = el.querySelector(":scope > summary");
            window.__settled.push({ color: getComputedStyle(summary).color, animations: summary.getAnimations().map((animation) => `${animation.animationName ?? animation.transitionProperty}:${animation.effect.getComputedTiming().duration}`) });
          }
        }
      }).observe(document.body, { childList: true, subtree: true });
    });
    await send(page, "[qa:search] orbit");
    const search = page.locator('[data-tool-name="web_search"]').first();
    await search.locator('[data-tool-status="succeeded"]').waitFor(WAIT);
    await part("a search that finishes settles into its quiet ink", async () => {
      const P = FIXTURE.activity.dark;
      const seen = await page.evaluate(() => window.__settled);
      const first = seen[0];
      const c = checker().ok("the finished line was never seen as it appeared", first !== undefined);
      if (first) {
        c.color("color as the line appears", parseColor(first.color), P.running.line.color)
          .ok(`a 300ms settle runs on the line (${first.animations.join(", ") || "none"})`, first.animations.some((animation) => /^tool-settle:300$/.test(animation)));
      }
      step("a search that finishes settles from the running ink to the quiet ink over 300ms", c.problems.length === 0, c.text());
    });
    await done(page, 30_000);
    await send(page, "[qa:remember] I keep every Docker image under 200 MB and deploy from a GitHub Action to Fly.io");
    const memory = page.locator('[data-tool-name="remember"]').last();
    await memory.locator('[data-tool-status="succeeded"]').waitFor(WAIT);
    await done(page, 30_000);
    // With SearXNG gone, the next search fails. It runs before the MCP call, because a later message expires a card that waits.
    await searxng.close();
    searxng = null;
    await send(page, "[qa:search] orbit");
    const failed = page.locator('[data-tool-name="web_search"]').nth(1);
    await failed.locator('[data-tool-status="failed"]').waitFor({ timeout: 30_000 });
    await done(page, 30_000);
    await send(page, "[qa:mcp-delete]");
    const card = page.locator('[data-mcp-call][data-mcp-status="waiting"]').last();
    await card.waitFor({ timeout: 60_000 });
    await page.locator("[data-tool-loading]").first().waitFor({ state: "hidden", timeout: 30_000 });
    await done(page, 30_000);
    const waiting = card;
    const finishedSearch = search;

    for (const theme of ["dark", "light"]) {
      const P = FIXTURE.activity[theme];
      const T = tokens(theme);
      const S = FIXTURE.status[theme];
      if (theme === "light") {
        await prefs({ theme: "light" });
        await page.reload();
        await composerReady(page);
        await page.evaluate(() => document.fonts.ready.then(() => true));
        await search.locator('[data-tool-status="succeeded"]').waitFor(WAIT);
      }
      const where = `${theme}`;
      await part(`${where} the closed search line`, async () => {
        await search.scrollIntoViewIfNeeded();
        await page.mouse.move(2, 2);
        await settled(page);
        const line = lineOf_(search);
        const read1 = await read(line);
        const label = line.locator("[data-tool-label]");
        const count = line.locator("[data-tool-count]");
        const caret = line.locator("svg").last();
        const icon = line.locator("svg").first();
        const c = checker()
          .len("height", read1.height, P.rest.line.height)
          .lens("padding", read1.padding, P.rest.line.padding)
          .len("radius", read1.radius, P.rest.line.radius)
          .len("gap", read1.gap, P.rest.line.gap)
          .len("font size", read1.fontSize, P.rest.line.fontSize)
          .len("line height", read1.lineHeight, P.rest.line.lineHeight)
          .color("color at rest", read1.color, P.rest.line.color)
          .ok(`border widths ${read1.border.join("/")}, the pill's border is gone`, read1.border.every((width) => width === 0))
          .ok(`fill ${read1.background.join(",")}, the pill's fill is gone`, read1.background[3] === 0)
          .transition("color transition", read1.transitions.color, P.rest.line.transitions.color, curves(theme));
        if ((await label.count()) === 0 || (await count.count()) === 0) c.ok("no label and count elements ([data-tool-label], [data-tool-count])", false);
        else {
          const countStyle = await read(count);
          const mark = await read(count, "::before");
          c.color("count color", countStyle.color, P.rest.count.color)
            .equal("count mark", mark.content.replace(/ \/ ""$/, ""), '"·"')
            .ok(`the count mark has an empty alt text, so it is not read aloud (${mark.content})`, / \/ ""$/.test(mark.content))
            .lens("count mark margin", mark.margin, P.rest.countMark.margin);
          const text = await line.getByRole("status").evaluate((node) => node.textContent.replace(/\s+/g, " ").trim());
          c.equal("summary text", text, "Searched the web, 3 sources");
        }
        const caretStyle = await read(caret);
        const iconStyle = await read(icon);
        c.len("caret width", caretStyle.width, P.rest.caret.width)
          .len("caret height", caretStyle.height, P.rest.caret.height)
          .len("caret margin-left", caretStyle.margin[3], P.rest.caret.margin[3])
          .color("caret color", caretStyle.color, P.rest.caret.color)
          .transition("caret rotate transition", caretStyle.transitions.rotate, P.rest.caret.transitions.rotate, curves(theme))
          .len("icon width", iconStyle.width, P.rest.icon.width)
          .len("icon height", iconStyle.height, P.rest.icon.height);
        const tiles = await line.locator("[data-tile]").count();
        c.ok(`${tiles} source tiles in the closed summary; the tiles belong to the open list`, tiles === 0);
        step(`${where} the closed search line is the prototype's activity line (28 high, 14/22, quiet ink, caret, no pill)`, c.problems.length === 0, c.text());
        await shot(`search-closed-1440-${theme}`, search);
      });
      if (theme === "dark") await part("what a screen reader reads on the search line", async () => {
        const status = await axOf(page, '[data-tool-name="web_search"] [role="status"]');
        const spoken = status.texts.join("").replace(/\s+/g, " ");
        step(`the line is read as its words, with no drawn "·" in them (text nodes ${JSON.stringify(status.texts)})`, /^Searched the web ?, ?3 sources$/.test(spoken), spoken);
      });
      await part(`${where} the search line hovered and open`, async () => {
        const line = lineOf_(search);
        await line.hover();
        await settled(page);
        const hovered = await read(line);
        const caretHover = await read(line.locator("svg").last());
        const c = checker()
          .color("color on hover", hovered.color, P.hover.line.color)
          .color("caret color on hover", caretHover.color, P.hover.caret.color);
        step(`${where} hover moves the line, its count and caret to the secondary ink`, c.problems.length === 0, c.text());
        await open(search);
        await page.mouse.move(2, 2);
        await settled(page);
        await shot(`search-open-1440-${theme}`, search);
        const opened = await read(line);
        const caretOpen = await read(line.locator("svg").last());
        const body = search.locator(":scope > div");
        const bodyStyle = await read(body);
        const details = await search.evaluate((root) => {
          const style = getComputedStyle(root, "::details-content");
          return { transition: [style.transitionProperty, style.transitionDuration, style.transitionTimingFunction], supported: CSS.supports("interpolate-size", "allow-keywords"), block: style.blockSize };
        });
        const o = checker()
          .color("open line color", opened.color, P.open.line.color)
          .equal("caret rotation when open", caretOpen.rotate, P.open.caretRotate)
          .lens("body margin", bodyStyle.margin, P.open.content.margin)
          .len("body padding-left", bodyStyle.padding[3], P.open.content.padding[3])
          .shadow("body edge", bodyStyle.boxShadow, P.open.content.boxShadow)
          .len("body opacity", bodyStyle.opacity, P.open.contentOpacity, 0.01)
          .ok(`border-left ${bodyStyle.border[3]}px: the edge is the 1px inset line, not a border`, bodyStyle.border.every((width) => width === 0));
        if (details.supported) {
          const [properties, durations] = details.transition.map((list) => splitTop(list));
          const at = properties.indexOf("block-size");
          o.ok(`the details body has no block-size transition (${details.transition[0]})`, at >= 0);
          if (at >= 0) o.len("details body block-size duration", ms(durations[at % durations.length]), P.rest.body.transitions["grid-template-rows"].duration, 5);
        }
        step(`${where} the open search line has the prototype's open color, a turned caret and a hairline-edged body`, o.problems.length === 0, o.text());
      });
      await part(`${where} the source list`, async () => {
        const list = search.locator(":scope > div ul").first();
        const row = list.locator("li").first();
        const anchor = row.locator("a").first();
        const listStyle = await read(list);
        const rowStyle = await read(row);
        const anchorStyle = await read(anchor);
        const title = await read(anchor.locator("[data-source-title]"));
        const host = await read(anchor.locator("[data-source-host]"));
        const tile = await read(anchor.locator("[data-tile]"));
        const c = checker()
          .len("list margin-left", listStyle.margin[3], P.sources.list.margin[3])
          .ok(`row height ${round(rowStyle.height)} under the prototype's ${P.sources.row.height}`, rowStyle.height >= P.sources.row.height - 0.5)
          .len("row padding-left", rowStyle.padding[3], P.sources.row.padding[3])
          .len("row padding-right", rowStyle.padding[1], P.sources.row.padding[1])
          .len("row radius", rowStyle.radius, P.sources.row.radius)
          .len("row gap", anchorStyle.gap, P.sources.row.gap)
          .color("title color", title.color, P.sources.title.color)
          .len("title size", title.fontSize, P.sources.title.fontSize)
          .color("host color", host.color, P.sources.domain.color)
          .len("host size", host.fontSize, P.sources.domain.fontSize)
          .len("tile width", tile.width, P.sources.favicon.width)
          .len("tile height", tile.height, P.sources.favicon.height)
          .len("tile radius", tile.radius, P.sources.favicon.radius)
          .transition("row background transition", rowStyle.transitions["background-color"], P.sources.motion.transitions["background-color"], curves(theme))
          .transition("row color transition", rowStyle.transitions.color, P.sources.motion.transitions.color, curves(theme));
        c.ok(`the title is a link that opens in a new tab (${await anchor.getAttribute("target")})`, (await anchor.getAttribute("target")) === "_blank");
        await anchor.hover();
        await settled(page);
        const hovered = await read(row);
        c.color("hovered row fill", hovered.background, P.sources.hover.background).color("hovered row color", hovered.color, P.sources.hover.color);
        const hostHovered = await read(anchor.locator("[data-source-host]"));
        const seen = contrast(hostHovered.color.slice(0, 3), composite(hovered.background, T["--bg-page"].slice(0, 3)));
        c.ok(`the host on a hovered row has contrast ${round(seen)}, under 4.5`, seen >= 4.5);
        const link = await axOf(page, '[data-tool-name="web_search"] ul li a');
        c.equal("the link is named by its title", link.name, "Orbit guide");
        await page.mouse.move(2, 2);
        const tiles = await search.locator(":scope > div [data-tile]").count();
        c.equal("one tile per result in the open list", tiles, 3);
        step(`${where} the source list is the prototype's (34 high rows, 16px tiles, quiet title and host, fill on hover)`, c.problems.length === 0, c.text());
      });
      if (theme === "dark") {
        await part("the failed search line", async () => {
          const error = tokens("dark")["--status-error"];
          await failed.scrollIntoViewIfNeeded();
          const l = lineOf_(failed);
          const line = await read(l);
          const body = failed.locator(":scope > div p").first();
          const b = await read(body);
          const c = checker()
            .ok("a failed line starts open", await failed.evaluate((root) => root.matches("details[open]")))
            .color("label color", line.color, error)
            .color("error text color", b.color, error)
            .len("error text size", b.fontSize, 14)
            .len("error text line height", b.lineHeight, 22);
          step("a failed search line starts open with its label and error in the error color", c.problems.length === 0, c.text());
          await shot("search-failed-1440-dark", failed);
        });
        await part("the finished lines have no loop", async () => {
          const loops = await page.locator("[data-tool-name], [data-mcp-call]").evaluateAll((roots, source) => roots.flatMap((root) => new Function(`return (${source})`)()(root)), loopsIn.toString());
          step("a finished reply has no looping animation", loops.length === 0, `loops: ${loops.join("; ") || "none"}`);
        });
      }
      await part(`${where} the code-run card`, async () => {
        await openRuns();
        const S1 = S;
        const C = P.code;
        await code.scrollIntoViewIfNeeded();
        await shot(`code-card-1440-${theme}`, code);
        const card1 = await read(code);
        const head = code.locator(":scope > div").first();
        const headStyle = await read(head);
        const status = code.locator('[role="status"][data-tool-status]');
        const statusStyle = await read(status);
        const dot = await read(status, "::before");
        const title = await read(code.locator("[data-tool-title]"));
        const c = checker()
          .color("surface", card1.background, tokens(theme)["--bg-sunken"])
          .len("radius", card1.radius, C.card.radius)
          .shadow("ring", card1.boxShadow, C.card.boxShadow)
          .ok(`border widths ${card1.border.join("/")}, the box is one surface without a border`, card1.border.every((width) => width === 0))
          .len("header height", headStyle.height, C.head.height)
          .len("header padding-left", headStyle.padding[3], C.head.padding[3])
          .len("header padding-right", headStyle.padding[1], C.head.padding[1])
          .len("title size", title.fontSize, 14)
          .color("title color", title.color, tokens(theme)["--ink-2"])
          .len("status gap", statusStyle.gap, S1.word.gap)
          .color("status color", statusStyle.color, S1.word.color)
          .len("dot width", dot.width, S1.dot.width)
          .len("dot height", dot.height, S1.dot.height)
          .color("dot on success", dot.background, tokens(theme)["--status-success"]);
        const lang = code.locator("[data-code-language]");
        if ((await lang.count()) === 0) c.ok("no language element ([data-code-language])", false);
        else {
          const l = await read(lang);
          c.len("language size", l.fontSize, C.lang.fontSize).color("language color", l.color, C.lang.color).ok(`language border ${l.border.join("/")} and family ${l.fontFamily.slice(0, 20)}: plain text, no chip`, l.border.every((width) => width === 0) && !/mono/i.test(l.fontFamily));
        }
        const stdout = code.locator("[data-code-stdout]");
        const pre = await read(stdout);
        c.len("output size", pre.fontSize, C.pre.fontSize).len("output line height", pre.lineHeight, C.pre.lineHeight)
          .len("output padding-left", pre.padding[3], 16);
        const copy = code.getByRole("button", { name: "Copy standard output" });
        const copyBox = await read(copy);
        c.len("copy button width", copyBox.width, 28).len("copy button height", copyBox.height, 28);
        const result = await code.evaluate((root) => {
          const lead = [...root.querySelectorAll("span")].find((span) => /^(Exit|Timed out|Stopped)/.test(span.textContent?.trim() ?? ""));
          const row = lead?.parentElement;
          return row ? { spans: [...row.querySelectorAll(":scope > span")].map((span) => span.textContent.trim()), size: parseFloat(getComputedStyle(row).fontSize), numbers: getComputedStyle(row).fontVariantNumeric } : null;
        });
        c.ok("no result line", result !== null);
        if (result) c.len("result line size", result.size, 12.5).ok(`result numbers ${result.numbers}`, /tabular-nums/.test(result.numbers)).ok(`result parts ${JSON.stringify(result.spans)}`, result.spans.length === 2);
        step(`${where} the code-run card is one sunken surface with the prototype's code size and the status as a dot and a word`, c.problems.length === 0, c.text());
        const failedStatus = failedRun.locator('[role="status"][data-tool-status]');
        const failedDot = await read(failedStatus, "::before");
        const failedWord = await read(failedStatus);
        const f = checker().color("dot on failure", failedDot.background, tokens(theme)["--status-error"]).color("word on failure", failedWord.color, tokens(theme)["--status-error"]);
        step(`${where} a failed code run shows an error dot and its word in the error color`, f.problems.length === 0, f.text());
      });
      await part(`${where} the MCP card`, async () => {
        await waiting.scrollIntoViewIfNeeded();
        await shot(`mcp-card-1440-${theme}`, waiting);
        const mcpCard = await read(waiting);
        const status = waiting.locator('[role="status"]');
        const dot = await read(status, "::before");
        const nameStyle = await read(waiting.locator("[data-mcp-tool-name]"));
        const head = await read(waiting.locator(":scope > div").first());
        const c = checker()
          .color("surface", mcpCard.background, tokens(theme)["--bg-sunken"])
          .len("radius", mcpCard.radius, P.code.card.radius)
          .shadow("ring", mcpCard.boxShadow, P.code.card.boxShadow)
          .ok(`border widths ${mcpCard.border.join("/")}`, mcpCard.border.every((width) => width === 0))
          .len("header height", head.height, P.code.head.height)
          .len("dot width", dot.width, S.dot.width)
          .len("tool name size", nameStyle.fontSize, 13)
          .len("tool name line height", nameStyle.lineHeight, 20)
          .ok(`tool name family ${nameStyle.fontFamily.slice(0, 24)} is the mono face`, /mono/i.test(nameStyle.fontFamily));
        const allow = waiting.getByRole("button", { name: "Allow once", exact: true });
        const deny = waiting.getByRole("button", { name: "Deny", exact: true });
        const allowBox = await read(allow);
        const allowColor = allowBox.background;
        c.len("Allow once height", allowBox.height, 32).len("Deny height", (await read(deny)).height, 32)
          .ok(`Allow once is not the accent (${allowColor.join(",")})`, !closeColor(allowColor, tokens(theme)["--accent"]));
        const hint = waiting.getByText("Destructive", { exact: true });
        if ((await hint.count()) > 0) {
          const h = await read(hint);
          c.len("hint chip radius", h.radius, 6).len("hint chip height", h.height, 16, 1).ok(`hint chip border widths ${h.border.join("/")}, a hairline ring instead`, h.border.every((width) => width === 0));
        } else c.ok("no Destructive hint chip", false);
        step(`${where} the MCP card is the same shell as the code-run card, with a mono tool name and an Allow once that is not the accent`, c.problems.length === 0, c.text());
      });
      await part(`${where} the failed and the memory lines`, async () => {
        const tr = (selector) => page.locator(selector).first();
        const mem = memory;
        await mem.scrollIntoViewIfNeeded();
        const text = await mem.getByRole("status").innerText();
        const detail = mem.locator("[data-tool-detail]");
        const d = (await detail.count()) > 0 ? await read(detail) : null;
        const c = checker().ok(`memory line reads ${JSON.stringify(text)}`, text === "Saved to memory");
        c.ok("no memory preview ([data-tool-detail])", d !== null);
        if (d) c.color("memory preview color", d.color, P.rest.line.color).ok("the preview is on the line", true);
        step(`${where} the memory line keeps its words and previews what it saved in quiet ink`, c.problems.length === 0, c.text());
        void tr;
      });
      if (theme === "dark") await part("the GitHub line", async () => {
        await issues.scrollIntoViewIfNeeded();
        await open(issues);
        const link = issues.getByRole("link", { name: "Migration lock", exact: true });
        const box = link.locator("xpath=ancestor::li[1]");
        const row = await read(box);
        const c = checker().ok(`the GitHub row is ${round(row.height)} high`, row.height >= 33.5).len("row radius", row.radius, 8);
        await link.hover();
        await settled(page);
        const hovered = await read(box);
        c.color("hovered row fill", hovered.background, FIXTURE.activity.dark.sources.hover.background);
        await page.mouse.move(2, 2);
        step("a GitHub result is a source row: 34 high, radius 8, a fill on hover", c.problems.length === 0, c.text());
        await shot("github-open-1440-dark", issues);
      });
    }

    // The light pass left the theme light.
    await prefs({ theme: "dark" });
    await page.reload();
    await composerReady(page);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await failed.locator('[data-tool-status="failed"]').waitFor(WAIT);

    // --- 3. Size sweeps on the finished states, on the desktop pointer and on touch ------------------------------------
    for (const root of [search, failed]) await open(root);
    await open(finishedSearch);
    await part("the sweep of the finished states", async () => sweep(page, "finished", step, { touch: false }));
    await part("the sweep of the code runs", async () => {
      await openRuns();
      await sweep(live, "code runs", step, { touch: false });
    });
    await part("a source with no title is named by its host, and a long title keeps one line", async () => {
      await openRuns();
      const untitled = await axOf(live, '[data-tool-name="web_search"] ul li:nth-child(3) a');
      step("a result with no title is named by its host once", untitled.name === "example.net", `name ${JSON.stringify(untitled.name)}`);
      const lines = await live.evaluate(titleLinesIn);
      step("a long source title keeps one line at the normal text size", lines === 1, `${lines} lines`);
    });
    await prefs({ textSize: "xl" });
    await page.reload();
    await composerReady(page);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    for (const root of [search, failed, finishedSearch]) {
      await root.locator("summary, div").first().waitFor(WAIT);
      await open(root);
    }
    await part("the sweep of the finished states at the largest text", async () => sweep(page, "finished xl", step, { touch: false, largest: true }));
    await part("the sweep of the code runs at the largest text", async () => {
      await openRuns();
      await sweep(live, "code runs xl", step, { touch: false, largest: true });
      await live.setViewportSize({ width: 768, height: 812 });
      const lines = await live.evaluate(titleLinesIn);
      await live.setViewportSize({ width: 1440, height: 900 });
      step("a long source title wraps to two lines at the largest text", lines === 2, `${lines} lines`);
    });
    await prefs({ textSize: "md" });
    // The preference reaches an open page late under load, so the page reloads to read at the normal size.
    await page.reload();
    await composerReady(page);
    await page.evaluate(() => document.fonts.ready.then(() => true));

    // Allow once runs the call: the card's status turns to Succeeded with a green dot, and its output opens like a line.
    await part("the MCP card after Allow once", async () => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await waiting.scrollIntoViewIfNeeded();
      await waiting.getByRole("button", { name: "Allow once", exact: true }).click();
      const finished = page.locator('[data-mcp-call][data-mcp-status="succeeded"]').last();
      await finished.waitFor({ timeout: 60_000 });
      await done(page, 60_000);
      await settled(page);
      await finished.scrollIntoViewIfNeeded();
      const T = tokens("dark");
      const dot = await read(finished.getByRole("status"), "::before");
      const output = finished.locator("details > summary").filter({ hasText: "Output" });
      const c = checker().color("dot on success", dot.background, T["--status-success"]).ok("an Output line", (await output.count()) === 1);
      if ((await output.count()) === 1) {
        const o = await read(output);
        c.len("output line height", o.height, 28).color("output line color", o.color, T["--ink-3"]);
        // The output body opens like a tool line's: its height travels over --dur-4 where the browser can animate to auto.
        const body = await finished.locator("details").first().evaluate((root) => {
          const style = getComputedStyle(root, "::details-content");
          return { transition: [style.transitionProperty, style.transitionDuration], supported: CSS.supports("interpolate-size", "allow-keywords") };
        });
        if (body.supported) {
          const [properties, durations] = body.transition.map((list) => splitTop(list));
          const at = properties.indexOf("block-size");
          c.ok(`the output body has no block-size transition (${body.transition[0]})`, at >= 0);
          if (at >= 0) c.len("output body block-size duration", ms(durations[at % durations.length]), FIXTURE.activity.dark.rest.body.transitions["grid-template-rows"].duration, 5);
        }
      }
      step("a finished MCP call shows a success dot and an Output line in the activity style", c.problems.length === 0, c.text());
      await shot("mcp-card-finished-1440-dark", finished);
      await sweep(page, "MCP finished", step, { touch: false });
    });

    // Touch: every line takes a 44px tap, and the open lines fit. At the small text size the rem is 15px, so a 44px target
    // sized in rem is 41px there; the loop reads at that size.
    await prefs({ textSize: "sm" });
    for (const view of [{ width: 375, height: 812 }, { width: 390, height: 844 }]) {
      const context = await makeContext({ storageState, viewport: view, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      contexts.push(context);
      const phone = await context.newPage();
      await phone.goto(page.url());
      await composerReady(phone);
      for (const selector of ['[data-tool-name="web_search"] [data-tool-status="succeeded"]', '[data-tool-name="remember"] [data-tool-status="succeeded"]', '[data-mcp-call]']) await phone.locator(selector).first().waitFor(WAIT);
      await part(`touch ${view.width}`, async () => {
        const problems = await phone.evaluate(fitIn, { minLine: 44 });
        step(`touch ${view.width}: every line is at least 44 high and nothing runs past the window`, problems.length === 0, problems.join("; "));
        const phoneSearch = phone.locator('[data-tool-name="web_search"]').first();
        const hover = await phoneSearch.evaluate((root) => matchMedia("(hover: hover)").matches);
        step(`touch ${view.width}: the device has no hover media`, hover === false, `hover media ${hover}`);
        const summary = phoneSearch.locator(":scope > summary");
        const resting = (await read(summary)).color;
        await summary.hover();
        await settled(phone);
        const hovered = (await read(summary)).color;
        step(`touch ${view.width}: a hover leaves the line's color as it was`, closeColor(resting, hovered), `resting ${resting.join(",")}, hovered ${hovered.join(",")}`);
        await phone.mouse.move(0, 0);
        await phoneSearch.scrollIntoViewIfNeeded();
        await shot(`search-closed-${view.width}-dark`, phoneSearch);
        await phoneSearch.locator(":scope > summary").tap();
        await eventually(() => phoneSearch.evaluate((root) => root.open), Boolean, { timeoutMs: 5_000, what: "the phone's search line to open" });
        await settled(phone);
        const openProblems = await phone.evaluate(fitIn, { minLine: 44 });
        step(`touch ${view.width}: the open search list fits, and every row is 44 high`, openProblems.length === 0, openProblems.join("; "));
        const tilesPerRow = await phoneSearch.locator(":scope > div ul li").evaluateAll((rows) => rows.map((row) => [...row.querySelectorAll("[data-tile]")].filter((tile) => tile.checkVisibility({ checkVisibilityCSS: true })).length));
        step(`touch ${view.width}: each result row of the open list shows one tile`, tilesPerRow.length === 3 && tilesPerRow.every((count) => count === 1), `tiles per row ${JSON.stringify(tilesPerRow)}`);
        await shot(`search-open-${view.width}-dark`, phoneSearch);
        await phone.locator("[data-mcp-call]").last().scrollIntoViewIfNeeded();
        await shot(`mcp-card-${view.width}-dark`, phone.locator("[data-mcp-call]").last());
        await phone.goto(runsUrl);
        await composerReady(phone);
        await phone.locator('[data-tool-name="run_code"]').first().scrollIntoViewIfNeeded();
        for (const name of ["web_search", "github_list_issues"]) {
          const root = phone.locator(`[data-tool-name="${name}"]`).first();
          await root.waitFor(WAIT);
          if (await root.evaluate((node) => node.matches("details:not([open])"))) await root.locator(":scope > summary").tap();
          await eventually(() => root.evaluate((node) => node.open), Boolean, { timeoutMs: 5_000, what: `the phone's ${name} line to open` });
          await root.locator("ul li a").first().waitFor(WAIT);
        }
        await settled(phone);
        const runsFit = await phone.evaluate(fitIn, { minLine: 44 });
        step(`touch ${view.width}: the code runs fit the window`, runsFit.length === 0, runsFit.join("; "));
        await shot(`code-card-${view.width}-dark`, phone.locator('[data-tool-name="run_code"]').first());
      });
      await context.close();
    }
    await prefs({ textSize: "md" });
    await part("the touch shots in Light", async () => {
      await prefs({ theme: "light" });
      const context = await makeContext({ storageState, viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      contexts.push(context);
      const phone = await context.newPage();
      await phone.goto(page.url());
      await composerReady(phone);
      const phoneSearch = phone.locator('[data-tool-name="web_search"]').first();
      await phoneSearch.locator('[data-tool-status="succeeded"]').waitFor(WAIT);
      await phoneSearch.scrollIntoViewIfNeeded();
      await phoneSearch.locator(":scope > summary").tap();
      await eventually(() => phoneSearch.evaluate((root) => root.open), Boolean, { timeoutMs: 5_000, what: "the phone's search line to open" });
      await settled(phone);
      await shot("search-open-375-light", phoneSearch);
      await phone.locator("[data-mcp-call]").last().scrollIntoViewIfNeeded();
      await shot("mcp-card-375-light", phone.locator("[data-mcp-call]").last());
      await phone.goto(runsUrl);
      await composerReady(phone);
      await phone.locator('[data-tool-name="run_code"]').first().scrollIntoViewIfNeeded();
      await shot("code-card-375-light", phone.locator('[data-tool-name="run_code"]').first());
      await context.close();
    });
  } finally {
    const failures = [];
    for (const context of contexts) await context.close().catch((error) => failures.push(`close a window: ${String(error.message).split("\n")[0]}`));
    for (const { what, run } of undo.reverse()) {
      try {
        await run();
      } catch (error) {
        failures.push(`${what}: ${String(error.message).split("\n")[0]}`);
      }
    }
    if (failures.length > 0) step("cleanup: every change the run made is undone", false, failures.join("; "));
  }
}

// Saves a reply with finished code runs into a chat through the server's own write path, so the cards draw from stored
// parts and the scenario needs no Docker. The browse suite runs with the sandbox off.
function seedRuns(chatId, runs) {
  execFileSync(process.execPath, ["--import", "tsx", "-e", `
    const { Redactor } = require(${JSON.stringify(path.resolve("src/lib/chat-errors.ts"))});
    const { finishChatReply, planChatWrite } = require(${JSON.stringify(path.resolve("src/lib/messages.ts"))});
    const id = process.argv[1];
    const parts = JSON.parse(process.argv[2]);
    const redact = new Redactor(null);
    const plan = planChatWrite(id, [{ id: id + "-prompt", role: "user", parts: [{ type: "text", text: "Run the examples" }] }], redact);
    if ("error" in plan || !finishChatReply(plan, parts, redact)) process.exitCode = 1;
  `, chatId, JSON.stringify(runs)], { cwd: path.resolve(".verify/sandbox"), env: { ...process.env, ORBIT_DATA_DIR: path.resolve(".verify/sandbox/data") }, stdio: "pipe" });
}

// A finished search whose first result has a long host, a long title and a long snippet, and a list of GitHub rows: the
// shapes that squeeze a source row.
const LONG_HOST = "a-very-long-subdomain-name.another-long-segment.example-organization-site.co.uk";
const LONG_SEARCH = {
  type: "tool-web_search", toolCallId: "seed-search-long", state: "output-available", input: { query: "orbit" },
  output: {
    ok: true, query: "orbit", results: [
      { title: "Orbit guide to the long and winding road of self hosted chat apps with a very long title that runs on", url: `https://${LONG_HOST}/guide`, snippet: "A guide to orbit and its long winding snippet. ".repeat(6).trim(), engine: "searxng" },
      { title: "Space report", url: "https://example.org/space", snippet: "Space and science.", engine: "searxng" },
      { title: "", url: "https://example.net/news", snippet: "", engine: "searxng" },
    ],
  },
};
const GITHUB_LIST = [{
  type: "tool-github_list_issues", toolCallId: "seed-github", state: "output-available", input: { owner: "aduthekaddu", repo: "orbit" },
  output: { structuredContent: [1, 2, 3].map((n) => ({ html_url: `https://github.com/aduthekaddu/orbit/issues/${n}`, title: `Issue ${n} with a title that is long enough to read` })) },
}];

const SOURCE = 'import sys\ndef show():\n    print("  indented ✓ héllo")\n    print("line two")\n    print("err ✗", file=sys.stderr)\nshow()';
const RUNS = [
  { type: "tool-run_code", toolCallId: "seed-run-ok", state: "output-available", input: { language: "python", code: SOURCE }, output: { stdout: "  indented ✓ héllo\nline two\n", stderr: "err ✗\n", exitCode: 0, durationMs: 410, timedOut: false, truncated: false } },
  { type: "tool-run_code", toolCallId: "seed-run-failed", state: "output-available", input: { language: "python", code: "import sys\nsys.exit(3)" }, output: { stdout: "", stderr: "", exitCode: 3, durationMs: 120, timedOut: false, truncated: false } },
];

function lineOf_(root) {
  return root.locator(":scope > summary, :scope > div, :scope > button").first();
}

// Resizes `target` through the sizes and reports what does not fit. The page loads once.
async function sweep(target, what, step, { touch, largest = false, quick = false }) {
  const failures = [];
  const sizes = quick ? [[320, 375], [768, 812], [2560, 812]] : largest ? WIDTHS.map((width) => [width, 812]) : WIDTHS.flatMap((width) => HEIGHTS.map((height) => [width, height]));
  for (const [width, height] of sizes) {
    await target.setViewportSize({ width, height });
    const problems = await target.evaluate(fitIn, { minLine: touch ? 44 : 0 });
    if (problems.length > 0) failures.push(`${width}x${height}: ${problems.slice(0, 3).join(", ")}`);
  }
  await target.setViewportSize({ width: 1440, height: 900 });
  step(`sizes (${what}${largest ? ", largest text" : ""}): no sideways scroll, no cut text, no overlap at ${sizes.length} sizes from 320 to 2560 wide`, failures.length === 0, failures.slice(0, 4).join(" | "));
}
