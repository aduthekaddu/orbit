import fs from "node:fs";
import path from "node:path";
import { ask, FIGURE, PART, setTheme, settled } from "../figure-kit.mjs";

// The app's figures beside the prototype's own numbers (data/prototype-figures.json, written by
// scripts/parity/extract-figures.mjs). Sizes within 0.5 px, durations within 5 ms, text and counts exact.
// Two differences are decided, not drift: in Light, series strokes use the 3:1 edge values; Parts shares are whole
// percents that add to 100 (largest remainder), so Rent reads 37%, not 37.5%.
const PROTO = JSON.parse(fs.readFileSync(path.join(process.cwd(), ".agents/skills/verify-orbit/data/prototype-figures.json"), "utf8"));
const LIGHT_EDGES = ["rgb(42, 120, 214)", "rgb(211, 94, 47)", "rgb(23, 149, 104)"];
const TAGS = { line: "[qa:fig-line] Compound interest.", bar: "[qa:fig-bar] Quarterly sales.", parts: "[qa:fig-parts] Monthly budget." };

function measure(kind) {
  const fig = document.querySelector(`[data-tool-name="render_ui"] [data-figure]`);
  const cs = (el) => getComputedStyle(el);
  const box = (el) => el.getBoundingClientRect();
  const head = fig.querySelector("[data-fig-head]"), body = fig.querySelector("[data-fig-body]"), foot = fig.querySelector("[data-fig-foot]");
  const title = fig.querySelector("[data-fig-title]"), caption = fig.querySelector("[data-fig-caption]");
  const svg = fig.querySelector("svg[data-fig-drawing]");
  const texts = [...svg.querySelectorAll("text")].filter((t) => t.textContent.trim() && cs(t).display !== "none" && cs(t).visibility !== "hidden");
  const wide = fig.querySelector("[data-fig-wide]");
  const out = {
    figureWidth: box(fig).width,
    drawingWidth: box(wide ?? svg).width,
    figure: { background: cs(fig).backgroundColor, border: cs(fig).borderTopWidth, shadow: cs(fig).boxShadow },
    title: { fontSize: parseFloat(cs(title).fontSize), fontWeight: Number(cs(title).fontWeight), color: cs(title).color, text: title.textContent },
    caption: { fontSize: parseFloat(cs(caption).fontSize), color: cs(caption).color, text: caption.textContent },
    gapTitle: Math.round((box(body).top - box(head).bottom) * 2) / 2,
    gapCaption: Math.round((box(foot).top - box(body).bottom) * 2) / 2,
    actions: [...fig.querySelectorAll("[data-fig-actions] button")].map((b) => b.textContent.trim()),
    actionsRestOpacity: Number(cs(fig.querySelector("[data-fig-actions] button")).opacity),
    svgHeight: box(svg).height,
    minDrawingText: Math.min(...texts.map((t) => parseFloat(cs(t).fontSize))),
  };
  if (kind === "line") {
    const series = [...svg.querySelectorAll("path[data-series]")];
    const grid = [...svg.querySelectorAll('[data-scale="linear"] line')];
    const ys = grid.map((l) => Number(l.getAttribute("y1")));
    Object.assign(out, {
      plotHeight: Math.max(...ys) - Math.min(...ys),
      series: series.map((p) => ({ stroke: cs(p).stroke, width: parseFloat(cs(p).strokeWidth), cap: cs(p).strokeLinecap })),
      gridLines: grid.length,
      tickFontSize: parseFloat(cs(svg.querySelector("[data-tick]")).fontSize),
      tickNumeric: cs(svg.querySelector("[data-tick]")).fontVariantNumeric,
      xTicks: [...svg.querySelectorAll("[data-x-axis] text")].map((t) => t.textContent),
      endLabels: [...fig.querySelectorAll("[data-end-label]")].map((b) => b.textContent.replace(/\s+/g, " ").trim()),
      morphMs: parseFloat(cs(series[0]).transitionDuration.split(",")[0]) * 1000,
      tipTransitionMs: parseFloat(cs(fig.querySelector("[data-fig-tip]")).transitionDuration) * 1000,
    });
  }
  if (kind === "bar") {
    const cols = [...svg.querySelectorAll("[data-bar] [data-mark]")];
    const band = svg.querySelector("[data-bar] [data-hit]");
    out.bars = cols.length;
    out.barFill = cs(cols[1]).fill;
    out.barToBand = Math.round((box(cols[0]).width / box(band).width) * 100) / 100;
    out.barRadius = Number(/A([\d.]+),/.exec(cols[0].getAttribute("d"))?.[1] ?? 0);
    out.values = [...svg.querySelectorAll("[data-bar] [data-value]")].map((t) => t.textContent);
    out.mean = { dash: cs(svg.querySelector("[data-mean-line]")).strokeDasharray, value: svg.querySelector("[data-mean-value]").textContent, name: svg.querySelector("[data-mean-name]").textContent };
    out.marked = { hatch: !!svg.querySelector("[data-marked] [data-hatch]"), edge: !!svg.querySelector("[data-marked] [data-edge-mark]"), note: [...svg.querySelectorAll("[data-note] tspan")].map((t) => t.textContent) };
  }
  if (kind === "parts") {
    const segs = [...svg.querySelectorAll("[data-part]")];
    out.segments = segs.map((g) => g.getAttribute("data-label"));
    out.inside = segs.filter((g) => g.querySelector("[data-inside-name]") && cs(g.querySelector("[data-inside-name]")).display !== "none").map((g) => g.getAttribute("data-label"));
    out.leaders = [...svg.querySelectorAll("[data-leader]")].filter((g) => cs(g).display !== "none").map((g) => g.getAttribute("data-label"));
    out.readout = fig.querySelector("[data-parts-readout] [data-big]")?.textContent;
    out.toggle = [...fig.querySelectorAll('[data-fig-tools] [role="radio"]')].map((b) => b.textContent.trim());
    out.listRows = [...fig.querySelectorAll("[data-parts-row]")].filter((r) => cs(r).display !== "none" && box(r).height > 0).map((r) => box(r).height);
  }
  return out;
}

