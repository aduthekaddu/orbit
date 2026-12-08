import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { eventually } from "../../../../src/lib/eventually.mjs";
import { ask, FIGURE, instrument, PART, send, settled } from "../figure-kit.mjs";

// What figures cost in script, measured from the requests the browser makes (Playwright response events, never a search
// of minified text). A chat with no figure loads no figure code; a figure loads its own chunk once its head has
// arrived; the chat route's first-load chunks hold none of it. Then the cost of using figures: a saved thread of 30
// and the largest stream, reported for the paired runs in the pull request.
const scriptName = (url) => new URL(url).pathname.split("/").pop();

function recorder(page) {
  const seen = [];
  page.on("response", async (response) => {
    const url = response.url();
    if (!/\/_next\/static\/chunks\/.*\.js$/.test(url)) return;
    const body = await response.body().catch(() => null);
    const sizes = await response.request().sizes().catch(() => null);
    seen.push({ file: scriptName(url), at: await page.evaluate(() => performance.now()).catch(() => Infinity), transferred: sizes ? sizes.responseBodySize + sizes.responseHeadersSize : 0, decoded: body?.length ?? 0 });
  });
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
    return seen;
  } finally {
    await context.close();
  }
}

export default async function figuresBytes({ page, origin, step }) {
  await page.addInitScript(instrument);
  const fresh = await coldScripts(page, origin, "/new", (cold) => cold.getByPlaceholder("Ask anything").waitFor({ timeout: 30_000 }));
  const freshFiles = new Set(fresh.map((script) => script.file));
  console.log(`MEASURE new chat: ${fresh.reduce((sum, script) => sum + script.transferred, 0)} bytes of script in ${fresh.length} files`);

  // The tool card's own code first, with no figure, so what a figure adds stands alone.
  await page.goto(`${origin}/new`);
  const seen = recorder(page);
  const oldUrl = await ask(page, origin, "[qa:fig-old] The original eight.");
  await page.goto(`${origin}/new`);
  await page.evaluate(() => { window.__figMarkers = ['"kind":"line"']; window.__fig.marks = {}; window.__fig.text = ""; });
  const before = seen.length;
  await send(page, "[qa:fig-line] One chart.");
  await page.locator(`${PART} ${FIGURE}[data-genui-state="ready"]`).first().waitFor({ timeout: 30_000 }).catch(() => {});
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout: 30_000 });
  const head = await page.evaluate(() => window.__fig.marks['"kind":"line"'] ?? null);
  const chartScripts = seen.slice(before).filter((script) => !freshFiles.has(script.file));
  step("a chart adds its own scripts", chartScripts.length > 0, JSON.stringify(chartScripts.map((script) => script.file)));
  step("the chart's scripts are asked for after the head, not before", head !== null && chartScripts.every((script) => script.at >= head), JSON.stringify({ head, at: chartScripts.map((script) => Math.round(script.at)) }));
  const chartFiles = new Set(chartScripts.map((script) => script.file));
  console.log(`MEASURE chart chunks: ${chartScripts.map((script) => `${script.file} ${script.transferred}/${script.decoded}`).join(", ")}`);

  const again = seen.length;
  await page.goto(`${origin}/new`);
  await send(page, "[qa:fig-line] The same chart again.");
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout: 30_000 });
  const repeat = seen.slice(again).filter((script) => chartFiles.has(script.file) && !freshFiles.has(script.file));
  step("a second chart in the same tab asks for no chart code again", repeat.length === 0, JSON.stringify(repeat.map((script) => script.file)));

  const partsAt = seen.length;
  await page.goto(`${origin}/new`);
  await send(page, "[qa:fig-parts] A budget.");
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout: 30_000 });
  const partsScripts = seen.slice(partsAt).filter((script) => !freshFiles.has(script.file) && !chartFiles.has(script.file));
  step("a parts figure adds its own chunk and reuses the chart's shared code", partsScripts.length >= 1, JSON.stringify(partsScripts.map((script) => script.file)));
  const figureFiles = new Set([...chartFiles, ...partsScripts.map((script) => script.file)]);
  console.log(`MEASURE parts chunks: ${partsScripts.map((script) => `${script.file} ${script.transferred}/${script.decoded}`).join(", ")}`);

  step("a new chat loads no figure code", [...figureFiles].every((file) => !freshFiles.has(file)), JSON.stringify([...figureFiles].filter((file) => freshFiles.has(file))));
  const saved = await coldScripts(page, origin, new URL(oldUrl).pathname, (cold) => cold.locator(PART).first().waitFor({ timeout: 30_000 }));
  step("a saved chat with no figure loads no figure code", saved.every((script) => !figureFiles.has(script.file)), JSON.stringify(saved.filter((script) => figureFiles.has(script.file)).map((script) => script.file)));

  // The build's own record of the chat route's first-load chunks holds none of the figure chunks.
  const stats = path.join(process.cwd(), ".next", "diagnostics", "route-bundle-stats.json");
  if (fs.existsSync(stats)) {
    const route = JSON.parse(fs.readFileSync(stats, "utf8")).find((entry) => entry.route === "/c/[id]");
    const firstLoad = new Set((route?.firstLoadChunkPaths ?? []).map((file) => path.basename(file)));
    step("the chat route's first-load chunks hold no figure chunk", firstLoad.size > 0 && [...figureFiles].every((file) => !firstLoad.has(file)), `${firstLoad.size} first-load chunks`);
  } else step("the chat route's first-load chunks hold no figure chunk", false, `no ${stats}; run npm run build first`);

  // A saved thread of 30 figures: time to the first figure, to the end, ten width steps, and frames while scrolling.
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
    const scroll = await thread.evaluate(async () => {
      const scroller = [...document.querySelectorAll("*")].find((node) => node.scrollHeight > node.clientHeight + 100 && /auto|scroll/.test(getComputedStyle(node).overflowY)) ?? document.scrollingElement;
      const frames = [];
      let last = performance.now();
      const started = last;
      for (let y = 0; y <= scroller.scrollHeight; y += 400) {
        scroller.scrollTop = y;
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
    console.log(`MEASURE saved thread of 30 figures: first figure ${firstFigure} ms, scroll to end ${scroll.toEnd} ms, frame median ${scroll.median} ms worst ${scroll.worst} ms, 10 width steps ${resize} ms`);
  } finally {
    await context.close();
  }

  // The largest stream: long tasks, frames and the time from the last byte to the drawing.
  await page.goto(`${origin}/new`);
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
