import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { eventually } from "../../../../src/lib/eventually.mjs";
import { ask, FIGURE, instrument, openNewChat, PART, send, settled } from "../figure-kit.mjs";

// What figures cost in script, measured from the requests the browser makes (Playwright response events, never a search
// of minified text). A chat with no figure loads no figure code; a figure loads its own chunk once its head has
// arrived; the chat route's first-load chunks hold none of it. Then the cost of using figures: a saved thread of 30
// and the largest stream, reported for the paired runs in the pull request.
const scriptName = (url) => new URL(url).pathname.split("/").pop();

/**
 * Every script the page asks for, in the order asked, each entry taken when its request leaves, so a step that reads
 * the list right after a reply ends misses none. Its time and sizes fill in when they arrive: await `settled(seen)`.
 */
function recorder(page) {
  const seen = [];
  page.on("request", (request) => {
    const url = request.url();
    if (!/\/_next\/static\/chunks\/.*\.js$/.test(url)) return;
    const entry = { file: scriptName(url), at: Infinity, transferred: 0, decoded: 0 };
    entry.done = (async () => {
      entry.at = await page.evaluate(() => performance.now()).catch(() => Infinity);
      const response = await request.response().catch(() => null);
      const body = await response?.body().catch(() => null);
      const sizes = await request.sizes().catch(() => null);
      entry.transferred = sizes ? sizes.responseBodySize + sizes.responseHeadersSize : 0;
      entry.decoded = body?.length ?? 0;
    })();
    seen.push(entry);
  });
  return seen;
}

async function settledScripts(seen) {
  await Promise.all(seen.map((entry) => entry.done));
  return seen;
}

async function coldScripts(page, origin, url, ready) {
  const context = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 } });
  await context.addCookies(await page.context().cookies(origin));
  try {
    const cold = await context.newPage();
    const seen = recorder(cold);
    await cold.goto(`${origin}${url}`);
    await ready(cold);
    await cold.waitForLoadState("networkidle");
    return settledScripts(seen);
  } finally {
    await context.close();
  }
}