function hovered(kind) {
  const fig = document.querySelector(`[data-tool-name="render_ui"] [data-figure]`);
  const cs = (el) => getComputedStyle(el);
  if (kind === "bar") return { dimmed: [...fig.querySelectorAll("[data-bar]")].filter((b) => b.hasAttribute("data-dim")).map((b) => Number(cs(b).opacity)), readout: fig.querySelector("[data-fig-readout]").textContent.replace(/\s+/g, " ").trim() };
  if (kind === "parts") {
    const segs = [...fig.querySelectorAll("[data-part]")];
    const on = segs.find((g) => g.hasAttribute("data-on"));
    return { lift: on ? cs(on).translate : null, others: segs.filter((g) => g !== on).map((g) => Number(cs(g).opacity)), readout: fig.querySelector("[data-parts-readout] [data-big]").textContent };
  }
  // The same reading as scripts/parity/extract-figures.mjs: runs of white space as one space.
  return { tip: fig.querySelector("[data-fig-tip]")?.textContent.replace(/\s+/g, " ").trim() ?? "" };
}

function compare(step, label, app, proto, keyPath = []) {
  if (proto === null || typeof proto !== "object" || Array.isArray(proto)) {
    const name = `${label} ${keyPath.join(".")}`;
    if (typeof proto === "number" && typeof app === "number") {
      const tolerance = /Ms$|ms$/.test(keyPath.at(-1) ?? "") ? 5 : 0.5;
      step(name, Math.abs(app - proto) <= tolerance, `app ${app}, prototype ${proto}`);
    } else step(name, JSON.stringify(app) === JSON.stringify(proto), `app ${JSON.stringify(app)}, prototype ${JSON.stringify(proto)}`);
    return;
  }
  for (const key of Object.keys(proto)) compare(step, label, app?.[key], proto[key], [...keyPath, key]);
}

export default async function figureParity({ page, origin, step, shot }) {
  const urls = {};
  for (const [kind, prompt] of Object.entries(TAGS)) urls[kind] = await ask(page, origin, prompt);
  for (const [name, view] of Object.entries(PROTO.views)) {
    const [width, theme] = name.split("-");
    const touch = Number(width) <= 720;
    await setTheme(page, origin, theme);
    const context = await page.context().browser().newContext({ viewport: { width: Number(width), height: touch ? 812 : 900 }, reducedMotion: "reduce", hasTouch: touch, isMobile: touch });
    await context.addCookies(await page.context().cookies(origin));
    try {
      const app = await context.newPage();
      for (const kind of ["line", "bar", "parts"]) {
        await app.goto(urls[kind]);
        const found = await app.locator(`${PART} ${FIGURE}`).first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
        if (!found) {
          step(`${name} ${kind}: the figure draws`, false, `no ${kind} figure in the app`);
          continue;
        }
        await settled(app);
        const measured = await app.evaluate(measure, kind);
        const expected = structuredClone(view[kind]);
        delete expected.hover;
        if (theme === "light" && kind === "line") expected.series = expected.series.map((series, i) => ({ ...series, stroke: LIGHT_EDGES[i] }));
        compare(step, `${name} ${kind}`, measured, expected);
        await app.locator(`${PART} ${FIGURE}`).first().screenshot({ path: path.join(process.cwd(), ".verify/evidence/figure-parity", `${kind}-rest-${name}.png`) }).catch(() => {});
        if (!touch && view[kind].hover) {
          const svg = await app.locator(`${PART} svg[data-fig-drawing]`).first().boundingBox();
          await app.mouse.move(svg.x + svg.width * (kind === "bar" ? 0.6 : kind === "parts" ? 0.2 : 0.5), svg.y + (kind === "parts" ? 20 : svg.height * 0.5));
          await settled(app);
          const hover = await app.evaluate(hovered, kind);
          const expectedHover = structuredClone(view[kind].hover);
          if (kind === "parts") expectedHover.readout = "37%";
          compare(step, `${name} ${kind} hover`, hover, expectedHover);
          await app.mouse.move(0, 0);
        }
      }
    } finally {
      await context.close();
    }
  }
  await setTheme(page, origin, "dark");
  // The motion tokens the figures read, with motion not reduced.
  await page.goto(urls.line);
  const motion = await page.evaluate(() => {
    const v = (token) => getComputedStyle(document.documentElement).getPropertyValue(token).trim();
    const ms = (text) => (text.endsWith("ms") ? parseFloat(text) : parseFloat(text) * 1000);
    return { trace: ms(v("--dur-6")), stagger: ms(v("--stagger-trace")), morph: ms(v("--dur-5")), barStagger: ms(v("--stagger")) };
  });
  compare(step, "motion tokens", motion, PROTO.views["1440-dark"].motion);
  await shot("parity-last");
}
