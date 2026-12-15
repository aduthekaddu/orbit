import { eventually } from "../../../../src/lib/eventually.mjs";

const UI_WAIT = 5_000;

export default async function artifactOpener({ page, origin, step, shot }) {
  await page.setViewportSize({ width: 390, height: 844 });
  const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
  await page.goto(`${origin}/c/${id}`);
  const composer = page.getByPlaceholder("Ask anything");
  await composer.fill("[qa:artifact-multiple]");
  await composer.press("Enter");
  await page.getByRole("button", { name: "Regenerate", exact: true }).waitFor({ timeout: 30_000 });
  await page.reload();

  const buttons = page.locator("[data-artifact-card]").getByRole("button", { name: /^Open / });
  const second = buttons.nth(1);
  const focused = () => second.evaluate((button) => button === document.activeElement);
  await second.waitFor();
  for (let i = 0; i < 30 && !(await focused()); i++) await page.keyboard.press("Shift+Tab");
  step("Shift+Tab reaches the second Open button", await focused());
  await shot("before");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  const preview = page.frameLocator("iframe").getByRole("heading", { name: "Second artifact" });
  await preview.waitFor();
  const url = page.url();

  // The first two cards now share a title. A lookup by label would return the wrong button.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  const title = dialog.getByRole("textbox", { name: "Artifact title" });
  await title.fill("First artifact");
  await title.press("Enter");
  await dialog.getByRole("heading", { name: "First artifact", exact: true }).waitFor();
  await page.reload();
  await preview.waitFor();
  step("Reload reopens the second artifact in a new document", page.url() === url && await dialog.evaluate((node) => node === document.activeElement));
  await shot("reloaded", page, { animations: "disabled" });

  await page.evaluate(() => {
    window.focusAfterClose = [];
    document.addEventListener("focusin", ({ target }) => {
      if (!target.closest('[role="dialog"]')) window.focusAfterClose.push(target);
    });
  });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  step("The first two cards have the same name", await buttons.first().getAttribute("aria-label") === await second.getAttribute("aria-label"));
  const readStops = () => second.evaluate((button) => window.focusAfterClose.map((node) =>
    node === button ? "second Open" : node.getAttribute("aria-label") || node.tagName,
  ));
  const stops = await eventually(readStops, (list) => list.length > 0, { timeoutMs: UI_WAIT, what: "focus after the sheet closes" });
  step("Escape returns directly to the replacement second Open button", await focused() && stops.join() === "second Open", JSON.stringify(stops));
  await shot("closed");

  await page.goto(url);
  await preview.waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  const target = await eventually(() => page.evaluate(() => document.activeElement.tagName), (tag) => tag !== "BODY", {
    timeoutMs: UI_WAIT, what: "focus after closing a direct link",
  });
  step("A direct link keeps the composer as its return target", await composer.evaluate((node) => node === document.activeElement), target);
}
