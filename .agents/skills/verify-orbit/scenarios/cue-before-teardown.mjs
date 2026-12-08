import { eventually } from "../../../../src/lib/eventually.mjs";

// Issue 466: a tap that starts a navigation must show its wait in the first frame. The palette that was tapped, or
// the menu of the chat that was deleted, closes after that frame, so its teardown is not part of what the tap must show.

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
// The page must still be on its way when the first frame is drawn, so the wait has something to show.
const SLOW_NETWORK = { offline: false, latency: 400, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (200 * 1024) / 8 };

async function slowNetwork(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", SLOW_NETWORK);
  return async () => {
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await cdp.detach();
  };
}

// Records, for each frame after the next click or key press, whether the wait shows and what state the palette and the
// chat menu are in. The wait shows as `aria-busy` on `cue`, a selector inside `scope`, or, with `cue` null, as the
// busy orbit mark inside `scope`.
function arm(page, { scope, cue }) {
  return page.evaluate(({ scope, cue }) => {
    const probe = { clicked: false, frames: [] };
    window.__order = probe;
    const click = () => {
      probe.clicked = true;
    };
    document.addEventListener("click", click, { capture: true, once: true });
    document.addEventListener("keydown", click, { capture: true, once: true });
    const tick = () => {
      if (window.__order !== probe) return;
      if (probe.clicked && probe.frames.length < 60) {
        const dialog = document.querySelector("[cmdk-root]")?.closest('[role="dialog"]');
        const sheet = document.querySelector('[data-slot="sheet-content"]');
        const root = document.querySelector(scope);
        probe.frames.push({
          waiting: cue === null ? root?.querySelector('[class*="animate-orbit-x"]') != null : root?.querySelector(cue)?.getAttribute("aria-busy") === "true",
          palette: dialog ? dialog.getAttribute("data-state") : "gone",
          sheet: sheet ? sheet.getAttribute("data-state") : "gone",
        });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, { scope, cue });
}

// The frames up to the one where `overlay` (`palette` or `sheet`) is no longer open.
async function frames(page, overlay = "palette") {
  await eventually(
    () => page.evaluate((key) => window.__order.frames.map((frame) => frame[key]), overlay),
    (states) => states.length > 0 && states.at(-1) !== "open",
    { timeoutMs: 15_000, what: `the ${overlay} to close` },
  );
  return page.evaluate(() => {
    const probe = window.__order;
    window.__order = null;
    return probe.frames;
  });
}

function check(step, label, frameList, overlay = "palette") {
  const first = frameList[0];
  const closedAt = frameList.findIndex((frame) => frame[overlay] !== "open");
  step(`${label}: the first frame after the tap shows the wait`, first?.waiting === true, JSON.stringify(frameList.slice(0, 3)));
  step(`${label}: the ${overlay} is still open in that frame and closes after it`, first?.[overlay] === "open" && closedAt > 0, JSON.stringify(frameList.slice(0, 4)));
}

export default async function cueBeforeTeardown({ page, origin, step, useProvider }) {
  await useProvider();
  const created = await page.request.post(`${origin}/api/chats`);
  const { id } = await created.json();

  const phone = await page.context().browser().newContext(PHONE);
  await phone.addCookies(await page.context().cookies());
  const target = await phone.newPage();
  try {
    await target.goto(`${origin}/c/${id}`);
    await slowNetwork(target);
    await target.getByRole("button", { name: "Open sidebar" }).tap();
    const drawer = target.getByRole("dialog", { name: "Chats" });
    await drawer.waitFor({ timeout: 15_000 });
    await drawer.getByRole("button", { name: /^Search/ }).tap();
    const palette = target.getByRole("dialog", { name: "Command palette" });
    await palette.waitFor({ timeout: 15_000 });
    await palette.locator('[cmdk-item][data-value="Settings"]').waitFor({ timeout: 15_000 });
    await palette.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => null))));
    await arm(target, { scope: '[role="dialog"]', cue: 'a[href="/settings"]' });
    await palette.locator('[cmdk-item][data-value="Settings"]').tap();
    check(step, "phone palette Settings", await frames(target));
    await target.waitForURL(/\/settings$/, { timeout: 15_000 });

    // A tap focuses the button after the finger lifts. That must not open its tooltip, whose work would delay the click.
    await target.getByRole("button", { name: "Open sidebar" }).tap();
    const newChatDrawer = target.getByRole("dialog", { name: "Chats" });
    await newChatDrawer.waitFor({ timeout: 15_000 });
    await target.evaluate(() => {
      const seen = (window.__tooltips = { mounted: 0, clicked: false });
      new MutationObserver((records) => {
        for (const record of records) for (const node of record.addedNodes) if (node instanceof Element && (node.matches("[data-slot=tooltip-content]") || node.querySelector("[data-slot=tooltip-content]"))) seen.mounted++;
      }).observe(document.body, { childList: true, subtree: true });
      document.addEventListener("click", () => (seen.clicked = true), { capture: true, once: true });
    });
    await newChatDrawer.getByRole("button", { name: "New chat" }).tap();
    await target.waitForFunction(() => window.__tooltips.clicked, null, { timeout: 15_000 });
    const tooltips = await target.evaluate(() => window.__tooltips);
    step("phone New chat: a tap opens no tooltip before the click", tooltips.mounted === 0, `${tooltips.mounted} tooltips mounted before the click`);
    await target.waitForURL(/\/c\/[0-9a-f-]{36}\?new$/, { timeout: 30_000 });

    // Delete in the open chat's row menu opens a draft. The drawer's orbit mark is the wait.
    const doomed = await (await page.request.post(`${origin}/api/chats`)).json();
    await target.goto(`${origin}/c/${doomed.id}`);
    await target.getByRole("button", { name: "Open sidebar" }).tap();
    const chats = target.getByRole("dialog", { name: "Chats" });
    await chats.waitFor({ timeout: 15_000 });
    await chats.locator(`a[href="/c/${doomed.id}"]`).locator("..").getByRole("button", { name: /^Actions for / }).tap();
    const remove = target.getByRole("menuitem", { name: "Delete" });
    await remove.waitFor({ timeout: 15_000 });
    await target.locator('[data-slot="sheet-content"]').evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => null))));
    await arm(target, { scope: '[role="dialog"]', cue: null });
    await remove.tap();
    check(step, "phone delete the open chat", await frames(target, "sheet"), "sheet");
  } finally {
    await phone.close();
  }

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${origin}/c/${id}`);
  await page.getByRole("button", { name: "New chat" }).first().waitFor({ timeout: 15_000 });
  const fast = await slowNetwork(page);
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Command palette" });
  await dialog.waitFor({ timeout: 15_000 });
  await dialog.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => null))));
  await dialog.getByPlaceholder("Search").fill("Files");
  await arm(page, { scope: "aside", cue: 'a[href="/files"]' });
  await page.keyboard.press("Enter");
  check(step, "desktop palette Files", await frames(page));
  await page.waitForURL(/\/files$/, { timeout: 15_000 });
  await fast();
}
