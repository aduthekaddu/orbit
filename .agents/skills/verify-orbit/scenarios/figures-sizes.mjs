import { check, CONTAINERS, redrawLag, ROOT_SIZES, SWEEP, TEXT_SIZE_CONTAINERS, TRAPS, WINDOWS } from "../figure-checks.mjs";
import { FIGURE_FIXTURES, STRESS_FIXTURES } from "../../../../scripts/qa/figure-replies.mjs";
import { ask, drawAll, FIGURE, PART, setTheme, settled } from "../figure-kit.mjs";

// The prototype's size check (proto/figures/tools/sizes.mjs), ported: every built figure on the gallery and the stress
// set, at container widths 280 to 880 (no gutter bleed), dragged from 880 to 280 one step a frame, swept every 8 px,
// in eleven windows with touch at 720 and below, and at the larger text sizes. Reduced motion, so every figure is drawn.
const HOST = PART;
// Every figure the gallery and the stress set hold must draw: a figure that draws nothing has nothing to fail.
const EXPECTED = { "fig-gallery": Object.keys(FIGURE_FIXTURES).filter((name) => name !== "invalid").length, "fig-stress": Object.keys(STRESS_FIXTURES).length };
// Wider hosts than the reading column (a wide chat, a large window): a figure must hold there too.
const WIDE = [960, 1040, 1120, 1200, 1280, 1400];
// The largest text size setting (xl, a 20 px root) runs at every width, not only at the four of the text size pass.
const XL = 20;

