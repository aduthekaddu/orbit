import { eventually } from "../../../../src/lib/eventually.mjs";
import { ask, chatIdOf, FIGURE, instrument, openNewChat, PART, send, settled, shareChat, stopSharing } from "../figure-kit.mjs";
import { shiftProblems } from "../figure-shift.mjs";

// Streaming is frame first, draw on completion: the title and a frame at the reserved height from the head, nothing
// drawn from data until the spec is complete and admitted, then one draw-in. One row per end state of the plan's table.
const HEADS = {
  line: '"kind":"line"', bar: '"kind":"bar"', parts: '"type":"Parts"', states: '"type":"StateMachine"', flow: '"type":"Flow"', steps: '"type":"Steps"', sequence: '"type":"Sequence"',
  quiz: '"type":"Quiz"', cards: '"type":"Flashcards"', compare: '"type":"Compare"', timeline: '"type":"Timeline"', plot: '"type":"Plot"',
};
// Each fixture's title as it stands once its string has closed: the rest of the head.
const TITLES = {
  line: '"title":"Balance over 30 years"', bar: '"title":"Sales by quarter"', parts: '"title":"Monthly budget"', states: '"title":"Order states"', flow: '"title":"Web app architecture"', steps: '"title":"Binary search for 23"', sequence: '"title":"TCP three-way handshake"',
  quiz: '"title":"Causes of World War I"', cards: '"title":"The 10 most common Spanish verbs"', compare: '"title":"Three laptops for a student who codes"', timeline: '"title":"The Apollo program"', plot: '"title":"y = sin(kx) against y = sin(x)"',
};
// The diagrams and the lesson: their marks are states, parts, cells and messages.
const DIAGRAMS = [["states", 11], ["flow", 8], ["steps", 10], ["sequence", 3]];
// The five of slice 25c: their marks are the first question's rows, the top card, the comparison's cells, the events
// and the curves. Quiz, deck and comparison frames are the 160 px least room a diagram's is, which the diagrams prove
// at 375, so they run wide only; the timeline (214 px) and the plot (its own height per step) run at both widths.
const LESSONS = [["quiz", 4], ["cards", 1], ["compare", 18], ["timeline", 8], ["plot", 2]];
const BOTH_WIDTHS = new Set(["timeline", "plot"]);
/** Layout shifts that moved something inside a message; any other shift is reported beside them. */
const inThread = (shifts) => shifts.filter((shift) => shift.inThread);
/**
 * Layout shifts that moved the figure or anything above it. A streaming reply's own footer (its Thinking line and its
 * action row) sits after the part and moves down whenever the reply grows, by a frame or by a line of text alike.
 */
const ofFigure = (shifts) => shifts.filter((shift) => shift.where.some((place) => place === "part" || place === "thread"));

async function fresh(page, origin) {
  // A reply still running, or a draft still taking its chat URL, would interrupt the next navigation.
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout: 60_000 });
  await page.waitForLoadState("networkidle").catch(() => {});
  await openNewChat(page, origin);
  await page.evaluate((markers) => {
    window.__figMarkers = markers;
    window.__fig.marks = {};
    window.__fig.text = "";
    window.__fig.states = [];
    window.__fig.earlyMarks = 0;
    window.__fig.titleAt = undefined;
    window.__fig.shifts = [];
    window.__fig.sizes = [];
    window.__fig.longTasks = [];
  }, [...Object.values(HEADS), ...Object.values(TITLES)]);
}

const record = (page) => page.evaluate(() => structuredClone(window.__fig));

