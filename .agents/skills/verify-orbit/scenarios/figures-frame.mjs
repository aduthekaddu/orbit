import { eventually } from "../../../../src/lib/eventually.mjs";
import { ask, chatIdOf, FIGURE, instrument, openNewChat, PART, send, settled, shareChat, stopSharing } from "../figure-kit.mjs";

// The frame every figure sits in: title, drawing, one caption line and quiet actions, no card. A refused spec is one
// quiet line. Reload and share keep the figure. Dialogs give focus back. Copy image puts the drawing on the clipboard.
const REFUSED = {
  "fig-invalid": /Could not draw this chart\. y 'revenue' is not a column/,
  "fig-proto": /Could not draw this view\..*constructor/,
  // The AI SDK's own JSON reader refuses a __proto__ key before Orbit sees the call; either refusal is one quiet line.
  "fig-proto-child": /Could not draw this view\..*(__proto__|not valid JSON)/,
  "fig-diamond": /Could not draw this view\..*deeper than 8/,
  "fig-diamond-wide": /Could not draw this view\..*[Mm]ore than the 500 a view can draw/,
  "fig-huge-text": /Could not draw this chart\..*100,000 characters/,
  "fig-big-over": /Could not draw this chart\..*500 rows/,
  "fig-unused-loop": /Could not draw this view\..*ancestor of its own child/,
};

