#!/usr/bin/env node
// Reads the numbers the app's figures must match from the figures prototype and writes them, with the SHA-256 of every
// prototype file the browser read, to .agents/skills/verify-orbit/data/prototype-figures.json. The figure-parity
// browse scenario draws the same specs in the app and compares with this file.
//
//   node scripts/parity/extract-figures.mjs /home/ubuntu/orbit-redesign/proto
//
// It serves the prototype folder (figures/ imports ../core/) on a free loopback port and opens figures/figures.html
// at 1440 by 900 and 375 by 812 (touch), in the dark and light themes, with motion reduced so every figure is drawn
// at once. Lengths are px, durations ms, colors the browser's computed text.
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = path.join(REPO, ".agents/skills/verify-orbit/data/prototype-figures.json");
const FIGURES = ["line", "bar", "parts"];
const VIEWS = [
  { name: "1440-dark", width: 1440, height: 900, theme: "dark", touch: false },
  { name: "1440-light", width: 1440, height: 900, theme: "light", touch: false },
  { name: "375-dark", width: 375, height: 812, theme: "dark", touch: true },
  { name: "375-light", width: 375, height: 812, theme: "light", touch: true },
];
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json" };

const protoDir = process.argv[2];
if (!protoDir) {
  console.error("usage: node scripts/parity/extract-figures.mjs <prototype-dir>");
  process.exit(2);
}
const root = path.resolve(protoDir);
const read = new Map();

const server = http.createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!file.startsWith(root + path.sep)) {
    res.writeHead(404).end();
    return;
  }
  // Read, then answer: a check before the read could see a file that is gone or changed when it is read.
  let body;
  try {
    body = fs.readFileSync(file);
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "EISDIR" && error.code !== "ENOTDIR") throw error;
    res.writeHead(404).end();
    return;
  }
  read.set(path.relative(root, file), createHash("sha256").update(body).digest("hex"));
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" }).end(body);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}/figures/figures.html`;

// Runs in the page: what a figure section draws at rest, in numbers.
function measure(id) {
  const sec = document.getElementById(id);
  const fig = sec.querySelector(".figure");
  const box = (el) => el.getBoundingClientRect();
  const cs = (el) => getComputedStyle(el);
  const head = fig.querySelector(".fig-head"), body = fig.querySelector(".fig-body"), foot = fig.querySelector(".fig-foot");
  const title = fig.querySelector(".fig-title"), caption = fig.querySelector(".fig-caption");
  const svg = fig.querySelector("svg.plot, svg.fig-svg");
  const texts = [...svg.querySelectorAll("text")].filter((t) => t.textContent.trim() && cs(t).display !== "none" && cs(t).visibility !== "hidden");
  const wide = fig.querySelector(".wide");
  const out = {
    figureWidth: box(fig).width,
    drawingWidth: box(wide ?? svg).width,
    figure: { background: cs(fig).backgroundColor, border: cs(fig).borderTopWidth, shadow: cs(fig).boxShadow },
    title: { fontSize: parseFloat(cs(title).fontSize), fontWeight: Number(cs(title).fontWeight), color: cs(title).color, text: title.textContent },
    caption: { fontSize: parseFloat(cs(caption).fontSize), color: cs(caption).color, text: caption.textContent },
    gapTitle: Math.round((box(body).top - box(head).bottom) * 2) / 2,
    gapCaption: Math.round((box(foot).top - box(body).bottom) * 2) / 2,
    actions: [...fig.querySelectorAll(".fig-actions .text-btn")].map((b) => (b.querySelector(".when-idle") ?? b).textContent.trim()),
    actionsRestOpacity: Number(cs(fig.querySelector(".fig-actions .text-btn")).opacity),
    svgHeight: box(svg).height,
    minDrawingText: Math.min(...texts.map((t) => parseFloat(cs(t).fontSize))),
  };
  if (id === "line") {
    const series = [...svg.querySelectorAll("path.series")];
    const grid = [...svg.querySelectorAll('.grid g[data-scale="linear"] line')];
    const ys = grid.map((l) => Number(l.getAttribute("y1")));
    Object.assign(out, {
      plotHeight: Math.max(...ys) - Math.min(...ys),
      series: series.map((p) => ({ stroke: cs(p).stroke, width: parseFloat(cs(p).strokeWidth), cap: cs(p).strokeLinecap })),
      gridLines: grid.length,
      tickFontSize: parseFloat(cs(svg.querySelector(".tick")).fontSize),
      tickNumeric: cs(svg.querySelector(".tick")).fontVariantNumeric,
      xTicks: [...svg.querySelectorAll(".xaxis text")].map((t) => t.textContent),
      endLabels: [...fig.querySelectorAll(".end-label")].map((b) => b.textContent.replace(/\s+/g, " ").trim()),
      morphMs: parseFloat(cs(series[0]).transitionDuration.split(",")[0]) * 1000,
      tipTransitionMs: parseFloat(cs(fig.querySelector(".plot-tip")).transitionDuration) * 1000,
    });
  }
  if (id === "bar") {
    const cols = [...svg.querySelectorAll(".bar .col")];
    const band = svg.querySelector(".bar .hit");
    out.bars = cols.length;
    out.barFill = cs(cols[1]).fill;
    out.barToBand = Math.round((box(cols[0]).width / box(band).width) * 100) / 100;
    out.barRadius = Number(/A([\d.]+),/.exec(cols[0].getAttribute("d"))?.[1] ?? 0);
    out.values = [...svg.querySelectorAll(".bar .val")].map((t) => t.textContent);
    out.mean = { dash: cs(svg.querySelector(".mean-line")).strokeDasharray, value: svg.querySelector(".mean-val").textContent, name: svg.querySelector(".mean-name").textContent };
    out.marked = { hatch: !!svg.querySelector(".marked .col-hatch"), edge: !!svg.querySelector(".marked .col-edge"), note: [...svg.querySelectorAll(".note-text tspan")].map((t) => t.textContent) };
  }
  if (id === "parts") {
    const segs = [...svg.querySelectorAll(".seg")];
    out.segments = segs.map((g) => g.querySelector(".in-name").textContent);
    out.inside = segs.filter((g) => cs(g.querySelector(".in-name")).display !== "none").map((g) => g.querySelector(".in-name").textContent);
    out.leaders = [...svg.querySelectorAll(".lead")].filter((g) => cs(g).display !== "none").map((g) => g.querySelector(".lead-name").textContent);
    out.readout = fig.querySelector(".pr-big").textContent;
    out.toggle = [...fig.querySelectorAll(".seg button, .fig-tools button")].map((b) => b.textContent.trim()).filter(Boolean);
    out.listRows = [...fig.querySelectorAll(".pl-row")].filter((r) => cs(r).display !== "none" && box(r).height > 0).map((r) => box(r).height);
  }
  return out;
}