export default async function figuresStream({ page, origin, step, shot }) {
  await page.addInitScript(instrument);
  await page.setViewportSize({ width: 1440, height: 900 });

  // Complete: the frame within 300 ms of the head, nothing drawn until the end, then one drawing. Its height is the
  // frame's, except by what the data decides (a bar chart's note, each extra line of a caption that wraps, the narrow
  // Parts list), once, at the swap; its top edge never moves. Wide and on a phone, where the actions take a row of
  // their own. The `-short` and `-plain` tags have nothing in their data that decides a height: strict at both widths.
  const TAGS = [["fig-line-short-slow", "line", 3], ["fig-bar-plain-slow", "bar", 4], ["fig-line-slow", "line", 3], ["fig-bar-slow", "bar", 4], ["fig-bar-note-slow", "bar", 4], ["fig-parts-slow", "parts", 7], ...DIAGRAMS.map(([kind, marks]) => [`fig-${kind}-slow`, kind, marks])];
  const lessonTags = LESSONS.map(([kind, marks]) => [`fig-${kind}-slow`, kind, marks]);
  const runsOf = (wide) => [...TAGS, ...lessonTags.filter(([, kind]) => wide === 1440 || BOTH_WIDTHS.has(kind))].map((entry) => [...entry, wide]);
  for (const [tag, kind, marks, width] of [1440, 375].flatMap(runsOf)) {
    await page.setViewportSize({ width, height: width < 480 ? 812 : 900 });
    const at = width < 480 ? " at 375" : "";
    await fresh(page, origin);
    await send(page, `[qa:${tag}] Draw it slowly.`);
    const framed = await eventually(() => record(page), (fig) => fig.states.some((entry) => entry.state === "frame"), { timeoutMs: 20_000, what: "a frame" }).catch(() => null);
    if (!framed) {
      step(`[qa:${tag}]${at} shows its frame within 300 ms of the head`, false, "no frame within 300 ms of the head: no frame at all");
      continue;
    }
    await shot(`${tag}${width < 480 ? "-375" : ""}-frame`);
    await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout: 60_000 });
    await settled(page);
    // A late row, a font or an action that arrives after the draw-in still counts: sixty frames more, then read.
    await page.evaluate(() => new Promise((resolve) => {
      let frames = 0;
      const next = () => (++frames < 60 ? requestAnimationFrame(next) : resolve(undefined));
      requestAnimationFrame(next);
    }));
    const fig = await record(page);
    const head = fig.marks[HEADS[kind]];
    const frame = fig.states.find((entry) => entry.state === "frame");
    const ready = fig.states.find((entry) => entry.state === "ready");
    const delay = head === undefined ? Infinity : frame.at - head;
    step(`[qa:${tag}]${at} shows its frame within 300 ms of the head`, delay <= 300, `frame ${Math.round(delay)} ms after the head`);
    const titled = fig.marks[TITLES[kind]];
    const titleDelay = titled === undefined || fig.titleAt === undefined ? Infinity : fig.titleAt - titled;
    step(`[qa:${tag}]${at} shows its title within 300 ms of the title's string closing`, titleDelay <= 300, `title ${Math.round(titleDelay)} ms after its string closed`);
    step(`[qa:${tag}]${at} is busy only while it is a frame`, frame.busy === "true" && ready?.busy === null, JSON.stringify({ frame: frame.busy, ready: ready?.busy }));
    step(`[qa:${tag}]${at} draws no mark before the spec is complete`, (fig.earlyMarks ?? 0) === 0, `${fig.earlyMarks} marks drawn in the frame`);
    const drawn = await page.locator(`${PART} ${FIGURE} [data-mark]`).count();
    step(`[qa:${tag}]${at} draws ${marks} marks once complete`, drawn === marks, `${drawn} marks`);
    // What the drawn figure says its height may add: the caption's lines, the note's height, the list's height.
    const facts = await page.locator(`${PART} ${FIGURE}`).first().evaluate((node, figureKind) => {
      const caption = node.querySelector("[data-fig-caption]");
      const captionLineHeight = parseFloat(getComputedStyle(caption).lineHeight);
      const captionLines = caption.textContent.trim() ? Math.max(1, Math.round(caption.getBoundingClientRect().height / captionLineHeight)) : 1;
      const list = node.querySelector(".fig-parts-list");
      const listed = list && getComputedStyle(list).display !== "none";
      return {
        kind: figureKind,
        captionLines,
        captionLineHeight,
        noteHeight: node.querySelector("[data-note]")?.getBoundingClientRect().height ?? 0,
        listHeight: listed ? list.getBoundingClientRect().height : 0,
        listMargin: listed ? parseFloat(getComputedStyle(list).marginTop) : 0,
      };
    }, kind);
    const found = shiftProblems({ samples: fig.sizes, facts });
    const sizes = fig.sizes.map((entry) => `${entry.state} ${Math.round(entry.height * 10) / 10} at ${Math.round(entry.top * 10) / 10}`).join(", ");
    console.log(`shift ${tag} ${width}: ${sizes}; extra ${found.extra} px, allowed ${found.least} to ${found.most}`);
    step(`[qa:${tag}]${at} keeps its top edge where it was from frame to drawing`, found.top.length === 0, found.top.join("; ") || sizes);
    step(`[qa:${tag}]${at} changes height at most once, at the swap`, found.once.length === 0, found.once.join("; ") || sizes);
    const strict = found.most === 0;
    step(
      strict ? `[qa:${tag}]${at} keeps its height from frame to drawing, so nothing below it moves` : `[qa:${tag}]${at} changes height only by what its data decides`,
      found.amount.length === 0 && (!strict || Math.abs(found.extra) <= 0.5),
      found.amount.join("; ") || `${found.extra} px, allowed ${found.least} to ${found.most} (${JSON.stringify(facts)})`,
    );
    step(`[qa:${tag}]${at} shifts nothing in the figure or above it`, ofFigure(fig.shifts).length === 0, JSON.stringify(fig.shifts).slice(0, 300));
    // The timeline's frame holds the 214 px the prototype's axis takes before its events arrive.
    if (kind === "timeline") step(`[qa:${tag}]${at} holds a 214 px frame for its axis`, frame.outline === 214, `frame outline ${frame.outline} px`);
  }

  await page.setViewportSize({ width: 1440, height: 900 });

  // Partial number: a bar of 9 or 16 never draws from a cut row.
  await fresh(page, origin);
  await send(page, "[qa:fig-partial-number] Bars with cut numbers.");
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout: 60_000 });
  await settled(page);
  const partial = await record(page);
  const bars = await page.locator(`${PART} ${FIGURE} [data-mark]`).evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().height)));
  step("[qa:fig-partial-number] draws no bar while a row is cut", (partial.earlyMarks ?? 0) === 0, `${partial.earlyMarks} marks drawn early`);
  step("[qa:fig-partial-number] ends with four bars, Q4 the tallest", bars.length === 4 && bars[3] === Math.max(...bars), JSON.stringify(bars));

  // Stalled: the head, then four seconds of nothing. The frame stays still and costs nothing.
  for (const kind of ["line", ...DIAGRAMS.map(([name]) => name), ...BOTH_WIDTHS]) {
    const tag = `fig-${kind}-stall`;
    await fresh(page, origin);
    await send(page, `[qa:${tag}] Stall after the head.`);
    await eventually(() => record(page), (fig) => fig.states.some((entry) => entry.state === "frame"), { timeoutMs: 20_000, what: "a frame" });
    const stall = await page.locator(`${PART}`).first().evaluate(async (node) => {
      let mutations = 0;
      const observer = new MutationObserver((list) => { mutations += list.length; });
      observer.observe(node, { subtree: true, childList: true, attributes: true, characterData: true });
      const started = performance.now();
      const tasks = window.__fig.longTasks.length;
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      observer.disconnect();
      return { mutations, longTasks: window.__fig.longTasks.length - tasks, waited: performance.now() - started };
    });
    step(`[qa:${tag}] changes nothing in the frame while the stream is silent`, stall.mutations === 0, `${stall.mutations} mutations in ${Math.round(stall.waited)} ms`);
    step(`[qa:${tag}] runs no long task while silent`, stall.longTasks === 0, `${stall.longTasks} long tasks`);
    await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout: 30_000 });
    const stallDone = await eventually(() => page.locator(`${PART} ${FIGURE}[data-genui-state="ready"]`).count(), (count) => count === 1, { timeoutMs: 10_000, what: `${tag} drawn` }).catch(() => 0);
    step(`[qa:${tag}] draws once the rest arrives`, stallDone === 1, `${stallDone} drawn`);
  }

  // Cancelled: Stop during the frame leaves the muted Stopped line, and nothing touches it after.
  await fresh(page, origin);
  await send(page, "[qa:fig-line-slow] Stop me.");
  // The head is whole once the title shows; the mock then pauses 600 ms, and Stop lands in that pause.
  await page.locator(`${PART} ${FIGURE}[data-genui-state="frame"] [data-fig-title]`).filter({ hasText: "Balance over 30 years" }).waitFor({ timeout: 20_000 });
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  const stopped = page.locator(`${PART} [data-genui-state="stopped"]`);
  const wasStopped = await stopped.first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
  const after = wasStopped ? await page.locator(PART).first().evaluate(async (node) => {
    let mutations = 0;
    const observer = new MutationObserver((list) => { mutations += list.length; });
    observer.observe(node, { subtree: true, childList: true, attributes: true, characterData: true });
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    observer.disconnect();
    return { mutations, text: node.textContent.replace(/\s+/g, " ").trim(), busy: node.querySelector("[aria-busy]")?.getAttribute("aria-busy") ?? null };
  }) : null;
  step("Stop during the frame leaves the Stopped line under the title", wasStopped && /Balance over 30 years/.test(after.text) && /Stopped/.test(after.text), JSON.stringify(after));
  step("after Stop nothing busy remains and no timer or preload touches the part", wasStopped && after.busy !== "true" && after.mutations === 0, JSON.stringify(after));
  await shot("stopped");

  // Disconnected: the stream drops after the head; the stored part reloads as stopped.
  for (const kind of ["line", ...DIAGRAMS.map(([name]) => name), ...BOTH_WIDTHS]) {
    const tag = `fig-${kind}-cut`;
    await fresh(page, origin);
    await send(page, `[qa:${tag}] Drop the connection.`);
    const cut = await page.locator(`${PART} [data-genui-state="stopped"]`).first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
    step(`[qa:${tag}] shows the Stopped line when the connection drops`, cut, "");
    const cutUrl = page.url();
    if (/\/c\//.test(cutUrl)) {
      await page.goto(cutUrl);
      const reloaded = await page.locator(`${PART} [data-genui-state="stopped"]`).first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
      step(`[qa:${tag}] reloads as the same Stopped line`, reloaded, "");
    } else step(`[qa:${tag}] reloads as the same Stopped line`, false, `no chat URL: ${cutUrl}`);
  }

  // Refused by admission: one quiet line, and the page never freezes.
  for (const tag of ["fig-proto", "fig-diamond", "fig-huge-text"]) {
    await fresh(page, origin);
    await send(page, `[qa:${tag}] Draw it.`);
    await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout: 60_000 });
    // The tool's result refuses the call, so the refused line comes with the end of the run, not before it.
    const fig = await eventually(() => record(page), (value) => value.states.some((entry) => entry.state === "refused"), { timeoutMs: 10_000, what: `${tag} refused` }).catch(() => record(page));
    const refused = fig.states.some((entry) => entry.state === "refused");
    const longest = Math.max(0, ...fig.longTasks.map((task) => task.duration));
    step(`[qa:${tag}] ends as the refused line with no freeze over 200 ms`, refused && longest < 200, `refused ${refused}, longest task ${Math.round(longest)} ms`);
  }

  // Lazy import failed: the chart's code does not arrive. The line says so, and Retry loads it.
  await ask(page, origin, "[qa:fig-old] Load the tool card's code.");
  const blocked = [];
  const block = (route) => {
    blocked.push(route.request().url());
    return route.abort();
  };
  await page.route(/\/_next\/static\/chunks\/.*\.js$/, block);
  await send(page, "[qa:fig-line] Without its code.");
  const failed = page.locator(`${PART} [data-genui-state="load-failed"]`).last();
  const sawFailure = await failed.waitFor({ timeout: 30_000 }).then(() => true, () => false);
  const failText = sawFailure ? await failed.evaluate((node) => ({ text: node.textContent.replace(/\s+/g, " ").trim(), busy: node.getAttribute("aria-busy") })) : null;
  step("a figure whose code does not load says so, and is not busy", sawFailure && /Could not load this chart\./.test(failText.text) && failText.busy !== "true", JSON.stringify({ failText, blocked: blocked.length }));
  await page.unroute(/\/_next\/static\/chunks\/.*\.js$/, block);
  if (sawFailure) {
    await failed.getByRole("button", { name: "Retry" }).click();
    const retried = await eventually(() => page.locator(`${PART} ${FIGURE}[data-genui-state="ready"]`).count(), (count) => count > 0, { timeoutMs: 15_000, what: "the chart after Retry" }).catch(() => 0);
    step("Retry loads the chart's code and draws it", retried > 0, `${retried} drawn`);
  }

  // Content below: a saved and a shared chat with a figure, a paragraph and a second figure shift nothing.
  const belowUrl = await ask(page, origin, "[qa:fig-below] Two figures and a paragraph.");
  const consoleErrors = [];
  page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
  for (const [label, target, context] of [["reload", belowUrl, page.context()], ["share", null, null]]) {
    let url = target;
    let owner = null;
    if (label === "share") {
      url = `${origin}${(await shareChat(page, origin, chatIdOf(belowUrl))).url}`;
      owner = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
      await owner.addInitScript(instrument);
    }
    const reader = owner ? await owner.newPage() : page;
    try {
      if (owner) reader.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
      await reader.addInitScript(() => {
        // The top of the paragraph below the first figure, from its first paint to the end, measured from the top of
        // its message: the thread scrolling to its end and a message's entrance move both alike, a figure above only it.
        window.__belowTops = [];
        const look = () => {
          const text = [...document.querySelectorAll("p")].find((node) => node.textContent.startsWith("The balance grows faster"));
          const message = text?.closest("[data-message-role]");
          if (text && message) window.__belowTops.push(Math.round((text.getBoundingClientRect().top - message.getBoundingClientRect().top) * 10) / 10);
          if (window.__belowTops.length < 120) requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      });
      await reader.goto(url);
      await reader.locator(`${FIGURE}[data-genui-state="ready"]`).nth(1).waitFor({ timeout: 30_000 });
      await settled(reader);
      const read = await reader.evaluate(() => ({ shifts: window.__fig.shifts, tops: [...new Set(window.__belowTops)], frames: window.__fig.states.filter((entry) => entry.state === "frame").length }));
      step(`[qa:fig-below] ${label}: zero layout shifts in the thread`, inThread(read.shifts).length === 0, JSON.stringify(read.shifts).slice(0, 300));
      step(`[qa:fig-below] ${label}: the paragraph below keeps its place from first paint`, read.tops.length === 1, `tops ${JSON.stringify(read.tops)}`);
      step(`[qa:fig-below] ${label}: no frame is painted`, read.frames === 0, `${read.frames} frames`);
    } finally {
      await owner?.close();
      if (label === "share") await stopSharing(page, origin, chatIdOf(belowUrl));
    }
  }
  const hydration = consoleErrors.filter((text) => /hydrat/i.test(text));
  step("[qa:fig-below] no hydration warning on reload or share", hydration.length === 0, hydration.join(" | ").slice(0, 200));
}
