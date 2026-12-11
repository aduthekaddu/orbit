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
import { sourceFiles } from "./source-files.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = path.join(REPO, ".agents/skills/verify-orbit/data/prototype-figures.json");
const FIGURES = ["line", "bar", "parts", "states", "flow", "steps", "sequence", "quiz", "cards", "compare", "timeline", "plot"];
// The two graph diagrams whose node positions the layout gate holds the app's layout to, at 880 px of drawing.
const LAYOUT_WIDTH = 880;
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
  // Steps draws in HTML: its smallest text is a cell's index. The quiz, the deck and the comparison draw in HTML too:
  // their smallest text is the smallest of every element in the body that shows text of its own.
  const shows = (el) => [...el.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim()) && cs(el).display !== "none" && cs(el).visibility !== "hidden" && !el.closest('[aria-hidden="true"]') && box(el).width > 1 && box(el).height > 1;
  const texts = svg ? [...svg.querySelectorAll("text")].filter((t) => t.textContent.trim() && cs(t).display !== "none" && cs(t).visibility !== "hidden") : id === "steps" ? [...fig.querySelectorAll(".st-i")] : [...body.querySelectorAll("*")].filter(shows);
  const wide = fig.querySelector(".wide");
  const firstAction = fig.querySelector(".fig-actions .text-btn");
  const out = {
    figureWidth: box(fig).width,
    drawingWidth: box(wide ?? svg ?? body).width,
    figure: { background: cs(fig).backgroundColor, border: cs(fig).borderTopWidth, shadow: cs(fig).boxShadow },
    title: { fontSize: parseFloat(cs(title).fontSize), fontWeight: Number(cs(title).fontWeight), color: cs(title).color, text: title.textContent },
    caption: { fontSize: parseFloat(cs(caption).fontSize), color: cs(caption).color, text: caption.textContent },
    headRow: Math.round(box(head).height * 2) / 2,
    gapTitle: Math.round((box(body).top - box(head).bottom) * 2) / 2,
    // A figure with no caption, action or status line has no foot to measure from.
    gapCaption: cs(foot).display === "none" ? null : Math.round((box(foot).top - box(body).bottom) * 2) / 2,
    actions: [...fig.querySelectorAll(".fig-actions .text-btn")].map((b) => (b.querySelector(".when-idle") ?? b).textContent.trim()),
    actionsRestOpacity: firstAction ? Number(cs(firstAction).opacity) : null,
    svgHeight: svg ? box(svg).height : 0,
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
  const ms = (text) => (text.endsWith("ms") ? parseFloat(text) : parseFloat(text) * 1000);
  const token = (name) => ms(getComputedStyle(document.documentElement).getPropertyValue(name).trim());
  if (id === "states") {
    const nodes = [...svg.querySelectorAll(".sm-node")];
    const boxes = nodes.map((g) => g.querySelector(".box"));
    const side = svg.querySelector(".sm-edge.side .line"), main = svg.querySelector(".sm-edge.main .line");
    Object.assign(out, {
      states: nodes.length,
      names: nodes.map((g) => g.querySelector(".label").textContent),
      kinds: nodes.map((g) => ["active", "exit", "done"].find((kind) => g.classList.contains(`k-${kind}`))),
      stateHeight: Math.round((Number(boxes[0].getAttribute("height")) + 1) * 2) / 2,
      nameSize: parseFloat(cs(nodes[0].querySelector(".label")).fontSize),
      nameWeight: Number(cs(nodes[0].querySelector(".label")).fontWeight),
      radius: Number(boxes[0].getAttribute("rx")),
      finals: svg.querySelectorAll(".sm-node .outer").length,
      arrows: svg.querySelectorAll(".sm-edge .head").length,
      sideStroke: parseFloat(cs(side).strokeWidth),
      mainStroke: parseFloat(cs(main).strokeWidth),
      events: [...svg.querySelectorAll(".sm-edge .elabel")].map((t) => t.textContent),
      eventSize: parseFloat(cs(svg.querySelector(".sm-edge .elabel")).fontSize),
      // The main path is on one row when every main-path state shares its top.
      mode: new Set([...svg.querySelectorAll(".sm-edge.main")].flatMap((g) => [g.dataset.from, g.dataset.to]).map((sid) => svg.querySelector(`.sm-node[data-id="${sid}"] .box`).getAttribute("y"))).size === 1 ? "row" : "column",
    });
  }
  if (id === "flow") {
    const nodes = [...svg.querySelectorAll(".flow-node")];
    Object.assign(out, {
      nodes: nodes.length,
      names: nodes.map((g) => [...g.querySelectorAll(".nlabel tspan")].map((t) => t.textContent).join(" ")),
      lanes: svg.querySelectorAll(".lane").length,
      laneNames: [...svg.querySelectorAll(".lane-label")].map((t) => t.textContent),
      stacks: svg.querySelectorAll(".flow-node .box.back").length,
      counts: [...svg.querySelectorAll(".flow-node .ncount")].map((t) => t.textContent),
      icons: svg.querySelectorAll(".flow-node .nico").length,
      arrows: svg.querySelectorAll(".flow-edge .head").length,
      edgeStroke: parseFloat(cs(svg.querySelector(".flow-edge .line")).strokeWidth),
      nameSize: parseFloat(cs(svg.querySelector(".flow-node .nlabel")).fontSize),
      radius: Number(svg.querySelector(".flow-node .box").getAttribute("rx")),
      trace: fig.querySelector(".flow-trace")?.textContent.trim() ?? null,
      traceMs: token("--dur-trace-request"),
    });
  }
  if (id === "steps") {
    const cells = [...fig.querySelectorAll(".st-cell")];
    Object.assign(out, {
      cells: cells.length,
      values: cells.map((c) => c.querySelector(".st-v").textContent),
      cellHeight: box(cells[0]).height,
      valueSize: parseFloat(cs(cells[0].querySelector(".st-v")).fontSize),
      pointers: [...fig.querySelectorAll(".st-ptr")].filter((p) => Number(cs(p).opacity) > 0.5).map((p) => p.querySelector(".st-lbl").textContent),
      out: cells.filter((c) => c.classList.contains("out")).length,
      say: fig.querySelector(".st-say").textContent,
      count: fig.querySelector(".st-count").textContent.replace(/\s+/g, " ").trim(),
      segments: fig.querySelectorAll(".st-prog > button").length,
      controls: [...fig.querySelectorAll(".st-controls .fig-btn")].map((b) => b.textContent.trim()),
      autoplayMs: token("--dur-autoplay-step"),
      glideMs: parseFloat(cs(fig.querySelector(".st-ptr")).transitionDuration.split(",")[0]) * 1000,
    });
  }
  if (id === "sequence") {
    const heads = [...svg.querySelectorAll(".sq-head")];
    const ys = [...svg.querySelectorAll(".sq-label")].map((t) => Number(t.getAttribute("y")));
    const svgLeft = box(svg).left, svgWidth = box(svg).width;
    Object.assign(out, {
      actors: heads.length,
      names: [...svg.querySelectorAll(".sq-name")].map((t) => t.textContent),
      headHeight: Number(heads[0].getAttribute("height")),
      // Each lifeline's distance from its own side of the drawing.
      lifelines: [...svg.querySelectorAll(".sq-life")].map((l, i, all) => {
        const x = box(l).left + box(l).width / 2 - svgLeft;
        return Math.round((i < all.length / 2 ? x : svgWidth - x) * 2) / 2;
      }),
      messages: svg.querySelectorAll(".sq-msg").length,
      messageGap: ys.length > 1 ? ys[1] - ys[0] : 0,
      labels: [...svg.querySelectorAll(".sq-label")].map((t) => t.textContent),
      shownChips: [...svg.querySelectorAll(".sq-chip")].filter((c) => Number(cs(c).opacity) > 0.5).map((c) => c.querySelector("text").textContent),
      say: fig.querySelector(".sq-say").textContent,
      count: fig.querySelector(".st-count").textContent.trim(),
      controls: [...fig.querySelectorAll(".sq-controls .fig-btn")].map((b) => b.textContent.trim()),
      arrowMs: token("--dur-5"),
    });
  }
  if (id === "quiz") {
    const rows = [...fig.querySelectorAll(".qz-stage .qz-opt")];
    Object.assign(out, {
      prompt: fig.querySelector(".qz-stage .qz-q").textContent,
      promptSize: parseFloat(cs(fig.querySelector(".qz-stage .qz-q")).fontSize),
      rows: rows.length,
      rowHeights: rows.map((row) => Math.round(box(row).height * 2) / 2),
      letters: rows.map((row) => row.querySelector(".kbd").textContent),
      choices: rows.map((row) => row.querySelector(".qz-text").textContent),
      optionSize: parseFloat(cs(rows[0]).fontSize),
      count: fig.querySelector(".qz-count").textContent.replace(/\s+/g, " ").trim(),
      segments: fig.querySelectorAll(".qz-bar > span").length,
      // Next waits unseen, its place kept, until there is an answer.
      nextShown: cs(fig.querySelector(".qz-next")).visibility !== "hidden",
    });
  }
  if (id === "cards") {
    const deck = fig.querySelector(".fc-deck");
    const top = fig.querySelector('.fc-card[data-slot="0"]');
    Object.assign(out, {
      deckHeight: box(deck).height,
      deckWidth: box(deck).width,
      label: top.querySelector(".fc-front .fc-label").textContent,
      word: top.querySelector(".fc-word").textContent,
      wordSize: parseFloat(cs(top.querySelector(".fc-word")).fontSize),
      behind: [...fig.querySelectorAll(".fc-card")].filter((card) => card !== top && !card.classList.contains("empty") && Number(cs(card).opacity) > 0).map((card) => Math.round(Number(cs(card).opacity) * 100) / 100),
      buttons: [...fig.querySelectorAll(".fc-ctrl .fig-btn")].map((b) => b.textContent.trim()),
      count: fig.querySelector(".fc-count").textContent.replace(/\s+/g, " ").trim(),
      piles: [...fig.querySelectorAll(".fc-pile")].map((pile) => pile.textContent.replace(/\s+/g, " ").trim()),
      segments: fig.querySelectorAll(".fc-bar > span").length,
    });
  }
  if (id === "compare") {
    const table = fig.querySelector(".cmp-table");
    const cellRoom = (td) => box(td).width - parseFloat(cs(td).paddingLeft) - parseFloat(cs(td).paddingRight);
    const cellText = (td) => {
      const clone = td.querySelector(".cmp-cell").cloneNode(true);
      clone.style.cssText = "position:absolute;white-space:nowrap;width:max-content";
      td.appendChild(clone);
      const width = box(clone).width;
      clone.remove();
      return width;
    };
    const bodyRows = [...table.querySelectorAll("tbody tr")];
    const scroller = fig.querySelector(".cmp-scroll");
    Object.assign(out, {
      verdict: fig.querySelector(".cmp-verdict").textContent.replace(/\s+/g, " ").trim(),
      tag: fig.querySelector(".cmp-tag").textContent.trim(),
      options: [...table.querySelectorAll("thead th .cmp-name")].map((t) => t.textContent),
      criteria: bodyRows.map((row) => row.querySelector("th").textContent),
      rowHeights: bodyRows.map((row) => Math.round(box(row).height * 2) / 2),
      // The width each cell's text may use, and how full the fullest cell of each row is (its text on one line, over that
      // width): a row wraps past 1. A browser's text is a few percent wider or narrower than another's, so figure-parity
      // holds a row's height only away from 1.
      cellWidths: [...bodyRows[0].querySelectorAll("td")].map((td) => Math.round(cellRoom(td) * 2) / 2),
      rowFill: bodyRows.map((row) => Math.round(Math.max(...[...row.querySelectorAll("td")].map((td) => cellText(td) / cellRoom(td))) * 1000) / 1000),
      criterionWidth: Math.round(box(table.querySelector("tbody th")).width * 2) / 2,
      winners: [...table.querySelectorAll("td.win")].map((td) => td.textContent.replace(/^Best: /, "").trim()),
      winWeight: Number(cs(table.querySelector("td.win")).fontWeight),
      checks: table.querySelectorAll("td.win .ico").length,
      recFill: cs(table.querySelector("td.rec")).backgroundColor,
      scrolls: scroller.scrollWidth > scroller.clientWidth + 1,
    });
  }
  if (id === "timeline") {
    const axis = svg.querySelector(".tl-line");
    const across = axis.getAttribute("y1") === axis.getAttribute("y2");
    const axisY = Number(axis.getAttribute("y1"));
    const events = [...svg.querySelectorAll(".tl-ev")];
    Object.assign(out, {
      mode: across ? "across" : "down",
      events: events.length,
      titles: events.map((g) => g.querySelector(".tl-title").textContent),
      dates: events.map((g) => g.querySelector(".tl-date").textContent),
      sides: across ? events.map((g) => (Number(g.querySelector(".tl-title").getAttribute("y")) < axisY ? "up" : "down")) : [],
      shapes: events.map((g) => (g.querySelector(".tl-mark").classList.contains("ring") ? "ring" : g.querySelector(".tl-mark").tagName === "circle" ? "circle" : "diamond")),
      titleSize: parseFloat(cs(svg.querySelector(".tl-title")).fontSize),
      years: [...svg.querySelectorAll(".tl-ticks text")].map((t) => t.textContent),
    });
  }
  if (id === "plot") {
    const curves = [...svg.querySelectorAll(".pl-curve")];
    Object.assign(out, {
      curves: curves.length,
      // One move and 360 lines: 361 points per curve.
      points: curves.map((p) => (p.getAttribute("d").match(/[ML]/g) ?? []).length),
      strokes: curves.map((p) => ({ width: parseFloat(cs(p).strokeWidth), cap: cs(p).strokeLinecap })),
      labels: [...svg.querySelectorAll(".pl-flabel")].map((t) => t.textContent),
      xTicks: [...svg.querySelectorAll("text.tick")].filter((t) => t.getAttribute("text-anchor") === "middle").map((t) => t.textContent),
      yTicks: [...svg.querySelectorAll("text.tick")].filter((t) => t.getAttribute("text-anchor") === "end").map((t) => t.textContent),
      slider: [...fig.querySelectorAll(".pl-slider")].map((label) => ({ name: label.querySelector(".pl-name").textContent, value: label.querySelector(".pl-val").textContent, min: label.querySelector("input").min, max: label.querySelector("input").max, step: label.querySelector("input").step })),
      equation: fig.querySelector(".pl-eq").textContent.replace(/\s+/g, " ").trim(),
      reset: fig.querySelector(".pl-reset").textContent.trim(),
    });
  }
  return out;
}

