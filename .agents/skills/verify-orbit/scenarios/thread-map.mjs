import { eventually } from "../../../../src/lib/eventually.mjs";

export default async function threadMap({ page, origin, step, shot }) {
  const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
  await page.goto(`${origin}/c/${id}`);
  const composer = page.getByPlaceholder("Ask anything");
  for (const [index, prompt] of ["[qa:plain] one", "[qa:plain] two", "[qa:plain] three"].entries()) {
    await composer.fill(prompt);
    await composer.press("Enter");
    await page.locator('[data-message-role="assistant"]').nth(index).getByText("pong", { exact: true }).waitFor({ timeout: 30_000 });
  }
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden", timeout: 10_000 });
  const turnIds = await page.locator("[data-turn-id]").evaluateAll((elements) => elements.map((element) => element.getAttribute("data-turn-id")));
  const focused = () =>
    page.evaluate(() => {
      const element = document.activeElement;
      return { tag: element?.tagName ?? "", turnId: element?.getAttribute("data-turn-id") ?? null };
    });

  const typed = "first line\nsecond line";
  await composer.click();
  await page.keyboard.type("first line");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("second line");
  await page.keyboard.press("Alt+ArrowUp");
  await page.waitForTimeout(700);
  const inComposer = await focused();
  const text = await composer.inputValue();
  await shot("composer");
  step(
    "Alt+Up in the composer keeps focus in the composer",
    inComposer.tag === "TEXTAREA" && text === typed,
    `focus=${JSON.stringify(inComposer)} text=${JSON.stringify(text)}`,
  );

  await composer.evaluate((element) => element.blur());
  const onPage = await focused();
  const currentIndex = await page
    .locator('nav[aria-label="Prompts in this chat"] ul button')
    .evaluateAll((buttons) => buttons.findIndex((button) => button.getAttribute("aria-current") === "location"));
  await page.keyboard.press("Alt+ArrowUp");
  const afterPage = await eventually(
    focused,
    (state) => currentIndex > 0 && state.turnId === turnIds[currentIndex - 1],
    { timeoutMs: 2_000, what: "Alt+Up to move focus to the previous prompt" },
  ).catch(focused);
  await shot("page");
  step(
    "Alt+Up on the page moves focus to the previous prompt",
    onPage.tag !== "TEXTAREA" && currentIndex > 0 && afterPage.turnId === turnIds[currentIndex - 1],
    `before=${JSON.stringify(onPage)} after=${JSON.stringify(afterPage)} currentIndex=${currentIndex} prompts=${JSON.stringify(turnIds)}`,
  );

  // The outline probe in browse focus-rings blurs a row and focuses it again at once. Blur with no target left the list, so
  // the list closed and, once it faded, took focus from the row with it. A focus that comes back must keep the list open.
  const map = page.locator('nav[aria-label="Prompts in this chat"]');
  const trigger = map.getByRole("button", { name: "Prompts", exact: true });
  await composer.focus();
  for (let presses = 0; presses < 12 && !(await trigger.evaluate((element) => element === document.activeElement)); presses += 1) await page.keyboard.press("Tab");
  await eventually(() => trigger.getAttribute("aria-expanded"), (expanded) => expanded === "true", { timeoutMs: 2_000, what: "the prompt list to open on the trigger's focus" });
  await page.keyboard.press("Tab");
  const refocused = await page.evaluate(async () => {
    const row = document.activeElement;
    const panel = row?.closest("ul")?.parentElement;
    if (!row || !panel || row.tagName !== "BUTTON") return { missing: true, active: `${row?.tagName} ${row?.getAttribute("aria-label") ?? ""}` };
    row.blur();
    row.focus({ focusVisible: true, preventScroll: true });
    // React applies the class change after this task. Reading a style then starts any transition it caused, and each one is waited out.
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    getComputedStyle(panel).visibility;
    await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {})));
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    const style = getComputedStyle(row);
    return { missing: false, kept: document.activeElement === row, visibility: getComputedStyle(panel).visibility, outline: `${style.outlineStyle} ${style.outlineWidth} ${style.outlineOffset}` };
  });
  await shot("row-refocused");
  step(
    "a prompt row keeps keyboard focus and its outline after focus leaves it and returns",
    !refocused.missing && refocused.kept && refocused.visibility === "visible" && refocused.outline === "solid 2px -2px",
    JSON.stringify(refocused),
  );
}