export default async function figuresBytes({ page, origin, step }) {
  await page.addInitScript(instrument);
  const fresh = await coldScripts(page, origin, "/new", (cold) => cold.getByPlaceholder("Ask anything").waitFor({ timeout: 30_000 }));
  const freshFiles = new Set(fresh.map((script) => script.file));
  console.log(`MEASURE new chat: ${fresh.reduce((sum, script) => sum + script.transferred, 0)} bytes of script in ${fresh.length} files`);

  // A saved chat of the original eight and nothing else, opened cold below.
  const plainUrl = await ask(page, origin, "[qa:fig-old] Only the original eight.");

  // One document throughout: the saved chat of the original eight loads the tool card's own code, and two more prompts
  // bring in the thread's own map of prompts (thread.tsx, from MIN_TURNS turns), so what each figure adds afterwards
  // stands alone.
  const seen = recorder(page);
  const done = () => page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout: 60_000 });
  const oldUrl = await ask(page, origin, "[qa:fig-old] The original eight.");
  await page.goto(oldUrl);
  await page.locator(PART).first().waitFor({ timeout: 30_000 });
  for (const prompt of ["Say hello.", "Say hello again."]) {
    await send(page, prompt);
    await done();
  }
  await page.getByRole("navigation", { name: "Prompts in this chat" }).waitFor({ timeout: 30_000 });
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.evaluate(() => { window.__figMarkers = ['"kind":"line"', '"type":"Parts"']; window.__fig.marks = {}; });
  const before = seen.length;
  await send(page, "[qa:fig-line] One chart.");
  await page.locator(`${PART} ${FIGURE}[data-genui-state="ready"]`).first().waitFor({ timeout: 30_000 }).catch(() => {});
  await done();
  const marks = await page.evaluate(() => window.__fig.marks);
  const head = marks['"kind":"line"'] ?? null;
  const chartScripts = await settledScripts(seen.slice(before));
  step("a chart adds its own scripts", chartScripts.length > 0, JSON.stringify(chartScripts.map((script) => script.file)));
  step("the chart's scripts are asked for after the head, not before", head !== null && chartScripts.length > 0 && chartScripts.every((script) => script.at >= head), JSON.stringify({ head, at: chartScripts.map((script) => Math.round(script.at)) }));
  const chartFiles = new Set(chartScripts.map((script) => script.file));
  console.log(`MEASURE chart chunks: ${chartScripts.map((script) => `${script.file} ${script.transferred}/${script.decoded}`).join(", ")}`);

  const again = seen.length;
  await send(page, "[qa:fig-line] The same chart again.");
  await done();
  const repeat = await settledScripts(seen.slice(again));
  step("a second chart in the same tab asks for no code again", repeat.length === 0, JSON.stringify(repeat.map((script) => script.file)));

  const partsAt = seen.length;
  await send(page, "[qa:fig-parts] A budget.");
  await done();
  const partsHead = (await page.evaluate(() => window.__fig.marks))['"type":"Parts"'] ?? null;
  const partsScripts = await settledScripts(seen.slice(partsAt));
  step("a parts figure adds its own chunk, after its head, and reuses the chart's shared code", partsScripts.length >= 1 && partsHead !== null && partsScripts.every((script) => script.at >= partsHead && !chartFiles.has(script.file)), JSON.stringify(partsScripts.map((script) => script.file)));
  const figureFiles = new Set([...chartFiles, ...partsScripts.map((script) => script.file)]);
  console.log(`MEASURE parts chunks: ${partsScripts.map((script) => `${script.file} ${script.transferred}/${script.decoded}`).join(", ")}`);

  // The diagrams and the lessons: each adds its own code after its head and asks for nothing already loaded, so the flow
  // reuses the layout code the state machine brought. A new chat and a saved chat with no figure load none of it.
  for (const [tag, marker] of [["fig-states", '"type":"StateMachine"'], ["fig-flow", '"type":"Flow"'], ["fig-steps", '"type":"Steps"'], ["fig-sequence", '"type":"Sequence"'], ["fig-quiz", '"type":"Quiz"'], ["fig-cards", '"type":"Flashcards"'], ["fig-compare", '"type":"Compare"'], ["fig-timeline", '"type":"Timeline"'], ["fig-plot", '"type":"Plot"']]) {
    await page.evaluate((marker) => { window.__figMarkers = [marker]; window.__fig.marks = {}; }, marker);
    const at = seen.length;
    await send(page, `[qa:${tag}] A diagram.`);
    await done();
    const headAt = (await page.evaluate((marker) => window.__fig.marks[marker], marker)) ?? null;
    const scripts = await settledScripts(seen.slice(at));
    step(`${tag} adds its own code after its head, and asks for none already loaded`, scripts.length >= 1 && headAt !== null && scripts.every((script) => script.at >= headAt && !figureFiles.has(script.file)), JSON.stringify({ headAt, scripts: scripts.map((script) => [script.file, Math.round(script.at)]) }));
    console.log(`MEASURE ${tag} chunks: ${scripts.map((script) => `${script.file} ${script.transferred}/${script.decoded}`).join(", ")}`);
    for (const script of scripts) figureFiles.add(script.file);
  }

  step("a new chat loads no figure code", [...figureFiles].every((file) => !freshFiles.has(file)), JSON.stringify([...figureFiles].filter((file) => freshFiles.has(file))));
  const saved = await coldScripts(page, origin, new URL(plainUrl).pathname, (cold) => cold.locator(PART).first().waitFor({ timeout: 30_000 }));
  step("a saved chat with no figure loads no figure code", saved.every((script) => !figureFiles.has(script.file)), JSON.stringify(saved.filter((script) => figureFiles.has(script.file)).map((script) => script.file)));

  // The build's own record of the chat route's first-load chunks holds none of the figure chunks.
  const stats = path.join(process.cwd(), ".next", "diagnostics", "route-bundle-stats.json");
  if (fs.existsSync(stats)) {
    const route = JSON.parse(fs.readFileSync(stats, "utf8")).find((entry) => entry.route === "/c/[id]");
    const firstLoad = new Set((route?.firstLoadChunkPaths ?? []).map((file) => path.basename(file)));
    step("the chat route's first-load chunks hold no figure chunk", firstLoad.size > 0 && [...figureFiles].every((file) => !firstLoad.has(file)), `${firstLoad.size} first-load chunks`);
  } else step("the chat route's first-load chunks hold no figure chunk", false, `no ${stats}; run npm run build first`);

  // A saved thread of 30 figures: time to the first figure, ten width steps, and frames while scrolling from its end to
  // its first message. A reloaded chat mounts its latest messages (message-window.tsx); Earlier messages mounts the rest
  // first, so every figure is in the thread the scroll passes.
  const sandbox = path.join(process.cwd(), ".verify", "sandbox");
  const chatId = execFileSync(process.execPath, ["--import", "tsx", "scripts/qa/seed-figure-thread.ts"], { env: { ...process.env, ORBIT_DATA_DIR: path.join(sandbox, "data") }, encoding: "utf8" }).trim().split("\n").pop();
  const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
  await context.addCookies(await page.context().cookies(origin));
  try {
    const thread = await context.newPage();
    const started = Date.now();
    await thread.goto(`${origin}/c/${chatId}`);
    await thread.locator(`${FIGURE}[data-genui-state="ready"]`).first().waitFor({ timeout: 60_000 });
    const firstFigure = Date.now() - started;
    // Scrolling up mounts earlier messages, here as in any long chat (long-chat-window.mjs): the thread waits for its
    // views' code before it shows the messages, and the button that starts the mounting appears only then.
    const opened = await thread.locator("[data-message-id]").count();
    await thread.locator("[data-message-id]").first().evaluate((element) => {
      for (let node = element.parentElement; node; node = node.parentElement) {
        if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node.scrollTo({ top: 0 });
      }
    });
    const grew = await eventually(() => thread.locator("[data-message-id]").count(), (count) => count > opened, { timeoutMs: 10_000, what: "earlier messages to mount when the reader scrolls up" }).then(() => true, () => false);
    step("scrolling up a saved thread of figures mounts its earlier messages", grew, `${opened} messages mounted at open`);
    const earlier = thread.getByRole("button", { name: "Earlier messages" });
    while (await earlier.count()) {
      const mounted = await thread.locator("[data-message-id]").count();
      await earlier.evaluate((button) => button.click());
      await eventually(() => thread.locator("[data-message-id]").count(), (count) => count > mounted, { timeoutMs: 10_000, what: "earlier messages" });
    }
    const scroll = await thread.evaluate(async () => {
      // The thread's own scroller: the nearest one around a message, never the sidebar's list of chats.
      let scroller = document.querySelector("[data-message-role]")?.parentElement ?? null;
      while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
      scroller ??= document.scrollingElement;
      const frames = [];
      let last = performance.now();
      const started = last;
      for (let y = scroller.scrollHeight; y >= -400; y -= 400) {
        scroller.scrollTop = Math.max(0, y);
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const now = performance.now();
        frames.push(now - last);
        last = now;
      }
      frames.sort((a, b) => a - b);
      return { toEnd: Math.round(performance.now() - started), median: Math.round(frames[Math.floor(frames.length / 2)]), worst: Math.round(frames.at(-1)) };
    });
    const resize = await thread.evaluate(async () => {
      const started = performance.now();
      for (let step = 0; step < 10; step++) {
        document.documentElement.style.setProperty("--col-w", `${736 - step * 40}px`);
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }
      document.documentElement.style.removeProperty("--col-w");
      return Math.round(performance.now() - started);
    });
    const drawn = await thread.locator(`${FIGURE}[data-genui-state="ready"]`).count();
    step("a saved thread of 30 figures draws every figure", drawn === 30, `${drawn} drawn`);
    console.log(`MEASURE saved thread of 30 figures: first figure ${firstFigure} ms, scroll to the first message ${scroll.toEnd} ms, frame median ${scroll.median} ms worst ${scroll.worst} ms, 10 width steps ${resize} ms`);
  } finally {
    await context.close();
  }

  // The largest stream: long tasks, frames and the time from the last byte to the drawing.
  await openNewChat(page, origin);
  await page.evaluate(() => { window.__fig.longTasks = []; window.__fig.states = []; });
  const frames = page.evaluate(() => new Promise((resolve) => {
    const times = [];
    let last = performance.now();
    const tick = () => {
      const now = performance.now();
      times.push(now - last);
      last = now;
      if (times.length < 600 && !document.querySelector('[data-genui-state="ready"], [data-genui-state="refused"]')) requestAnimationFrame(tick);
      else resolve(times);
    };
    requestAnimationFrame(tick);
  }));
  await send(page, "[qa:fig-max] The largest chart.");
  const times = await frames;
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout: 60_000 });
  await settled(page);
  const result = await page.evaluate(() => ({ longTasks: window.__fig.longTasks, ready: window.__fig.states.find((entry) => entry.state === "ready")?.at ?? null }));
  const fps = times.length ? Math.round(1000 / (times.reduce((sum, time) => sum + time, 0) / times.length)) : 0;
  const drawnMax = await eventually(() => page.locator(`${PART} ${FIGURE}[data-genui-state="ready"]`).count(), (count) => count === 1, { timeoutMs: 10_000, what: "the largest chart drawn" }).catch(() => 0);
  step("the largest valid chart draws", drawnMax === 1, `${drawnMax} drawn`);
  console.log(`MEASURE largest stream: ${result.longTasks.length} long tasks (worst ${Math.round(Math.max(0, ...result.longTasks.map((task) => task.duration)))} ms), ${fps} fps while streaming`);
}