// Runs in the page: where the two graph diagrams put each node at 880 px of drawing, and how wide each text the
// layout measures is in the prototype's face, so the layout gate can run the app's layout on the same widths.
function layoutOf() {
  const canvas = document.createElement("canvas").getContext("2d");
  const widths = [];
  const width = (text, size, weight) => {
    canvas.font = `${weight} ${size}px "Schibsted Grotesk"`;
    const measured = canvas.measureText(text).width;
    if (!widths.some((w) => w.text === text && w.size === size && w.weight === weight)) widths.push({ text, size, weight, width: measured });
  };
  const rect = (el) => ({ x: Number(el.getAttribute("x")) - 0.5, y: Number(el.getAttribute("y")) - 0.5, w: Number(el.getAttribute("width")) + 1, h: Number(el.getAttribute("height")) + 1 });
  const sm = document.querySelector("#states svg.sm-svg");
  const states = [...sm.querySelectorAll(".sm-node")].map((g) => ({ id: g.dataset.id, ...rect(g.querySelector(".box")) }));
  for (const g of sm.querySelectorAll(".sm-node")) width(g.querySelector(".label").textContent, 13, 550);
  const labels = [...sm.querySelectorAll(".sm-edge")].map((g) => {
    const t = g.querySelector(".elabel");
    width(t.textContent, 12, 450);
    return { from: g.dataset.from, to: g.dataset.to, x: Number(t.getAttribute("x")), y: Number(t.getAttribute("y")), anchor: t.getAttribute("text-anchor") };
  });
  const fl = document.querySelector("#flow svg.flow-svg");
  const nodes = [...fl.querySelectorAll(".flow-node")].map((g) => {
    for (const t of g.querySelectorAll(".nlabel tspan")) width(t.textContent, 12.5, 550);
    return { id: g.dataset.id, ...rect(g.querySelector(".box:not(.back)")) };
  });
  const spec = JSON.parse(document.querySelector('#flow script[type="application/json"]').textContent);
  for (const n of spec.nodes) {
    width(n.label, 12.5, 550);
    for (const word of n.label.split(" ")) width(word, 12.5, 550);
    const words = n.label.split(" "), mid = Math.ceil(words.length / 2);
    width(words.slice(0, mid).join(" "), 12.5, 550);
    width(words.slice(mid).join(" "), 12.5, 550);
    if (n.count > 1) width(`×${n.count}`, 12, 500);
  }
  const lanes = [...fl.querySelectorAll(".lane")].map((r) => rect(r));
  return {
    width: sm.getBoundingClientRect().width,
    flowWidth: fl.getBoundingClientRect().width,
    states: { nodes: states, labels },
    flow: { nodes, lanes },
    widths,
  };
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
  if (id === "states") {
    const faded = [...fig.querySelectorAll(".sm-node.faded")];
    return { picked: fig.querySelector(".sm-node.sel .label")?.textContent ?? null, faded: faded.map((g) => Number(cs(g).opacity)), fadedNames: faded.map((g) => g.querySelector(".label").textContent), status: fig.querySelector(".fig-status").textContent.replace(/\s+/g, " ").trim() };
  }
  if (id === "flow") {
    const dimmed = [...fig.querySelectorAll(".flow-node")].filter((g) => !g.classList.contains("on") && !g.classList.contains("near"));
    return { on: [...fig.querySelectorAll(".flow-node.on .nlabel tspan")].map((t) => t.textContent).join(" "), dimmed: dimmed.map((g) => Number(cs(g).opacity)), status: fig.querySelector(".fig-status").textContent.replace(/\s+/g, " ").trim() };
  }
  if (id === "steps") {
    const cells = [...fig.querySelectorAll(".st-cell")];
    return { count: fig.querySelector(".st-count").textContent.replace(/\s+/g, " ").trim(), found: cells.findIndex((c) => c.classList.contains("found")), out: cells.filter((c) => c.classList.contains("out")).length, say: fig.querySelector(".st-say").textContent };
  }
  if (id === "sequence") return { count: fig.querySelector(".st-count").textContent.trim(), say: fig.querySelector(".sq-say").textContent, now: [...fig.querySelectorAll(".sq-msg.now .sq-label")].map((t) => t.textContent) };
  if (id === "quiz") {
    const rows = [...fig.querySelectorAll(".qz-stage .qz-opt")];
    return {
      rest: rows.filter((row) => row.classList.contains("rest")).map((row) => Number(cs(row).opacity)),
      marks: rows.map((row) => row.querySelector(".qz-mark-in")?.textContent.trim() ?? null),
      why: fig.querySelector(".qz-why").textContent,
      next: cs(fig.querySelector(".qz-next")).visibility !== "hidden" ? fig.querySelector(".qz-next").textContent.trim() : null,
      strip: [...fig.querySelectorAll(".qz-bar > span")].map((seg) => seg.className || "rest"),
    };
  }
  if (id === "cards") {
    const top = fig.querySelector('.fc-card[data-slot="0"]');
    return { flipped: top.classList.contains("flipped"), label: top.querySelector(".fc-back .fc-label").textContent, meaning: top.querySelector(".fc-meaning").textContent, example: top.querySelector(".fc-example")?.textContent ?? null };
  }
  if (id === "timeline") {
    const on = fig.querySelector(".tl-ev.on");
    return { on: on?.querySelector(".tl-title").textContent ?? null, others: [...fig.querySelectorAll(".tl-ev:not(.on)")].map((g) => Number(cs(g).opacity)), status: fig.querySelector(".fig-status").textContent.replace(/\s+/g, " ").trim() };
  }
  if (id === "plot") return { tip: fig.querySelector(".pl-tip").textContent.replace(/\s+/g, " ").trim(), dots: [...fig.querySelectorAll(".pl-dot")].length };
  return {};
}

