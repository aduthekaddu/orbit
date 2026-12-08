import { eventually } from "../../../../src/lib/eventually.mjs";
import { ask, drawAll, FIGURE, instrument, openNewChat, PART, send, settled } from "../figure-kit.mjs";

// Every hover, focus, tap and key path the prototype's line chart, bar chart and parts figure have.
export default async function figuresCharts({ page, origin, step, shot }) {
  await page.addInitScript(instrument);
  await page.setViewportSize({ width: 1440, height: 900 });

  // Line: the crosshair snaps to a row; the tooltip lists the values; keys walk the rows; an end label mutes a line.
  await ask(page, origin, "[qa:fig-line] Compound interest.");
  const line = page.locator(`${PART} ${FIGURE}[data-chart="line"]`).first();
  if (!(await line.count())) {
    step("the line chart draws", false, '[data-figure="chart"] not found');
    return;
  }
  await settled(page);
  const svg = line.locator("svg[data-fig-drawing]");
  const area = await svg.boundingBox();
  await page.mouse.move(area.x + area.width * 0.5, area.y + area.height * 0.4);
  const hover = await line.evaluate((node) => ({
    tip: [node.querySelector("[data-tip-year]")?.textContent ?? "", ...[...node.querySelectorAll("[data-tip-row]")].map((row) => [...row.children].map((cell) => cell.textContent).join(" ").trim())],
    tipTransition: getComputedStyle(node.querySelector("[data-fig-tip]") ?? node).transitionDuration,
    row: node.querySelector("[data-crosshair]")?.getAttribute("data-row") ?? null,
  }));
  step("hovering the line chart shows a tooltip with the year and three values", JSON.stringify(hover.tip) === JSON.stringify(["Year 15", "$41,772 10%", "$27,590 7%", "$18,009 4%"]), JSON.stringify(hover.tip));
  // In this fixture row n is year n, so the crosshair's row and the tooltip's year agree only when it snapped.
  step("the crosshair snaps to a row", hover.row !== null && `Year ${hover.row}` === hover.tip[0], JSON.stringify({ row: hover.row, year: hover.tip[0] }));
  step("the tooltip moves with no transition", hover.tipTransition === "0s", hover.tipTransition);
  await shot("line-hover");
  await page.mouse.move(0, 0);

  await svg.focus();
  await page.keyboard.press("Home");
  const home = await line.locator("[data-fig-tip]").innerText();
  await page.keyboard.press("End");
  const end = await line.locator("[data-fig-tip]").innerText();
  await page.keyboard.press("Escape");
  const cleared = await line.locator("[data-fig-tip]").evaluate((node) => getComputedStyle(node).visibility);
  step("Home and End go to the first and last year, Escape clears", /Year 0/.test(home) && /Year 30/.test(end) && cleared === "hidden", JSON.stringify({ home, end, cleared }));

  const tenPercent = line.getByRole("button", { name: /^10%/ });
  await tenPercent.click();
  await settled(page);
  const muted = await line.evaluate((node) => ({
    pressed: node.querySelector('[data-end-label][aria-pressed="false"]')?.textContent ?? null,
    strokes: [...node.querySelectorAll("path[data-series]")].map((path) => getComputedStyle(path).opacity),
  }));
  step("a click on an end label mutes its line", muted.pressed?.startsWith("10%") && muted.strokes.includes("0.16"), JSON.stringify(muted));
  await tenPercent.click();

  const log = line.getByRole("radio", { name: "Log" });
  await log.click();
  await settled(page);
  const logState = await line.evaluate((node) => ({
    checked: node.querySelector('[role="radio"][aria-checked="true"]')?.textContent,
    ticks: [...node.querySelectorAll('[data-scale="log"] text')].map((text) => text.textContent),
    visible: node.querySelector('[data-scale="log"]') ? getComputedStyle(node.querySelector('[data-scale="log"]')).opacity : null,
  }));
  step("Log switches the scale and shows its own ticks", logState.checked === "Log" && logState.visible === "1" && logState.ticks.includes("$100K"), JSON.stringify(logState));
  await shot("line-log");
  await line.getByRole("radio", { name: "Linear" }).click();

  // Bar: hover dims the others to 40% and the head says the change from the bar before.
  await ask(page, origin, "[qa:fig-bar] Quarterly sales.");
  const bar = page.locator(`${PART} ${FIGURE}[data-chart="bar"]`).first();
  await settled(page);
  const barSvg = bar.locator("svg[data-fig-drawing]");
  const marks = bar.locator("[data-mark]");
  const q3 = await marks.nth(2).boundingBox();
  await page.mouse.move(q3.x + q3.width / 2, q3.y + q3.height / 2);
  await settled(page);
  const barHover = await bar.evaluate((node) => ({
    readout: node.querySelector("[data-fig-readout]")?.textContent?.replace(/\s+/g, " ").trim() ?? "",
    opacity: [...node.querySelectorAll("[data-bar]")].map((group) => getComputedStyle(group).opacity),
  }));
  step("hovering Q3 names its change from Q2", barHover.readout === "Q3 −$37,000 (−27%) from Q2", JSON.stringify(barHover.readout));
  step("the other bars dim to 0.4", JSON.stringify(barHover.opacity) === JSON.stringify(["0.4", "0.4", "1", "0.4"]), JSON.stringify(barHover.opacity));
  await shot("bar-hover");
  await page.mouse.move(0, 0);
  await barSvg.focus();
  const readout = async () => (await bar.locator("[data-fig-readout]").innerText()).replace(/\s+/g, " ").trim();
  await page.keyboard.press("ArrowRight");
  const second = await readout();
  await page.keyboard.press("Home");
  const first = await readout();
  await page.keyboard.press("End");
  const last = await readout();
  await page.keyboard.press("Escape");
  const rest = await readout();
  step("arrow keys read each bar's change from the one before", second === "Q2 +$15,000 (+13%) from Q1", JSON.stringify(second));
  step("Home reads the first bar's own value, End the last bar's change, Escape clears", first === "Q1 $120,000" && last === "Q4 +$62,000 (+63%) from Q3" && rest === "", JSON.stringify({ first, last, rest }));
  const note = await bar.evaluate((node) => [...node.querySelectorAll("[data-note] tspan")].map((t) => t.textContent));
  step("the Q3 note splits into its head and body", JSON.stringify(note) === JSON.stringify(["Lowest quarter", "27% below Q2"]), JSON.stringify(note));

  // Copy image: the hatched bar keeps its pattern fill and stroke in the exported drawing, and no URL leaves the page.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await page.evaluate(() => {
    const own = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
    window.__exported = [];
    Object.defineProperty(HTMLImageElement.prototype, "src", {
      configurable: true,
      get() { return own.get.call(this); },
      set(value) {
        if (String(value).startsWith("data:image/svg+xml")) window.__exported.push(decodeURIComponent(String(value).split(",").slice(1).join(",")));
        own.set.call(this, value);
      },
    });
  });
  await bar.hover();
  await bar.getByRole("button", { name: "Copy image" }).click();
  const exported = await eventually(() => page.evaluate(() => window.__exported.at(-1) ?? null), (value) => value !== null, { timeoutMs: 10_000, what: "an exported drawing" }).catch(() => null);
  const ids = exported ? [...exported.matchAll(/<pattern[^>]* id="([^"]+)"/g)].map((match) => match[1]) : [];
  const hatchStyle = exported && ids.length === 1 ? await page.evaluate(({ svg, id }) => new DOMParser().parseFromString(svg, "image/svg+xml").querySelector(`[fill="url(#${id})"]`)?.getAttribute("style") ?? "", { svg: exported, id: ids[0] }) : "";
  step("the exported hatched bar keeps its pattern fill and its stroke", ids.length === 1 && hatchStyle.includes(`fill:url(#${ids[0]})`) && /stroke:/.test(hatchStyle), JSON.stringify({ ids, hatchStyle }));
  const bare = exported?.replace(' xmlns="http://www.w3.org/2000/svg"', "") ?? "";
  step("the exported drawing holds no URL but the pattern and the embedded font", exported !== null && !/https?:|url\((?!#|data:font\/woff2)/.test(bare), JSON.stringify(bare.match(/.{0,30}(https?:|url\((?!#|data:font\/woff2)).{0,60}/)?.[0]));

  // Parts: hover lifts a part 2 px and dims the rest; Amount and Share switch the numbers.
  await ask(page, origin, "[qa:fig-parts] Monthly budget.");
  const parts = page.locator(`${PART} ${FIGURE}[data-figure="parts"]`).first();
  await settled(page);
  const rent = await parts.locator("[data-mark]").first().boundingBox();
  await page.mouse.move(rent.x + 20, rent.y + rent.height / 2);
  await settled(page);
  const partsHover = await parts.evaluate((node) => ({
    readout: [...node.querySelectorAll("[data-parts-readout] > *")].map((part) => part.textContent.replace(/\s+/g, " ").trim()).join(" "),
    lift: getComputedStyle(node.querySelector("[data-part].is-on, [data-part][data-on]") ?? node).translate,
    others: [...node.querySelectorAll("[data-part]")].slice(1).map((group) => getComputedStyle(group).opacity),
  }));
  step("hovering Rent names its share", /^37% Rent · \$1,200 of \$3,200$/.test(partsHover.readout), JSON.stringify(partsHover.readout));
  step("the hovered part lifts 2 px and the rest dim", partsHover.lift === "0px -2px" && partsHover.others.every((value) => value === "0.45"), JSON.stringify(partsHover));
  await shot("parts-hover");
  await page.mouse.move(0, 0);
  await parts.getByRole("radio", { name: "Share" }).click();
  const shares = await parts.evaluate((node) => [...node.querySelectorAll("[data-part-value]")].map((text) => text.textContent).filter(Boolean));
  step("Share shows each part as a whole percent", shares.includes("37%") && shares.every((text) => /%$/.test(text)), JSON.stringify(shares));

  // Parts narrow: every part named in a 40 px row under the bar, no leader lines.
  await page.setViewportSize({ width: 375, height: 812 });
  await settled(page);
  const narrow = await parts.evaluate((node) => ({
    rows: [...node.querySelectorAll("[data-parts-row]")].map((row) => Math.round(row.getBoundingClientRect().height)),
    leaders: [...node.querySelectorAll("[data-leader]")].filter((lead) => getComputedStyle(lead).display !== "none").length,
  }));
  step("narrow Parts lists every part in a 40 px row with no leader lines", narrow.rows.length === 7 && narrow.rows.every((height) => height === 40) && narrow.leaders === 0, JSON.stringify(narrow));
  await shot("parts-375");

  // A pointer that clicks a row and leaves it must not leave a pick nobody can see: the next click on that row selects
  // it. The row keeps the focus its click gave it.
  const mouseRow = parts.locator("[data-parts-row]").first();
  const mouseOn = () => parts.evaluate((node) => node.querySelectorAll("[data-parts-row][data-on]").length);
  await mouseRow.click();
  await page.mouse.move(0, 0);
  await eventually(mouseOn, (on) => on === 0, { timeoutMs: 3_000, what: "the row's highlight gone after the pointer left" }).catch(() => {});
  await mouseRow.click();
  const clicked = await mouseOn();
  step("a click on a narrow Parts row after the pointer left it selects it", clicked === 1, `${clicked} rows on`);
  await page.mouse.move(0, 0);

  // A tap on a row in a touch browser selects its part and keeps it; a second tap clears it. The browser focuses the
  // row before its click, as touch browsers do.
  const touch = await page.context().browser().newContext({ viewport: { width: 375, height: 812 }, hasTouch: true, storageState: await page.context().storageState() });
  try {
    const phone = await touch.newPage();
    await ask(phone, origin, "[qa:fig-parts] Monthly budget.");
    await settled(phone);
    const listed = phone.locator(`${PART} ${FIGURE}[data-figure="parts"]`).first();
    const row = listed.locator("[data-parts-row]").first();
    const readOf = () => listed.evaluate((node) => ({ on: node.querySelectorAll("[data-parts-row][data-on]").length, readout: node.querySelector("[data-parts-readout]")?.textContent?.replace(/\s+/g, " ").trim() ?? "" }));
    await row.tap();
    const tapped = await readOf();
    step("a tap on a narrow Parts row selects its part and keeps it", tapped.on === 1 && /Rent/.test(tapped.readout), JSON.stringify(tapped));
    await row.tap();
    const again = await readOf();
    step("a second tap on the same row clears it", again.on === 0, JSON.stringify(again));
  } finally {
    await touch.close();
  }

  // A long unbroken first cell: its column stays narrower than the table's box and wraps, and never covers the columns
  // that scroll under it.
  await page.setViewportSize({ width: 375, height: 812 });
  await ask(page, origin, "[qa:fig-table-sticky] A wide table.");
  const sticky = await page.locator(`${PART} [data-genui-table]`).first().evaluate(async (node) => {
    const scroller = [...node.querySelectorAll("*")].find((element) => /(auto|scroll)/.test(getComputedStyle(element).overflowX));
    const first = node.querySelector("tbody tr th");
    if (!scroller || !first) return null;
    const width = first.getBoundingClientRect().width;
    const box = scroller.getBoundingClientRect().width;
    scroller.scrollLeft = scroller.scrollWidth;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const last = node.querySelector("tbody tr td:last-child");
    const rect = last.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return { width: Math.round(width), box: Math.round(box), covered: !(hit === last || last.contains(hit)) };
  });
  step("a long first cell keeps its column to at most 60% of the table's box", sticky !== null && sticky.width <= sticky.box * 0.6, JSON.stringify(sticky));
  step("scrolled to its end, the table's last column is not covered by the first", sticky !== null && !sticky.covered, JSON.stringify(sticky));

  // 320 px wide: 24 bars stay inside their bands with no negative hit area, and a line's tooltip at its first point stays
  // on screen with long series names.
  await page.setViewportSize({ width: 320, height: 800 });
  await ask(page, origin, "[qa:fig-stress] Every stress figure.");
  // Each figure mounts its drawing near the viewport: bring each one into view, then wait until all have drawn.
  await drawAll(page);
  const bars = await page.evaluate((selector) => {
    const figure = [...document.querySelectorAll(selector)].find((node) => node.querySelectorAll("[data-bar]").length === 24);
    if (!figure) return null;
    const columns = [...figure.querySelectorAll("[data-bar] .fig-bar-col")].map((path) => path.getBoundingClientRect()).map((rect) => [rect.left, rect.right]);
    const overlaps = columns.slice(1).filter(([left], index) => left < columns[index][1] - 0.5).length;
    const hits = [...figure.querySelectorAll("[data-hit]")].map((rect) => Number(rect.getAttribute("width")));
    return { overlaps, negative: hits.filter((width) => width < 0).length, widths: columns.slice(0, 3).map(([left, right]) => Math.round(right - left)) };
  }, `${PART} ${FIGURE}[data-chart="bar"]`);
  step("24 bars at 320 px stay inside their bands, with no negative hit area", bars !== null && bars.overlaps === 0 && bars.negative === 0, JSON.stringify(bars));
  // End labels are cut to fit; the label's accessible name holds the whole series name. A chart draws only once it is
  // near the view, and the pass above can leave one in a long card undrawn, so the chart is found by the title its frame
  // always shows and brought into view before its drawing is read.
  const long = page.locator(`${PART} ${FIGURE}[data-chart="line"]`).filter({ has: page.getByRole("heading", { name: /^A title of eighty characters/ }) }).first();
  await long.scrollIntoViewIfNeeded();
  const labelled = await long.locator('[data-end-label][aria-label^="First series with a"]').first().waitFor({ state: "attached", timeout: 15_000 }).then(() => true, () => false);
  step("a line chart's cut end label keeps the whole series name as its accessible name", labelled, "no end label named for the first series");
  let tip = null;
  if (labelled) {
    await long.locator("svg[data-fig-drawing]").focus();
    await page.keyboard.press("Home");
    tip = await long.locator("[data-fig-tip]").boundingBox();
    await page.keyboard.press("Escape");
  }
  step("the tooltip at the first point of a narrow line chart stays on screen", tip !== null && tip.x >= 0 && tip.x + tip.width <= 320, JSON.stringify(tip));

  // The draw-in traces each line once, and the end labels show when it ends, even while the hand moves over the chart.
  await page.setViewportSize({ width: 1440, height: 900 });
  await openNewChat(page, origin);
  await page.evaluate(() => {
    window.__trace = { starts: 0, first: null, shown: null };
    document.addEventListener("animationstart", (event) => {
      if (!(event.target instanceof Element) || !event.target.matches("[data-series]")) return;
      window.__trace.starts += 1;
      window.__trace.first ??= performance.now();
    }, true);
    new MutationObserver(() => {
      if (window.__trace.shown === null && document.querySelector(".fig-end-label.shown")) window.__trace.shown = performance.now();
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
  });
  // A chart with no scales field, so nothing it reads is the same object from one render to the next.
  await send(page, "[qa:fig-line-one-scale] Trace it.");
  const traced = page.locator(`${PART} ${FIGURE}[data-chart="line"] svg[data-fig-drawing]`).first();
  await traced.waitFor({ timeout: 30_000 });
  const area2 = await traced.boundingBox();
  const moving = Date.now();
  for (let move = 0; Date.now() - moving < 2_500; move++) {
    await page.mouse.move(area2.x + area2.width * (0.2 + 0.03 * (move % 20)), area2.y + area2.height * 0.5);
    if (await page.evaluate(() => window.__trace.shown !== null)) break;
  }
  await page.mouse.move(0, 0);
  const trace = await eventually(() => page.evaluate(() => window.__trace), (value) => value.shown !== null, { timeoutMs: 5_000, what: "the end labels" }).catch(() => page.evaluate(() => window.__trace));
  const late = trace.shown === null || trace.first === null ? Infinity : trace.shown - trace.first;
  step("each line traces once while the hand moves over it", trace.starts === 3, JSON.stringify(trace));
  step("the end labels show when the trace ends, not when the hand stops", late <= 1_000, `${Math.round(late)} ms after the trace began`);
}