// Runs in the page: the state under the hand, after the caller hovered a mark.
function hovered(id) {
  const fig = document.getElementById(id).querySelector(".figure");
  const cs = (el) => getComputedStyle(el);
  if (id === "bar") {
    const bars = [...fig.querySelectorAll(".bar")];
    return { dimmed: bars.filter((b) => b.classList.contains("dim")).map((b) => Number(cs(b).opacity)), readout: fig.querySelector(".fig-readout").textContent.replace(/\s+/g, " ").trim() };
  }
  if (id === "parts") {
    const segs = [...fig.querySelectorAll("svg .seg")];
    const on = segs.find((g) => g.classList.contains("on"));
    return { lift: cs(on).translate, others: segs.filter((g) => g !== on).map((g) => Number(cs(g).opacity)), readout: fig.querySelector(".pr-big").textContent };
  }
  if (id === "line") return { tip: fig.querySelector(".plot-tip").textContent.replace(/\s+/g, " ").trim() };
  return {};
}

const browser = await chromium.launch();
const views = {};
try {
  for (const view of VIEWS) {
    const context = await browser.newContext({ viewport: { width: view.width, height: view.height }, reducedMotion: "reduce", hasTouch: view.touch, isMobile: view.touch });
    const page = await context.newPage();
    await page.goto(`${base}?theme=${view.theme}`);
    await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
    await page.evaluate(() => document.fonts.ready);
    const result = {};
    for (const id of FIGURES) {
      await page.locator(`#${id} .figure`).scrollIntoViewIfNeeded();
      await page.waitForFunction((id) => document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity).length === 0, id);
      result[id] = await page.evaluate(measure, id);
      if (!view.touch) {
        const svg = page.locator(`#${id} svg.plot, #${id} svg.fig-svg`).first();
        const box = await svg.boundingBox();
        await page.mouse.move(box.x + box.width * (id === "bar" ? 0.6 : id === "parts" ? 0.2 : 0.5), box.y + (id === "parts" ? 20 : box.height * 0.5));
        await page.waitForFunction(() => document.getAnimations().filter((a) => a.playState === "running").length === 0);
        result[id].hover = await page.evaluate(hovered, id);
        await page.mouse.move(0, 0);
      }
    }
    // the motion tokens the figures read, unreduced
    if (view.name === "1440-dark") {
      const motion = await browser.newContext({ viewport: { width: view.width, height: view.height } });
      const mp = await motion.newPage();
      await mp.goto(`${base}?theme=dark`);
      await mp.waitForFunction(() => document.documentElement.dataset.ready === "1");
      result.motion = await mp.evaluate(() => {
        const v = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
        const ms = (text) => (text.endsWith("ms") ? parseFloat(text) : parseFloat(text) * 1000);
        return { trace: ms(v("--dur-6")), stagger: ms(v("--stagger-trace")), morph: ms(v("--dur-5")), barStagger: ms(v("--stagger")) };
      });
      await motion.close();
    }
    views[view.name] = result;
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
}

const files = Object.fromEntries([...read].sort(([a], [b]) => a.localeCompare(b)));
fs.writeFileSync(OUT, `${JSON.stringify({ prototype: path.basename(root), files, views }, null, 2)}\n`);
console.log(`wrote ${path.relative(REPO, OUT)}: ${Object.keys(views).length} views, ${Object.keys(files).length} files read`);