// How the caller puts each figure under the hand: a hover for the charts, a pick or a key for the rest.
async function handle(page, id) {
  if (id === "states") {
    await page.locator('#states .sm-node[data-id="delivered"]').click();
    return;
  }
  if (id === "steps") {
    await page.locator("#steps .st-stage").focus();
    await page.keyboard.press("End");
    return;
  }
  if (id === "sequence") {
    await page.locator("#sequence .sq-controls .fig-btn").first().click();
    return;
  }
  // The quiz: a wrong pick (C), so the chosen row, the right row and the rest all show.
  if (id === "quiz") {
    await page.locator("#quiz .qz-stage .qz-opt").nth(2).click();
    return;
  }
  if (id === "cards") {
    await page.locator("#cards .fc-deck").click();
    return;
  }
  // The timeline and the plot by key: the second event, and the plot's last x.
  if (id === "timeline" || id === "plot") {
    await page.locator(`#${id} svg.fig-svg`).focus();
    await page.keyboard.press(id === "timeline" ? "ArrowRight" : "End");
    return;
  }
  const svg = page.locator(id === "flow" ? '#flow .flow-node[data-id="app"]' : `#${id} svg.plot, #${id} svg.fig-svg`).first();
  const box = await svg.boundingBox();
  if (id === "flow") await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  else await page.mouse.move(box.x + box.width * (id === "bar" ? 0.6 : id === "parts" ? 0.2 : 0.5), box.y + (id === "parts" ? 20 : box.height * 0.5));
}

