import { ask, FIGURE, instrument, PART, settled } from "../figure-kit.mjs";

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
}
