import { eventually } from "../../../../src/lib/eventually.mjs";
import { BASE, UI, UI_WAIT, WIDTHS, HEIGHTS, need, withScope, seedLineage, panelReady, probeIn, panelSelector, styleIn } from "../artifact-kit.mjs";

// Slice 30: the size sweep of docs/slices/30.md for the card, the panel beside the thread and the phone sheet. Widths
// 320 to 2560 at heights 812 and 375, at the md and xl text sizes, in these states: the card, the panel on each tab (Diff
// with a long unchanged run), rename open, a 120 character title, and the sheet. Pass when the page never scrolls sideways,
// no visible element sticks out of the window, no text is cut without an ellipsis, a label fits its control and no two
// controls in a row overlap. A coarse pointer pass checks the 44 by 44 hit area. The library has design-artifacts-library.

// The longest title a rename keeps (TITLE_MAX in artifact-panel.tsx).
const LONG_TITLE = `Long artifact title ${"with many words ".repeat(6)}`.slice(0, 80).trim();
const COARSE_WIDTHS = [320, 375, 768, 1024];
const SHEET_HEIGHT_FLOOR = 120;
const SHORT_XL_WIDTHS = [320, 375, 480, 768, 1024];

export default function designArtifactsSizes(context) {
  return withScope(context, (scope) => run(context, scope));
}