// Puts a figure back at rest after `handle`.
async function release(page, id) {
  if (id === "states") await page.locator('#states .sm-node[data-id="delivered"]').click();
  else if (id === "steps") await page.keyboard.press("Home");
  else if (id === "sequence") await page.locator("#sequence .sq-controls .fig-btn").nth(1).click();
  else if (id === "cards") await page.locator("#cards .fc-deck").click();
  else if (id === "timeline" || id === "plot") await page.keyboard.press("Escape");
  await page.mouse.move(0, 0);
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
      // A figure hides its marks until it first enters the viewport (its `pre` class): read it once it has drawn in.
      await page.waitForFunction((id) => !document.querySelector(`#${id} .pre, #${id} .st-pre`), id);
      await page.waitForFunction((id) => document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity).length === 0, id);
      result[id] = await page.evaluate(measure, id);
      // A comparison has nothing under the hand: its winners and verdict show at rest.
      if (!view.touch && id !== "compare") {
        await handle(page, id);
        await page.waitForFunction(() => document.getAnimations().filter((a) => a.playState === "running").length === 0);
        result[id].hover = await page.evaluate(hovered, id);
        await release(page, id);
      }
    }
    if (view.name === "1440-dark") {
      await page.addStyleTag({ content: `.gallery { width: ${LAYOUT_WIDTH}px !important; --fig-bleed: 0px !important; }` });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      result.layout = await page.evaluate(layoutOf);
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
        return { trace: ms(v("--dur-6")), stagger: ms(v("--stagger-trace")), morph: ms(v("--dur-5")), barStagger: ms(v("--stagger")), traceRequest: ms(v("--dur-trace-request")), autoplayStep: ms(v("--dur-autoplay-step")) };
      });
      // The card's flip and the quiz's press, with motion on: their duration and curve.
      result.lessonMotion = await mp.evaluate(() => {
        const inner = document.querySelector('#cards .fc-card[data-slot="0"] .fc-inner');
        const option = document.querySelector("#quiz .qz-stage .qz-opt");
        const ms = (text) => (text.endsWith("ms") ? parseFloat(text) : parseFloat(text) * 1000);
        const transition = (el, property) => {
          const style = getComputedStyle(el);
          const properties = style.transitionProperty.split(",").map((p) => p.trim());
          const i = Math.max(0, properties.indexOf(property));
          return { durationMs: ms(style.transitionDuration.split(",")[i].trim()), easing: style.transitionTimingFunction.split(/,(?![^(]*\))/)[i].trim() };
        };
        return { flip: transition(inner, "transform"), press: transition(option, "scale") };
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

const files = sourceFiles(read);
fs.writeFileSync(OUT, `${JSON.stringify({ prototype: path.basename(root), source: { files }, views }, null, 2)}\n`);
console.log(`wrote ${path.relative(REPO, OUT)}: ${Object.keys(views).length} views, ${files.length} files read`);