async function withHost(page, width) {
  await page.evaluate((width) => {
    const style = document.getElementById("fig-size-host") ?? Object.assign(document.head.appendChild(document.createElement("style")), { id: "fig-size-host" });
    style.textContent = width === null ? "" : `[data-tool-name="render_ui"] { width: ${width}px !important; max-width: none !important; --fig-bleed: 0px !important; }`;
  }, width);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

// The hidden face is skipped by check(). Flip the first maximum-length card and measure its actual text lines.
async function checkCardBack(page, step, root) {
  const deck = page.locator("[data-cards-deck]");
  const frontHeight = (await deck.boundingBox()).height;
  await deck.press("Space");
  await settled(page);
  const stress = STRESS_FIXTURES["cards-40"];
  const card = stress.elements[stress.root].props.cards[0];
  const back = deck.locator('[data-slot="0"] [data-card-back]:not([data-fig-skip])');
  const result = await back.evaluate((face, card) => {
    const box = face.getBoundingClientRect();
    const measure = (selector, expected) => {
      const span = face.querySelector(selector);
      const range = document.createRange();
      range.selectNodeContents(span);
      const text = range.getBoundingClientRect();
      return {
        full: span.textContent === expected && text.width > 0 && text.height > 0 && span.checkVisibility(),
        overflow: Math.max(box.left - text.left, text.right - box.right, box.top - text.top, text.bottom - box.bottom),
      };
    };
    return {
      width: face.closest('[data-tool-name="render_ui"]').getBoundingClientRect().width,
      height: box.height, root: getComputedStyle(document.documentElement).fontSize,
      meaning: measure("[data-card-meaning]", card.back),
      example: measure("[data-card-example]", card.example),
    };
  }, card);
  step(`280px host, ${root}px root: flipping keeps the height and shows the full meaning and example`,
    result.width === 280 && result.height === frontHeight && result.root === `${root}px` &&
    [result.meaning, result.example].every((field) => field.full && field.overflow <= 0.5), JSON.stringify(result));
  await deck.press("Space");
  await settled(page);
}

export default async function figuresSizes({ page, origin, step }) {
  // First prove the checker fails what it must, so a clean run below means something.
  for (const trap of TRAPS) {
    const probe = await page.context().browser().newContext({ viewport: { width: 400, height: 600 }, hasTouch: Boolean(trap.touch), isMobile: Boolean(trap.touch) });
    try {
      const trapPage = await probe.newPage();
      await trapPage.setContent(trap.html);
      const { fails } = await trapPage.evaluate(check, { touch: Boolean(trap.touch) });
      step(`the checker fails the ${trap.name} trap`, trap.expect.every((expected) => fails.some((line) => line.includes(expected))), JSON.stringify(fails));
    } finally {
      await probe.close();
    }
  }

  const urls = {};
  for (const tag of ["fig-gallery", "fig-stress"]) urls[tag] = await ask(page, origin, `[qa:${tag}] Sizes.`);
  const figures = await page.locator(`${PART} ${FIGURE}`).count();
  if (!figures) {
    step("the stress set draws figures to measure", false, "no figure to measure");
    return;
  }
  const rows = [];
  const report = (pass, where, fails) => {
    rows.push(`${pass.padEnd(10)} ${where.padEnd(28)} ${fails.length ? `${fails.length} FAIL` : "ok"}`);
    for (const line of fails.slice(0, 6)) rows.push(`    ${line}`);
  };

  for (const theme of ["dark", "light"]) {
    await setTheme(page, origin, theme);
    const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    await context.addCookies(await page.context().cookies(origin));
    const calm = await context.newPage();
    try {
      for (const [tag, url] of Object.entries(urls)) {
        await calm.goto(url);
        await calm.locator(`${PART} ${FIGURE}`).first().waitFor({ timeout: 30_000 }).catch(() => {});
        await drawAll(calm);
        const counted = await calm.locator(`${PART} ${FIGURE}`).count();
        if (!counted) {
          step(`${tag} ${theme}: figures to measure`, false, "no figure to measure");
          continue;
        }
        const drawn = await calm.locator(`${PART} ${FIGURE}[data-genui-state="ready"]`).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-figure")));
        step(`${tag} ${theme}: all ${EXPECTED[tag]} figures draw`, drawn.length === EXPECTED[tag], `${drawn.length} drawn: ${drawn.join(", ")}`);
        // Containers: every width, no gutter bleed.
        let failures = 0;
        for (const width of [...CONTAINERS, ...WIDE]) {
          await withHost(calm, width);
          await settled(calm);
          const { fails } = await calm.evaluate(check, { touch: false });
          if (tag === "fig-stress" && width === 280) await checkCardBack(calm, step, 16);
          failures += fails.length;
          report("container", `${tag} ${theme} ${width}`, fails);
        }
        step(`${tag} ${theme}: ${counted} figures pass at containers ${[...CONTAINERS, ...WIDE].join(", ")}`, failures === 0, `${failures} failures`);
        // Resize: dragged from 880 to 280, one step a frame; every drawing redraws in the frame it is resized.
        await withHost(calm, 880);
        const lag = await calm.evaluate(redrawLag, HOST);
        report("resize", `${tag} ${theme}`, lag);
        step(`${tag} ${theme}: every drawing redraws in the frame it is resized`, lag.length === 0, lag.slice(0, 4).join("; "));
        // Sweep: every 8 px, dark only.
        if (theme === "dark") {
          const seen = new Map();
          for (let width = SWEEP.from; width <= SWEEP.to; width += SWEEP.step) {
            await withHost(calm, width);
            for (const line of (await calm.evaluate(check, { touch: false })).fails) if (!seen.has(line)) seen.set(line, width);
          }
          report("sweep", `${tag} ${theme}`, [...seen].map(([line, width]) => `${line} (first at ${width})`));
          step(`${tag}: the sweep from 280 to 880 in 8 px steps finds nothing`, seen.size === 0, [...seen].slice(0, 4).map(([line, width]) => `${line} at ${width}`).join("; "));
        }
        // Text size: the larger root sizes at four containers.
        let textFails = 0;
        for (const root of ROOT_SIZES) {
          await calm.evaluate((root) => { document.documentElement.style.fontSize = `${root}px`; }, root);
          for (const width of root === XL ? [...CONTAINERS, ...WIDE] : TEXT_SIZE_CONTAINERS) {
            await withHost(calm, width);
            await settled(calm);
            const { fails } = await calm.evaluate(check, { touch: false });
            if (tag === "fig-stress" && width === 280 && root === XL) await checkCardBack(calm, step, root);
            textFails += fails.length;
            report("text size", `${tag} ${theme} ${root}px ${width}`, fails);
          }
        }
        await calm.evaluate(() => { document.documentElement.style.fontSize = ""; });
        step(`${tag} ${theme}: every figure holds at root sizes ${ROOT_SIZES.join(", ")}`, textFails === 0, `${textFails} failures`);
        await withHost(calm, null);
      }
    } finally {
      await context.close();
    }
    // Windows: the page as it is, touch at 720 and below.
    let windowFails = 0;
    for (const [width, height] of WINDOWS) {
      const touch = width <= 720;
      const context2 = await page.context().browser().newContext({ viewport: { width, height }, reducedMotion: "reduce", hasTouch: touch, isMobile: touch });
      await context2.addCookies(await page.context().cookies(origin));
      try {
        const windowPage = await context2.newPage();
        for (const [tag, url] of Object.entries(urls)) {
          await windowPage.goto(url);
          await windowPage.locator(`${PART} ${FIGURE}`).first().waitFor({ timeout: 30_000 }).catch(() => {});
          await drawAll(windowPage);
          const { fails } = await windowPage.evaluate(check, { touch });
          windowFails += fails.length;
          report("window", `${tag} ${theme} ${width}x${height}`, fails);
        }
      } finally {
        await context2.close();
      }
    }
    step(`${theme}: every figure holds in ${WINDOWS.length} windows from 320x568 to 2560x1440`, windowFails === 0, `${windowFails} failures`);
  }
  await setTheme(page, origin, "dark");
  console.log(`figures-sizes report\n${rows.join("\n")}`);
}