async function run({ page, origin, step, shot }, scope) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await scope.setPrefs(BASE);
  const fixture = await seedLineage(page, origin, scope);
  await fixture.rename(LONG_TITLE);
  const sizes = [
    ...WIDTHS.flatMap((width) => HEIGHTS.map((height) => ({ width, height, textSize: "md" }))),
    ...WIDTHS.map((width) => ({ width, height: 812, textSize: "xl" })),
    // The short sheet at the large text size, where the header, versions and tabs take the most of 343px.
    ...SHORT_XL_WIDTHS.map((width) => ({ width, height: 375, textSize: "xl" })),
  ];
  const problems = new Map();
  const note = (state, size, found) => {
    if (found.length === 0) return;
    const list = problems.get(state) ?? [];
    list.push(`${size.width}x${size.height} ${size.textSize}: ${found.slice(0, 2).join("; ")}`);
    problems.set(state, list);
  };
  const probe = (selector, touch = false) => page.evaluate(probeIn, { selector, touch });

  async function openPanel(lineageKey) {
    await page.goto(`${origin}/c/${fixture.chatId}?artifact=${encodeURIComponent(lineageKey)}`);
    await need(UI.tab(page, "Preview"), "the artifact panel");
    await panelReady(page);
  }

  for (const textSize of ["md", "xl"]) {
    await scope.setPrefs({ ...BASE, textSize });
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPanel(`${fixture.messages[2]}.0.0`);
    for (const size of sizes.filter((entry) => entry.textSize === textSize)) {
      await page.setViewportSize({ width: size.width, height: size.height });
      const selector = await panelSelector(page);
      await need(UI.tab(page, "Preview"), "the Preview tab");
      note("card and thread", size, await probe("[data-artifact-card]"));
      note("the page", size, await page.evaluate(() => (document.documentElement.scrollWidth > window.innerWidth + 0.5 ? [`scrolls sideways (${document.documentElement.scrollWidth} > ${window.innerWidth})`] : [])));
      const sheet = size.width < 1024;
      const own = sheet ? '[role="dialog"]' : 'aside[aria-label="Artifact"]';
      const header = await page.locator(own).first().evaluate((node) => {
        const heading = node.querySelector("h2:not(.sr-only)");
        const close = node.querySelector('button[aria-label="Close"]');
        const rename = node.querySelector('button[aria-label="Rename artifact"]');
        const box = (el) => el?.getBoundingClientRect();
        return { heading: box(heading), close: box(close), rename: box(rename), panel: box(node), truncated: heading ? heading.scrollWidth > heading.clientWidth + 1 : null };
      });
      const apart = (a, b) => !a || !b || a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;
      const overlap = [];
      if (!apart(header.heading, header.close)) overlap.push("the title overlaps Close");
      if (!apart(header.heading, header.rename)) overlap.push("the title overlaps Rename");
      if (!apart(header.rename, header.close)) overlap.push("Rename overlaps Close");
      note("header: an 80 character title never overlaps its buttons", size, overlap);
      for (const view of ["Preview", "Code", "Diff"]) {
        await UI.tab(page, view).click();
        if (view === "Diff") await need(page.locator('[data-diff-line="added"]').first(), "a diff line");
        const found = await probe(selector);
        note(`${view} tab`, size, found);
        if (view === "Preview") {
          // The actions drop under the tabs instead of clipping.
          const panel = await page.locator(own).first().evaluate((node) => node.getBoundingClientRect());
          const actions = await Promise.all(["Reload", "Copy", "Download"].map((name) => UI.button(page.locator(own), name).evaluate(styleIn)));
          const outside = actions.filter((action) => action.left < panel.left - 0.5 || action.right > panel.right + 0.5).length;
          note("the tab row keeps its actions inside the panel", size, outside > 0 ? [`${outside} of 3 actions outside the panel`] : []);
        }
      }
      await UI.tab(page, "Preview").click();
      await UI.rename(page).click();
      const input = UI.titleInput(page);
      await need(input, "the rename field");
      note("rename open", size, await probe(selector));
      await input.press("Escape");
      await input.waitFor({ state: "detached", timeout: UI_WAIT });
      // The field detaches whether Escape cancels the rename or closes the panel, so the panel must still answer: a click
      // on Code reaches it, the address keeps the artifact, and focus is back on Rename.
      const stays = [];
      const focusLabel = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName ?? "");
      await eventually(focusLabel, (label) => label === "Rename artifact", { timeoutMs: UI_WAIT, what: "focus back on Rename" }).catch(async () => stays.push(`focus is on ${await focusLabel()}, not Rename`));
      try {
        await UI.tab(page, "Code").click({ timeout: UI_WAIT });
        await eventually(() => UI.tab(page, "Code").getAttribute("aria-selected"), (selected) => selected === "true", { timeoutMs: UI_WAIT, what: "Code to be selected after Escape" });
        await UI.tab(page, "Preview").click({ timeout: UI_WAIT });
      } catch (error) {
        stays.push(`the panel did not answer after Escape in the rename field: ${error.message.split("\n")[0]}`);
      }
      if (!(await page.evaluate(() => new URL(location.href).searchParams.has("artifact")))) stays.push("the address lost ?artifact=");
      note("Escape in the rename field cancels the rename and leaves the panel open", size, stays);
      if (sheet && size.height === 375) {
        const room = await page.evaluate(() => {
          const sheetNode = document.querySelector('[role="dialog"]');
          const tabs = sheetNode?.querySelector('[role="tablist"]');
          const body = sheetNode?.querySelector('[role="tabpanel"]:not([hidden])');
          return { header: sheetNode?.querySelector("h2:not(.sr-only)")?.getBoundingClientRect().top ?? null, tabsBottom: tabs?.getBoundingClientRect().bottom ?? null, bodyHeight: body?.getBoundingClientRect().height ?? null, sheetTop: sheetNode?.getBoundingClientRect().top ?? null };
        });
        note("the 375 high sheet keeps its header, tabs and 120px of body", size, room.bodyHeight === null || room.bodyHeight < SHEET_HEIGHT_FLOOR || room.header === null || room.header < room.sheetTop ? [`body ${room.bodyHeight}px, header top ${room.header}, sheet top ${room.sheetTop}`] : []);
      }
    }
  }

  const states = ["card and thread", "the page", "header: an 80 character title never overlaps its buttons", "Preview tab", "Code tab", "Diff tab", "the tab row keeps its actions inside the panel", "rename open", "the 375 high sheet keeps its header, tabs and 120px of body", "Escape in the rename field cancels the rename and leaves the panel open"];
  for (const state of states) {
    const list = problems.get(state) ?? [];
    step(`${state}: no sideways scroll, clip or overlap at 9 widths, 2 heights, md and xl`, list.length === 0, `${list.length} sizes: ${list.slice(0, 3).join(" | ")}`);
  }

  // A coarse pointer reaches every control with a 44 by 44 area.
  const browser = page.context().browser();
  const coarse = await browser.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
  try {
    await coarse.addCookies(await page.context().cookies());
    const touchPage = await coarse.newPage();
    await scope.setPrefs(BASE);
    const found = [];
    for (const width of COARSE_WIDTHS) {
      await touchPage.setViewportSize({ width, height: 812 });
      await touchPage.goto(`${origin}/c/${fixture.chatId}?artifact=${encodeURIComponent(`${fixture.messages[2]}.0.0`)}`);
      await need(UI.tab(touchPage, "Preview"), "the artifact panel on touch");
      const selector = await panelSelector(touchPage);
      for (const view of ["Preview", "Code", "Diff"]) {
        await UI.tab(touchPage, view).tap();
        if (view === "Diff") await need(touchPage.locator('[data-diff-line="added"]').first(), "a diff line on touch");
        const list = await touchPage.evaluate(probeIn, { selector, touch: true });
        if (list.length) found.push(`${width} ${view}: ${list.slice(0, 3).join("; ")}`);
      }
    }
    step("every control in the panel reaches 44 by 44 on a coarse pointer", found.length === 0, found.slice(0, 3).join(" | "));
    await shot("touch-panel", touchPage);
  } finally {
    await coarse.close();
  }
}
