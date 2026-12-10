import { eventually } from "../../../../src/lib/eventually.mjs";
import { BASE, UI, UI_WAIT, REPLY_WAIT, need, withScope, chatKit, panelReady, edgeProbeIn, probeIn, tapEdges } from "../artifact-kit.mjs";

// Review of the artifact stage: a finger gets the control it aims at. On a coarse pointer every control keeps a 44 by 44
// hit area, drawn by the base layer's ::after, so two controls 2px apart share pixels and the later one takes a tap
// meant for the first, and a scroller shorter than the area cuts it. Measuring the pseudo-element's size sees neither.
// This scenario taps two pixels inside each side of every control in the card, the header, the versions, the tabs and
// the actions, and of the 44 by 44 area around it, and asks which control gets the tap, by `elementFromPoint` and by a
// real touch. The versions row is checked with nine versions, so it scrolls at a phone's width.

const VERSIONS = 9;
const TAP_WIDTHS = [375, 390];
const HIT_WIDTHS = [320, 375, 390, 768, 1024];

export default function designArtifactsTouch(context) {
  return withScope(context, (scope) => run(context, scope));
}

async function run({ page, origin, step, shot }, scope) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await scope.setPrefs(BASE);
  const kit = chatKit(page, origin, scope);
  const chatId = await kit.newChat();
  await kit.send("[qa:artifact-version]");
  for (let version = 2; version <= VERSIONS; version += 1) {
    await kit.reply.getByRole("button", { name: "Regenerate", exact: true }).click();
    await kit.reply.locator("[data-branch-picker]").getByText(`${version} / ${version}`, { exact: true }).waitFor({ timeout: REPLY_WAIT });
    await kit.settled();
  }
  const last = await kit.reply.getAttribute("data-message-id");
  const stored = await eventually(
    async () => (await (await page.request.get(`${origin}/api/chats/${chatId}/artifacts`)).json()).artifacts?.[`${last}.0.0`],
    (entry) => Boolean(entry) && entry.versions.length === VERSIONS,
    { timeoutMs: UI_WAIT, what: `an artifact with ${VERSIONS} saved versions` },
  );
  const artifactUrl = `${origin}/c/${chatId}?artifact=${encodeURIComponent(`${last}.0.0`)}`;
  step(`the lineage holds ${VERSIONS} versions, so the versions row scrolls on a phone`, stored.versions.length === VERSIONS, `${stored.versions.length} versions`);

  const browser = page.context().browser();
  const coarse = await browser.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
  try {
    await coarse.addCookies(await page.context().cookies());
    const touch = await coarse.newPage();
    const panelOf = (width) => (width >= 1024 ? 'aside[aria-label="Artifact"]' : '[role="dialog"]');

    for (const width of HIT_WIDTHS) {
      await touch.setViewportSize({ width, height: 812 });
      await touch.goto(`${origin}/c/${chatId}`);
      await need(touch.locator("[data-artifact-card]").last(), "the artifact card on touch");
      const card = await touch.evaluate(edgeProbeIn, { selector: "[data-artifact-card]" });
      step(`${width}: a tap inside the edges of Edit and Open reaches the control it aims at`, card.length === 0, card.slice(0, 3).join(" | "));
      if (TAP_WIDTHS.includes(width)) {
        const taps = await tapEdges(touch, "[data-artifact-card]");
        step(`${width}: a real tap at each edge of the card's buttons reaches that button (${taps.count} taps)`, taps.found.length === 0 && taps.count > 0, taps.found.slice(0, 3).join(" | "));
      }
    }

    for (const width of HIT_WIDTHS) {
      await touch.setViewportSize({ width, height: 812 });
      await touch.goto(artifactUrl);
      await need(UI.tab(touch, "Preview"), "the artifact panel on touch");
      await panelReady(touch);
      const selector = panelOf(width);
      await need(UI.versionGroup(touch), "the versions row");
      const scrolls = await UI.versionGroup(touch).evaluate((group) => {
        let node = group.parentElement;
        while (node && node.scrollWidth <= node.clientWidth + 1) node = node.parentElement;
        return node ? node.scrollWidth - node.clientWidth : 0;
      });
      for (const view of ["Preview", "Code", "Diff"]) {
        await UI.tab(touch, view).tap();
        if (view === "Diff") await need(touch.locator('[data-diff-line="added"]').first(), "a diff line on touch");
        const found = await touch.evaluate(edgeProbeIn, { selector });
        step(`${width}: ${view}: a tap inside the edges of every control reaches that control`, found.length === 0, found.slice(0, 3).join(" | "));
        // With nine versions the row scrolls, so the page must still not scroll sideways or overlap.
        const layout = await touch.evaluate(probeIn, { selector, touch: true });
        step(`${width}: ${view}: no sideways scroll, clip or overlap with nine versions`, layout.length === 0, layout.slice(0, 3).join(" | "));
      }
      await UI.tab(touch, "Preview").tap();
      if (TAP_WIDTHS.includes(width)) {
        const taps = await tapEdges(touch, selector);
        step(`${width}: a real tap at each edge of the header, versions, tabs and actions reaches that control (${taps.count} taps)`, taps.found.length === 0 && taps.count > 0, taps.found.slice(0, 3).join(" | "));
        if (width === 375) {
          step("the versions row scrolls at 375, so the clip of a scroller is in the check", scrolls > 0, `${scrolls}px of overflow`);
          await shot("touch-versions-375", touch);
        }
      }
    }
  } finally {
    await coarse.close();
  }
}
