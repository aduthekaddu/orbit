import { settled } from "../animation-kit.mjs";
import { eventually } from "../../../../src/lib/eventually.mjs";

// Issue 365: a phone opens an artifact in a full-screen dialog. Opening it must not focus Rename, whose tooltip
// covers the tabs, while a deliberate Tab or hover still shows each control's tooltip.
const UI_WAIT = 5_000;
const REPLY_WAIT = 30_000;
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const TAB_ORDER = ["Rename artifact", "Close", "Preview", "Reload", "Copy", "Download"];

async function settle(locator) {
  await settled(locator, { subtree: true, filter: "all", cancellation: "fail" });
  await locator.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/** The focused element, named the way a step reads it: "dialog", "body", or the control's label. */
function focused(page) {
  return page.evaluate(() => {
    const node = document.activeElement;
    if (!node || node === document.body) return "body";
    if (node.getAttribute("role") === "dialog") return "dialog";
    return node.getAttribute("aria-label") || node.textContent?.trim() || node.tagName.toLowerCase();
  });
}

const tooltips = (page) => page.locator('[data-slot="tooltip-content"]').allInnerTexts();

export default async function artifactOpenFocus({ page, origin, step, shot }) {
  const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
  const chatUrl = `${origin}/c/${id}`;
  await page.goto(chatUrl);
  const composer = page.getByPlaceholder("Ask anything");
  await composer.fill("[qa:artifact-html]");
  await composer.press("Enter");
  const reply = page.locator('[data-message-role="assistant"]').last();
  await reply.getByRole("button", { name: "Regenerate", exact: true }).waitFor({ timeout: REPLY_WAIT });
  // Rename shows only for a saved artifact.
  await eventually(
    async () => Object.keys(await (await page.request.get(`${origin}/api/chats/${id}/artifacts`)).json()).length,
    (count) => count > 0,
    { timeoutMs: UI_WAIT, what: "the reply's artifact to be saved" },
  );

  const context = await page.context().browser().newContext(PHONE);
  try {
    await context.addCookies(await page.context().cookies());
    const phone = await context.newPage();
    const dialog = phone.getByRole("dialog");
    const rename = dialog.getByRole("button", { name: "Rename artifact", exact: true });
    const card = phone.locator('[data-message-role="assistant"]').last().getByRole("button", { name: /^Open / });

    async function openByTap() {
      await card.tap();
      await rename.waitFor({ timeout: UI_WAIT });
      await settle(dialog);
    }

    await phone.goto(chatUrl);
    await openByTap();
    const openFocus = await focused(phone);
    const openTips = await tooltips(phone);
    step("phone tap Open shows no tooltip", openTips.length === 0, JSON.stringify(openTips));
    step("phone tap Open focuses the dialog, not Rename", openFocus === "dialog", openFocus);
    await shot("phone-open", phone);

    await phone.keyboard.press("Tab");
    const tabFocus = await focused(phone);
    const keyboardTips = await eventually(() => tooltips(phone), (texts) => texts.includes("Rename artifact"), { timeoutMs: UI_WAIT, what: "the Rename tooltip after Tab" }).catch(() => tooltips(phone));
    step("the first Tab reaches Rename and shows its tooltip", tabFocus === "Rename artifact" && keyboardTips.includes("Rename artifact"), `focus ${tabFocus}, tooltips ${JSON.stringify(keyboardTips)}`);
    await settle(phone.locator('[data-slot="tooltip-content"]'));
    await shot("phone-keyboard-rename", phone);
    await phone.keyboard.press("Escape");
    await eventually(() => tooltips(phone), (texts) => texts.length === 0, { timeoutMs: UI_WAIT, what: "the Rename tooltip to close" });
    step("Escape on Rename closes only its tooltip", await dialog.isVisible() && new URL(phone.url()).searchParams.has("artifact"), phone.url());
    await phone.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden", timeout: UI_WAIT });
    step("the next Escape closes the dialog and removes ?artifact=", !new URL(phone.url()).searchParams.has("artifact"), phone.url());

    await openByTap();
    const againTips = await tooltips(phone);
    step("a second tap Open shows no tooltip", againTips.length === 0, JSON.stringify(againTips));
    // The controls Tab reaches, counting the one the open focused, keep their order.
    const stops = (await focused(phone)) === "dialog" ? [] : [await focused(phone)];
    while (stops.length < TAB_ORDER.length) {
      await phone.keyboard.press("Tab");
      stops.push(await focused(phone));
    }
    step("Tab walks Rename, Close, the Preview tab, Reload, Copy and Download in order", JSON.stringify(stops) === JSON.stringify(TAB_ORDER), JSON.stringify(stops));
    // The Download tooltip overlaps the bottom of Close, so it closes before the tap.
    await phone.keyboard.press("Escape");
    await eventually(() => tooltips(phone), (texts) => texts.length === 0, { timeoutMs: UI_WAIT, what: "the Download tooltip to close" });
    await dialog.getByRole("button", { name: "Close", exact: true }).tap();
    await dialog.waitFor({ state: "hidden", timeout: UI_WAIT });
    step("Close closes the dialog and removes ?artifact=", !new URL(phone.url()).searchParams.has("artifact"), phone.url());

    await openByTap();
    const artifactUrl = phone.url();
    await phone.reload();
    await rename.waitFor({ timeout: UI_WAIT });
    await settle(dialog);
    const loadFocus = await focused(phone);
    const loadTips = await tooltips(phone);
    step("loading a chat with ?artifact= on a phone shows no tooltip", loadTips.length === 0 && phone.url() === artifactUrl, JSON.stringify(loadTips));
    step("loading a chat with ?artifact= on a phone focuses the dialog, not Rename", loadFocus === "dialog", loadFocus);
    await shot("phone-reload", phone);
  } finally {
    await context.close();
  }

  // The wide panel is no dialog, and hovering Rename there still shows its tooltip.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(chatUrl);
  await reply.getByRole("button", { name: /^Open / }).click();
  const panel = page.getByRole("complementary", { name: "Artifact", exact: true });
  await panel.getByRole("button", { name: "Rename artifact", exact: true }).hover();
  const hoverTips = await eventually(() => tooltips(page), (texts) => texts.includes("Rename artifact"), { timeoutMs: UI_WAIT, what: "the Rename tooltip on hover" }).catch(() => []);
  step("hover on Rename in the wide panel shows its tooltip", hoverTips.includes("Rename artifact"), JSON.stringify(await tooltips(page)));
  await settle(page.locator('[data-slot="tooltip-content"]'));
  const box = await panel.boundingBox();
  await shot("wide-hover-rename", page, { clip: { x: box.x, y: box.y, width: box.width, height: 160 } });
}
