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

  // The outline probe in browse focus-rings blurs a row and focuses it again at once. A blur with no target inside the map
  // closes the list, and a row that gets focus again would sit in a closing list and lose focus when it hides. A focus that
  // comes back must keep the list open. The pointer rests away from the rail, so only focus can keep the list visible.
  await page.mouse.move(0, 0);
  const map = page.locator('nav[aria-label="Prompts in this chat"]');
  const trigger = map.getByRole("button", { name: "Prompts", exact: true });
  const firstRow = map.locator("ul button").first();
  const rowFocused = () => firstRow.evaluate((element) => element === document.activeElement);
  const tabToTrigger = async () => {
    await composer.focus();
    for (let presses = 0; presses < 12 && !(await trigger.evaluate((element) => element === document.activeElement)); presses += 1) await page.keyboard.press("Tab");
  };
  await tabToTrigger();
  await firstRow.waitFor({ state: "visible", timeout: 2_000 });
  await page.keyboard.press("Tab");
  const tabbed = await eventually(rowFocused, (focused) => focused, { timeoutMs: 2_000, what: "Tab to move focus to the first prompt row" }).catch(() => false);
  await firstRow.evaluate(async (row) => {
    row.blur();
    row.focus({ focusVisible: true, preventScroll: true });
    // React applies the state change after this task and before the next frame.
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  });
  // Wait only for the list's own transitions, the ones its class change started.
  const settled = await eventually(
    () =>
      firstRow.evaluate((row) => {
        const panel = row.closest("ul")?.parentElement;
        const style = getComputedStyle(row);
        return {
          transitions: panel?.getAnimations().length ?? -1,
          kept: document.activeElement === row,
          expanded: document.querySelector('nav[aria-label="Prompts in this chat"] button[aria-label="Prompts"]')?.getAttribute("aria-expanded"),
          visibility: panel ? getComputedStyle(panel).visibility : null,
          outline: `${style.outlineStyle} ${style.outlineWidth} ${style.outlineOffset}`,
        };
      }),
    (state) => state.transitions === 0,
    { timeoutMs: 3_000, what: "the prompt list's transitions to end" },
  );
  await shot("row-refocused");
  step(
    "a prompt row keeps keyboard focus and its outline after focus leaves it and returns",
    tabbed && settled.kept && settled.expanded === "true" && settled.visibility === "visible" && settled.outline === "solid 2px -2px",
    JSON.stringify({ tabbed, ...settled }),
  );

  // Escape closes the list and returns focus to the trigger. The list fades out for a moment, and a Tab in that moment must
  // not land on a row that is about to hide and take the focus with it. The trigger is the last Tab stop on the page, so Tab leaves it.
  await trigger.focus();
  await eventually(() => trigger.getAttribute("aria-expanded"), (expanded) => expanded === "true", { timeoutMs: 2_000, what: "the prompt list to open on the trigger's focus" });
  await page.keyboard.press("Escape");
  await page.keyboard.press("Tab");
  const afterEscape = await page.evaluate(() => {
    const active = document.activeElement;
    return { tag: active?.tagName ?? "", label: active?.getAttribute("aria-label") ?? "", inList: Boolean(active?.closest('nav[aria-label="Prompts in this chat"] ul')) };
  });
  step("Tab right after Escape skips the prompt rows of the closing list", !afterEscape.inList, JSON.stringify(afterEscape));
}
