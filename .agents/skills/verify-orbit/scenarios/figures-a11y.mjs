import { eventually } from "../../../../src/lib/eventually.mjs";
import { audit } from "../figure-checks.mjs";
import { ask, drawAll, FIGURE, instrument, openNewChat, PART, send, setTheme, settled } from "../figure-kit.mjs";

// Names, text alternatives, keyboard paths, focus, cues beyond color, reduced motion, live regions and contrast for
// the built figures, on the gallery and the stress set, in both themes.
const DATA_CELLS = { line: 31 * 4, bar: 4 * 3, parts: 7 * 4 };
const MOVING = /transform|translate|scale|rotate|stroke-dashoffset/;

export default async function figuresA11y({ page, origin, step, shot }) {
  await page.addInitScript(instrument);
  await page.setViewportSize({ width: 1440, height: 900 });
  const gallery = await ask(page, origin, "[qa:fig-gallery] Every figure.");
  if (!(await page.locator(`${PART} ${FIGURE}`).count())) {
    step("the gallery draws its figures", false, '[data-figure="chart"] not found');
    return;
  }
  await settled(page);

  const named = await page.locator(`${PART} ${FIGURE}`).evaluateAll((nodes) => nodes.map((node) => {
    const by = node.getAttribute("aria-labelledby");
    return { figure: node.getAttribute("data-figure"), name: by ? document.getElementById(by)?.textContent ?? "" : node.getAttribute("aria-label") ?? "" };
  }));
  step("every figure is named by its title", named.length === 3 && named.every((entry) => entry.name.trim().length > 0), JSON.stringify(named));
  await ask(page, origin, "[qa:fig-untitled] Figures with no title.");
  await settled(page);
  const untitled = await page.locator(`${PART} ${FIGURE}`).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")));
  step("a figure with no title is named by its noun", JSON.stringify(untitled) === JSON.stringify(["Chart", "Chart", "Figure"]), JSON.stringify(untitled));

  await page.goto(gallery);
  await page.locator(`${PART} ${FIGURE}`).first().waitFor();
  await settled(page);
  const inImage = await page.locator(`${PART} [role="img"] button, ${PART} [role="img"] input, ${PART} [role="img"] [tabindex]`).count();
  step("no control sits inside an image", inImage === 0, `${inImage} controls inside [role=img]`);

  // Data: a table whose cells hold the figure's numbers. Escape and Close give focus back to Data.
  for (const [kind, cells] of Object.entries(DATA_CELLS)) {
    const figure = page.locator(`${PART} ${FIGURE}${kind === "parts" ? '[data-figure="parts"]' : `[data-chart="${kind}"]`}`).first();
    const data = figure.getByRole("button", { name: "Data", exact: true });
    await data.click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    const count = await dialog.locator("tbody td, tbody th").count();
    step(`${kind}: Data holds a cell for each value (${cells})`, count === cells, `${count} cells`);
    await dialog.getByRole("button", { name: "Close" }).click();
    await dialog.waitFor({ state: "detached" });
    const back = await page.evaluate(() => document.activeElement?.textContent?.trim());
    step(`${kind}: Close gives focus back to Data`, back === "Data", JSON.stringify(back));
  }

  // Keyboard: one tab stop into a drawing, arrows inside it, and one Tab leaves it.
  for (const kind of ["line", "bar", "parts"]) {
    const figure = page.locator(`${PART} ${FIGURE}${kind === "parts" ? '[data-figure="parts"]' : `[data-chart="${kind}"]`}`).first();
    const drawing = figure.locator("svg[data-fig-drawing]");
    await drawing.focus();
    await page.keyboard.press("ArrowRight");
    const live = await figure.evaluate((node) => (node.querySelector("[data-fig-tip], [data-fig-readout], [data-parts-readout]")?.textContent ?? "").trim().length > 0);
    await page.keyboard.press("Tab");
    const left = await drawing.evaluate((node) => !node.contains(document.activeElement) && document.activeElement !== node);
    step(`${kind}: an arrow key reads a mark and one Tab leaves the drawing`, live && left, JSON.stringify({ live, left }));
  }

  // Focus survives a resize across the layout steps.
  const bar = page.locator(`${PART} ${FIGURE}[data-chart="bar"]`).first();
  await bar.locator("svg[data-fig-drawing]").focus();
  await page.keyboard.press("ArrowRight");
  for (const width of [880, 400, 280]) {
    await page.setViewportSize({ width: width + 64, height: 900 });
    await settled(page);
  }
  const kept = await bar.evaluate((node) => node.querySelector("svg[data-fig-drawing]") === document.activeElement);
  step("a focused bar chart keeps focus through 880, 400 and 280", kept, "");
  await page.setViewportSize({ width: 1440, height: 900 });

  // Cues beyond color: each line has its own end label, the marked bar a hatch and an edge, each part its name.
  const cues = await page.locator(`${PART}`).first().evaluate((node) => ({
    endLabels: node.querySelectorAll("[data-end-label]").length,
    hatch: node.querySelectorAll("[data-bar][data-marked] [data-hatch]").length,
    edge: node.querySelectorAll("[data-bar][data-marked] [data-edge-mark]").length,
    parts: node.querySelectorAll("[data-part]").length,
  }));
  step("every hue has a second cue: labels, a hatch and an edge", cues.endLabels === 3 && cues.hatch === 1 && cues.edge === 1 && cues.parts === 7, JSON.stringify(cues));
  await page.addStyleTag({ content: "html { filter: grayscale(1) }" });
  await shot("gallery-grayscale");
  await page.addStyleTag({ content: "html { filter: none }" });

  // Live regions: the status line speaks politely; nothing is busy at rest.
  const live = await page.locator(`${PART}`).first().evaluate((node) => ({
    polite: [...node.querySelectorAll("[data-fig-status]")].every((status) => status.getAttribute("aria-live") === "polite"),
    statuses: node.querySelectorAll("[data-fig-status]").length,
    busy: node.querySelectorAll('[aria-busy="true"]').length,
  }));
  step("each figure's status line is polite, and nothing is busy at rest", live.polite && live.statuses === 3 && live.busy === 0, JSON.stringify(live));

  // Contrast and size, in both themes, on the gallery and the stress set.
  for (const theme of ["dark", "light"]) {
    await setTheme(page, origin, theme);
    for (const tag of ["fig-gallery", "fig-stress"]) {
      await ask(page, origin, `[qa:${tag}] Audit.`);
      await drawAll(page);
      const result = await page.evaluate(audit);
      step(`${tag} ${theme}: every resting text is 12 px or more and at AA contrast`, result.small.length === 0 && result.low.length === 0 && !result.overflow, JSON.stringify(result).slice(0, 300));
    }
  }
  await setTheme(page, origin, "dark");

  // Reduced motion: nothing travels and nothing runs past 100 ms, at load and after each interaction.
  const reduced = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  await reduced.addCookies(await page.context().cookies(origin));
  const calm = await reduced.newPage();
  try {
    await calm.goto(gallery);
    await calm.locator(`${PART} ${FIGURE}`).first().waitFor();
    // The figures' own motion; the composer and the thread's controls around them are not this slice's.
    const animations = () => calm.evaluate((moving) => document.getAnimations().filter((animation) => animation.effect?.target?.closest?.('[data-tool-name="render_ui"]')).map((animation) => {
      const effect = animation.effect;
      const frames = effect?.getKeyframes?.() ?? [];
      const props = [...new Set(frames.flatMap((frame) => Object.keys(frame)).concat(animation.transitionProperty ? [animation.transitionProperty] : []))].filter((key) => !["offset", "easing", "composite", "computedOffset"].includes(key));
      return { props, duration: Number(effect?.getTiming().duration) || 0, moving: props.some((key) => new RegExp(moving).test(key)) };
    }).filter((entry) => entry.moving || entry.duration > 100), MOVING.source);
    const atLoad = await animations();
    step("reduced motion: nothing moves or runs past 100 ms when the figures draw in", atLoad.length === 0, JSON.stringify(atLoad).slice(0, 300));
    const bars = calm.locator(`${PART} ${FIGURE}[data-chart="bar"] [data-mark]`);
    await bars.nth(1).hover();
    await calm.locator(`${PART} ${FIGURE}[data-figure="parts"] [data-mark]`).first().hover();
    await calm.locator(`${PART} ${FIGURE}[data-chart="line"]`).getByRole("radio", { name: "Log" }).click();
    const afterInteraction = await animations();
    step("reduced motion: nothing moves or runs past 100 ms after hover and Log", afterInteraction.length === 0, JSON.stringify(afterInteraction).slice(0, 300));
  } finally {
    await reduced.close();
  }

  // Arrow keys on a line chart are spoken: the active year and its values reach a live region.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    // How many change listeners the page puts on the reduced-motion query, to see whether a hover adds one each time.
    window.__motionListeners = 0;
    const add = MediaQueryList.prototype.addEventListener;
    MediaQueryList.prototype.addEventListener = function (type, ...rest) {
      if (type === "change" && /prefers-reduced-motion/.test(this.media)) window.__motionListeners += 1;
      return add.call(this, type, ...rest);
    };
  });
  await ask(page, origin, "[qa:fig-line] Compound interest.");
  await settled(page);
  {
    const plot = page.locator(`${PART} ${FIGURE}[data-chart="line"] svg[data-fig-drawing]`).first();
    const box = await plot.boundingBox();
    await page.mouse.move(box.x + 40, box.y + box.height / 2);
    const before = await page.evaluate(() => window.__motionListeners);
    for (let n = 1; n <= 12; n++) await page.mouse.move(box.x + 40 + n * 30, box.y + box.height / 2);
    const added = (await page.evaluate(() => window.__motionListeners)) - before;
    step("moving over a line chart adds no listener on the reduced-motion query", added === 0, `${added} listeners added in 12 moves`);
  }
  const spokenLine = page.locator(`${PART} ${FIGURE}[data-chart="line"]`).first();
  // One Tab from the control before the plot lands on it: the point it opens on is spoken, not only the points after it.
  const regionsOf = () => spokenLine.evaluate((node) => [...node.querySelectorAll('[aria-live="polite"], [role="status"]')].map((region) => region.textContent.replace(/\s+/g, " ").trim()).filter(Boolean));
  await page.mouse.move(0, 0);
  await spokenLine.getByRole("radio", { name: "Linear" }).focus();
  await page.keyboard.press("Tab");
  const landed = await spokenLine.evaluate((node) => document.activeElement === node.querySelector("svg[data-fig-drawing]"));
  const opening = landed ? await eventually(regionsOf, (texts) => texts.some((text) => /Year 30/.test(text)), { timeoutMs: 3_000, what: "a live region naming year 30" }).catch(() => []) : [];
  step("Tab onto a line chart's plot speaks the point it opens on", landed && opening.some((text) => /Year 30/.test(text) && /\$/.test(text)), JSON.stringify({ landed, opening }));
  await spokenLine.locator("svg[data-fig-drawing]").focus();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  const spoken = await eventually(() => spokenLine.evaluate((node) => [...node.querySelectorAll('[aria-live="polite"], [role="status"]')].map((region) => region.textContent.replace(/\s+/g, " ").trim()).filter(Boolean)), (texts) => texts.some((text) => /Year 29/.test(text)), { timeoutMs: 3_000, what: "a live region naming year 29" }).catch(() => []);
  step("arrow keys on a line chart put the year and its values in a live region", spoken.some((text) => /Year 29/.test(text) && /\$/.test(text)), JSON.stringify(spoken));
  await page.keyboard.press("Escape");

  // In forced colors a part's name inside the bar stays a different color from its part.
  await ask(page, origin, "[qa:fig-parts] Monthly budget.");
  await settled(page);
  await page.emulateMedia({ forcedColors: "active" });
  const forced = await page.locator(`${PART} ${FIGURE}[data-figure="parts"]`).first().evaluate((node) => [...node.querySelectorAll("[data-part]")]
    .filter((part) => part.querySelector(".fig-part-name"))
    .map((part) => ({ name: getComputedStyle(part.querySelector(".fig-part-name")).fill, part: getComputedStyle(part.querySelector(".fig-part-block")).fill })));
  await page.emulateMedia({ forcedColors: "none" });
  step("in forced colors a part's name stays a different color from its part", forced.length > 0 && forced.every((pair) => pair.name !== pair.part), JSON.stringify(forced.slice(0, 3)));

  // Reduced motion turned on in the middle of a draw-in ends it at once and shows the end labels.
  await openNewChat(page, origin);
  await page.evaluate(() => {
    window.__traceStarted = false;
    document.addEventListener("animationstart", (event) => {
      if (event.target instanceof Element && event.target.matches("[data-series]")) window.__traceStarted = true;
    }, true);
  });
  await send(page, "[qa:fig-line] Draw it.");
  await eventually(() => page.evaluate(() => window.__traceStarted), Boolean, { timeoutMs: 30_000, what: "the draw-in to start" });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const stilled = await eventually(() => page.locator(`${PART} ${FIGURE}[data-chart="line"]`).first().evaluate((node) => ({
    running: node.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running").length,
    labels: [...node.querySelectorAll(".fig-end-label")].every((label) => label.classList.contains("shown")),
  })), (state) => state.running === 0 && state.labels, { timeoutMs: 250, what: "the draw-in to end" }).then(() => null, (error) => String(error.message ?? error).slice(0, 200));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  step("reduced motion turned on mid-draw ends the draw-in and shows the end labels at once", stilled === null, stilled ?? "");
}