export default async function figuresFrame({ page, origin, step, shot }) {
  await page.addInitScript(instrument);
  await page.setViewportSize({ width: 1440, height: 900 });

  // [qa:fig-line]: one figure with a title, a caption and its actions, and nothing around it.
  const lineUrl = await ask(page, origin, "[qa:fig-line] Show me compound interest.");
  const figure = page.locator(PART).locator(FIGURE).first();
  const found = await figure.count();
  if (!found) {
    const text = (await page.locator(PART).first().innerText()).replace(/\s+/g, " ").slice(0, 120);
    step('[data-figure="chart"] draws for [qa:fig-line]', false, `[data-figure="chart"] not found; the reply shows ${JSON.stringify(text)}`);
    return;
  }
  await settled(page);
  const frame = await figure.evaluate((node) => {
    const cs = getComputedStyle(node);
    const title = node.querySelector("[data-fig-title]");
    const caption = node.querySelector("[data-fig-caption]");
    return {
      kind: node.getAttribute("data-figure"), chart: node.getAttribute("data-chart"), labelled: node.getAttribute("aria-labelledby"),
      titleId: title?.id, title: title?.textContent, caption: caption?.textContent,
      surface: [cs.backgroundColor, cs.borderTopWidth, cs.boxShadow], actions: [...node.querySelectorAll("[data-fig-actions] button")].map((b) => b.textContent.trim()),
    };
  });
  step("[qa:fig-line] draws a line chart figure", frame.kind === "chart" && frame.chart === "line", JSON.stringify(frame));
  step("the figure is labelled by its title", frame.title === "Balance over 30 years" && frame.labelled === frame.titleId, JSON.stringify(frame));
  step("the caption line holds the model's caption", frame.caption === "10,000 dollars, interest added once a year · Source: computed", JSON.stringify(frame.caption));
  step("the figure has no background, border or shadow", frame.surface[0] === "rgba(0, 0, 0, 0)" && frame.surface[1] === "0px" && frame.surface[2] === "none", JSON.stringify(frame.surface));
  step("the actions are Expand, Data and Copy image", JSON.stringify(frame.actions) === JSON.stringify(["Expand", "Data", "Copy image"]), JSON.stringify(frame.actions));
  await shot("line-1440-dark");

  // Data shows a table of every row; Escape gives focus back to Data.
  const data = figure.getByRole("button", { name: "Data", exact: true });
  await data.click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  const rows = await dialog.locator("tbody tr").count();
  step("Data shows a table of the 31 rows", rows === 31, `${rows} rows`);
  await shot("line-data-dialog");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  const back = await page.evaluate(() => document.activeElement?.textContent?.trim());
  step("Escape closes Data and gives focus back to its button", back === "Data", `focus on ${JSON.stringify(back)}`);

  // Tab from the skip link reaches Expand; Escape on Expand's dialog returns there.
  await page.getByRole("link", { name: "Skip to chat" }).focus();
  const reached = await eventually(async () => {
    await page.keyboard.press("Tab");
    return page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
  }, (text) => text === "Expand", { timeoutMs: 15_000, what: "Tab reaching Expand" }).then(() => true, () => false);
  step("Tab reaches Expand, which is in the tab order at rest", reached, "");
  const opacity = await figure.getByRole("button", { name: "Expand" }).evaluate((node) => getComputedStyle(node).opacity);
  step("a focused action is at full strength", opacity === "1", `opacity ${opacity}`);
  await page.keyboard.press("Enter");
  await dialog.waitFor();
  const expanded = await dialog.locator("svg[data-fig-drawing]").count();
  step("Expand shows the chart large", expanded === 1, `${expanded} drawings`);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  const returned = await page.evaluate(() => document.activeElement?.textContent?.trim());
  step("Escape closes Expand and gives focus back to its button", returned === "Expand", `focus on ${JSON.stringify(returned)}`);

  // Copy image: the PNG on the clipboard matches the drawing as the screen shows it.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await figure.hover();
  await figure.getByRole("button", { name: "Copy image" }).click();
  const copied = await eventually(() => page.evaluate(async () => {
    try {
      const items = await navigator.clipboard.read();
      const png = items.find((item) => item.types.includes("image/png"));
      if (!png) return null;
      const bitmap = await createImageBitmap(await png.getType("image/png"));
      return { width: bitmap.width, height: bitmap.height };
    } catch {
      return null;
    }
  }), (value) => value !== null, { timeoutMs: 10_000, what: "a PNG on the clipboard" }).catch(() => null);
  const drawing = await figure.locator("svg[data-fig-drawing]").boundingBox();
  step("Copy image puts a PNG of the drawing at twice its size on the clipboard", copied !== null && drawing !== null && Math.abs(copied.width - Math.ceil(drawing.width) * 2) <= 2, `png ${JSON.stringify(copied)}, drawing ${JSON.stringify(drawing)}`);

  // Reload keeps the figure; a share link draws it read-only for a reader who is signed out.
  await page.goto(lineUrl);
  await page.locator(`${PART} ${FIGURE}`).first().waitFor({ timeout: 20_000 });
  const reloaded = await page.locator(`${PART} ${FIGURE}[data-genui-state="ready"]`).count();
  step("reload draws the stored figure", reloaded === 1, `${reloaded} ready figures`);

  // Copy image embeds only bytes from Orbit's own origin: a face whose URL redirects to another origin, which allows
  // any reader, is not read, and the copy says Not copied. A new page load starts with no face read yet.
  const foreign = new URL(origin);
  foreign.hostname = foreign.hostname === "localhost" ? "127.0.0.1" : "localhost";
  // A read is a response from the other origin; the browser may still report the request it then refuses.
  const crossed = [];
  const refused = [];
  const watch = (response) => {
    if (response.url().startsWith(foreign.origin) && response.request().resourceType() === "fetch") crossed.push(response.url());
  };
  const failed = (request) => {
    if (request.url().startsWith(foreign.origin)) refused.push(request.failure()?.errorText ?? "failed");
  };
  const faces = (url) => url.pathname.endsWith(".woff2");
  page.on("response", watch);
  page.on("requestfailed", failed);
  await page.context().route(faces, (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== foreign.origin) return route.fulfill({ status: 302, headers: { location: `${foreign.origin}${url.pathname}` } });
    return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "font/woff2" }, body: "bytes from another origin" });
  });
  try {
    const stored = page.locator(PART).locator(FIGURE).first();
    await stored.hover();
    await stored.getByRole("button", { name: "Copy image" }).click();
    const said = await eventually(() => stored.locator("[data-fig-actions]").innerText(), (text) => /Copied|Not copied/.test(text), { timeoutMs: 15_000, what: "the copy's outcome" }).catch(() => "");
    step("Copy image reads no font bytes from another origin after a redirect, and says Not copied", /Not copied/.test(said) && crossed.length === 0, `${JSON.stringify(said.replace(/\s+/g, " "))}; ${crossed.length} reads from ${foreign.origin}; refused: ${JSON.stringify(refused)}`);
  } finally {
    page.off("response", watch);
    page.off("requestfailed", failed);
    await page.context().unroute(faces);
  }
  const { url: shareUrl } = await shareChat(page, origin, chatIdOf(lineUrl));
  const reader = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const shared = await reader.newPage();
    await shared.goto(`${origin}${shareUrl}`);
    const sharedFigure = shared.locator(`${FIGURE}[data-genui-state="ready"]`);
    await sharedFigure.first().waitFor({ timeout: 20_000 });
    const readOnly = await sharedFigure.first().evaluate((node) => ({ title: node.querySelector("[data-fig-title]")?.textContent, drawn: node.querySelectorAll("[data-mark]").length }));
    step("a share link draws the figure for a signed-out reader", readOnly.title === "Balance over 30 years" && readOnly.drawn === 3, JSON.stringify(readOnly));

    // A figure that fails to draw on a share page, here because the browser cannot measure text, shows one sentence:
    // no Show data, no runtime error and no spec.
    const broken = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await broken.addInitScript(() => {
        CanvasRenderingContext2D.prototype.measureText = () => {
          throw new Error("measureText is unavailable");
        };
      });
      const failing = await broken.newPage();
      await failing.goto(`${origin}${shareUrl}`);
      const seen = await failing.locator("[data-genui-fallback]").first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
      const read = seen ? await failing.evaluate(() => ({
        line: document.querySelector("[data-genui-fallback]")?.textContent?.replace(/\s+/g, " ").trim() ?? "",
        show: [...document.querySelectorAll("button")].filter((button) => button.textContent.trim() === "Show data").length,
        error: document.body.innerText.includes("measureText"),
        spec: document.body.innerText.includes("elements"),
      })) : null;
      step("a figure that fails to draw on a share page shows one sentence, with no Show data, error or spec", read !== null && read.line === "Could not draw this chart." && read.show === 0 && !read.error && !read.spec, JSON.stringify(read));
    } finally {
      await broken.close();
    }

    // The same failure in the chat shows the refused line with Show data, which holds the error.
    const owner = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 }, storageState: await page.context().storageState() });
    try {
      await owner.addInitScript(() => {
        CanvasRenderingContext2D.prototype.measureText = () => {
          throw new Error("measureText is unavailable");
        };
      });
      const chat = await owner.newPage();
      await chat.goto(lineUrl);
      const seen = await chat.locator(`${PART} [data-genui-fallback]`).first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
      const read = seen ? await chat.locator(PART).first().evaluate((node) => ({
        line: node.querySelector("[data-genui-fallback] p")?.textContent?.replace(/\s+/g, " ").trim() ?? "",
        show: [...node.querySelectorAll("button")].filter((button) => button.textContent.trim() === "Show data").length,
      })) : null;
      step("a figure that fails to draw in a chat shows the refused line with Show data", read !== null && /^Could not draw this chart\./.test(read.line) && read.show === 1, JSON.stringify(read));
    } finally {
      await owner.close();
    }
  } finally {
    await reader.close();
    await stopSharing(page, origin, chatIdOf(lineUrl));
  }

  // 375 wide: no sideways scroll, and the actions on their own line under the caption.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(lineUrl);
  await page.locator(`${PART} ${FIGURE}`).first().waitFor({ timeout: 20_000 });
  await settled(page);
  const narrow = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: document.documentElement.clientWidth }));
  step("375 has no sideways scroll", narrow.scroll <= narrow.width, JSON.stringify(narrow));
  await shot("line-375-dark");

  // 667 by 375: every dialog control can be reached.
  await page.setViewportSize({ width: 667, height: 375 });
  await page.locator(`${PART} ${FIGURE}`).first().getByRole("button", { name: "Data", exact: true }).click();
  await dialog.waitFor();
  const close = dialog.getByRole("button", { name: "Close" });
  await close.scrollIntoViewIfNeeded();
  const closeBox = await close.boundingBox();
  step("at 667 by 375 the Data dialog's Close is on screen", closeBox !== null && closeBox.y >= 0 && closeBox.y + closeBox.height <= 375, JSON.stringify(closeBox));
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1440, height: 900 });

  // Refused specs: one quiet line each, never red, never an alert, and no freeze.
  for (const [tag, message] of Object.entries(REFUSED)) {
    // Long tasks counted from the send on, not from the page's own load.
    await openNewChat(page, origin);
    await page.evaluate(() => { window.__fig.longTasks = []; });
    await send(page, `[qa:${tag}] Draw it.`);
    await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout: 60_000 });
    const part = page.locator(PART).first();
    const line = part.locator("[data-genui-fallback]");
    await line.first().waitFor({ timeout: 20_000 }).catch(() => {});
    const read = await part.evaluate((node) => {
      const fallback = node.querySelector("[data-genui-fallback]");
      const probe = document.createElement("span");
      probe.style.color = "var(--status-error)";
      document.body.append(probe);
      const red = getComputedStyle(probe).color;
      probe.remove();
      return {
        count: node.querySelectorAll("[data-genui-fallback]").length, text: fallback?.textContent?.replace(/\s+/g, " ").trim() ?? "",
        alert: node.querySelectorAll('[role="alert"]').length, red: [...node.querySelectorAll("*")].some((el) => getComputedStyle(el).color === red),
        show: [...node.querySelectorAll("button")].some((b) => b.textContent.trim() === "Show data"),
        longest: Math.max(0, ...window.__fig.longTasks.map((task) => task.duration)),
      };
    });
    step(`[qa:${tag}] shows one quiet refused line`, read.count === 1 && message.test(read.text) && read.show, JSON.stringify(read.text).slice(0, 200));
    step(`[qa:${tag}] is not an alert and not red`, read.alert === 0 && !read.red, `alerts ${read.alert}, red ${read.red}`);
    step(`[qa:${tag}] froze the page for under 200 ms`, read.longest < 200, `longest task ${Math.round(read.longest)} ms`);
  }
  await shot("refused-1440-dark");

  // The bounds a view can draw: a two-parent diamond and a 500-row chart draw.
  for (const tag of ["fig-diamond-ok", "fig-big"]) {
    await ask(page, origin, `[qa:${tag}] Draw it.`);
    const drawn = await eventually(() => page.locator(`${PART} ${FIGURE}[data-genui-state="ready"]`).count(), (count) => count > 0, { timeoutMs: 15_000, what: `${tag} drawn` }).catch(() => 0);
    step(`[qa:${tag}] draws`, drawn >= 1, `${drawn} figures`);
  }

  // [qa:fig-old]: the original eight, its one generated text editable in place.
  await ask(page, origin, "[qa:fig-old] Show every catalog component.");
  const boxes = page.locator(`${PART} [role="textbox"]`);
  const editable = await boxes.evaluateAll((nodes) => nodes.filter((node) => node.isContentEditable).length);
  step("[qa:fig-old] has its one text editable", editable === 1 && (await boxes.count()) === 1, `${editable} editable of ${await boxes.count()} textboxes`);
  // Tab moves into the field and out of it, as in a form, and never stays in it.
  await boxes.first().focus();
  await page.keyboard.press("Tab");
  const leftText = await boxes.first().evaluate((node) => document.activeElement !== node);
  await page.keyboard.press("Shift+Tab");
  const reentered = await boxes.first().evaluate((node) => document.activeElement === node);
  await page.keyboard.press("Shift+Tab");
  const leftBack = await boxes.first().evaluate((node) => document.activeElement !== node);
  step("[qa:fig-old] Tab moves out of the editable text and Shift+Tab back, with no trap", leftText && reentered && leftBack, JSON.stringify({ leftText, reentered, leftBack }));

  // What Copy image draws, read where the exporter writes it: the SVG of each drawing, and the text laid over it.
  const copier = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 }, storageState: await page.context().storageState() });
  try {
    await copier.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    await copier.addInitScript(() => {
      window.__copy = { svgs: [], texts: [] };
      const source = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
      Object.defineProperty(HTMLImageElement.prototype, "src", {
        ...source,
        set(value) {
          const text = String(value);
          if (text.startsWith("data:image/svg+xml")) window.__copy.svgs.push(decodeURIComponent(text.slice(text.indexOf(",") + 1)));
          source.set.call(this, value);
        },
      });
      const fill = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) {
        window.__copy.texts.push(String(text));
        return fill.call(this, text, ...rest);
      };
    });
    const tab = await copier.newPage();
    const copyOf = async (tag, width) => {
      await tab.setViewportSize({ width, height: 900 });
      await ask(tab, origin, `[qa:${tag}] Draw it.`);
      await settled(tab);
      const shown = tab.locator(`${PART} ${FIGURE}`).first();
      await shown.evaluate(() => { window.__copy = { svgs: [], texts: [] }; });
      await shown.hover();
      await shown.getByRole("button", { name: "Copy image" }).click();
      await eventually(() => shown.locator("[data-fig-actions]").innerText(), (text) => /Copied|Not copied/.test(text), { timeoutMs: 15_000, what: `the copy of ${tag}` }).catch(() => "");
      return { figure: shown, copy: await tab.evaluate(() => window.__copy) };
    };
    // A line's geometry is a d attribute the copy keeps, so the PNG has its lines.
    const lineCopy = await copyOf("fig-line", 1440);
    const paths = [...(lineCopy.copy.svgs[0] ?? "").matchAll(/<path\b[^>]*>/g)].map((match) => / d="M[^"]+"/.test(match[0]));
    step("Copy image of a line chart keeps each line's path", paths.length === 3 && paths.every(Boolean), `${paths.length} paths, with d: ${JSON.stringify(paths)}`);
    // Text and the elements inside it keep their order: $1,200 stays $1,200.
    const partsCopy = await copyOf("fig-parts", 1440);
    const onScreen = await partsCopy.figure.locator("svg[data-fig-drawing] text").evaluateAll((nodes) => nodes.map((node) => node.textContent));
    const copied = [...(partsCopy.copy.svgs[0] ?? "").matchAll(/<text\b[^>]*>(.*?)<\/text>/g)].map((match) => match[1].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"));
    step("Copy image writes each drawing's text as the screen shows it", copied.length > 0 && JSON.stringify(copied) === JSON.stringify(onScreen), `copied ${JSON.stringify(copied.slice(0, 4))}, on screen ${JSON.stringify(onScreen.slice(0, 4))}`);
    // A narrow Parts names its parts in rows under the bar; the copy draws their names, amounts and the total.
    const narrowCopy = await copyOf("fig-parts", 375);
    const wanted = ["Rent", "$1,200", "Savings", "$500", "Other", "$460", "Food", "$450", "Fun", "$250", "Transport", "$180", "Utilities", "$160", "$3,200"];
    const missing = wanted.filter((text) => !narrowCopy.copy.texts.some((drawn) => drawn.includes(text)));
    step("Copy image of a narrow Parts draws every part's name and amount and the total", missing.length === 0, `missing ${JSON.stringify(missing)}`);
  } finally {
    await copier.close();
  }

  // A log scale over a value above 0 that a double cannot halve is refused, never drawn: its axis would have no
  // positive end and its tick loop no end. In a browser context of its own, so a drawing that never ends hangs only it.
  const lone = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 }, storageState: await page.context().storageState() });
  try {
    const tab = await lone.newPage();
    await openNewChat(tab, origin);
    await send(tab, "[qa:fig-log-tiny] Draw it.");
    const line = await tab.locator(`${PART} [data-genui-fallback]`).first().waitFor({ timeout: 30_000 })
      .then(() => tab.locator(`${PART} [data-genui-fallback]`).first().textContent({ timeout: 5_000 }), () => null)
      .catch(() => null);
    step("[qa:fig-log-tiny] is refused with the log scale's limit, and the page goes on", line !== null && /Could not draw this chart\..*1e-12/.test(line.replace(/\s+/g, " ")), JSON.stringify(line));
  } finally {
    await lone.close();
  }
}
