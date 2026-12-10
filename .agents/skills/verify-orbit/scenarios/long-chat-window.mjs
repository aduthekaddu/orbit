import { eventually } from "../../../../src/lib/eventually.mjs";

const TURNS = 12;
const ARTIFACT_TURN = 1;
const TALL_TURN = 3;
const TALL_PROMPT = ["[qa:markdown] a prompt that folds", ...Array.from({ length: 100 }, (_, line) => `line ${line + 1} of the prompt`)].join("\n");

const mounted = (page) => page.locator("[data-message-id]").count();

// The scroll container is the nearest ancestor of a message that scrolls.
const scroller = (page) =>
  page.locator("[data-message-id]").first().evaluateHandle((element) => {
    for (let node = element.parentElement; node; node = node.parentElement) {
      if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node;
    }
    return document.scrollingElement;
  });

async function topOf(page, messageId) {
  return page.evaluate((id) => document.querySelector(`[data-message-id="${id}"]`)?.getBoundingClientRect().top ?? null, messageId);
}

// The reply's end sits below the top of the thread and clear of the dock's fade, which starts 24px above the composer.
// The reader settles on the end after the first paint, so this waits for it.
const endOnScreen = (page, messageId) =>
  eventually(
    () =>
      page.evaluate((id) => {
        const box = document.querySelector(`[data-message-id="${id}"]`)?.getBoundingClientRect();
        const fade = document.querySelector("[data-composer-dock]")?.firstElementChild?.getBoundingClientRect();
        const top = document.querySelector("[data-message-id]")?.closest("[class*='overflow-y-auto']")?.getBoundingClientRect().top ?? 0;
        return Boolean(box && fade) && box.bottom > top && box.bottom <= fade.top + 2;
      }, messageId),
    Boolean,
    { timeoutMs: 5_000, what: "the reply's end to clear the composer's fade" },
  ).then(() => true, () => false);

export default async function longChatWindow({ page, origin, step, shot }) {
  const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
  await page.goto(`${origin}/c/${id}`);
  const composer = page.getByPlaceholder("Ask anything");
  for (let turn = 0; turn < TURNS; turn += 1) {
    await composer.fill(turn === TALL_TURN ? TALL_PROMPT : turn === ARTIFACT_TURN ? "[qa:artifact-html] a page" : `[qa:markdown] question ${turn}`);
    await composer.press("Enter");
    const reply = page.locator('[data-message-role="assistant"]').nth(turn);
    if (turn === ARTIFACT_TURN) await reply.getByText("Artifact HTML").first().waitFor({ timeout: 30_000 });
    else await reply.getByRole("heading", { name: "Deploy Orbit to a small server" }).waitFor({ timeout: 30_000 });
    await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden", timeout: 10_000 });
  }
  const saved = TURNS * 2;
  const ids = await page.locator("[data-message-id]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-message-id")));
  step("the chat sent in this session shows every message", ids.length === saved, `${ids.length} of ${saved}`);

  await page.reload();
  await page.locator(`[data-message-id="${ids.at(-1)}"]`).waitFor({ timeout: 15_000 });
  const opened = await mounted(page);
  step(
    "a reloaded long chat mounts only its latest messages",
    opened > 0 && opened <= saved / 2 && (await page.locator(`[data-message-id="${ids[0]}"]`).count()) === 0,
    `${opened} of ${saved} mounted`,
  );
  step("the reply at the end of the chat is on screen above the composer", await endOnScreen(page, ids.at(-1)));
  await shot("opened");
  const earlier = page.getByRole("button", { name: "Earlier messages", exact: true });
  step("a reloaded long chat offers its earlier messages as a button", (await earlier.count()) === 1);

  const view = await scroller(page);
  const anchorId = await page.locator("[data-message-id]").first().getAttribute("data-message-id");
  const before = await view.evaluate((element, messageId) => {
    element.scrollTo({ top: 0 });
    return document.querySelector(`[data-message-id="${messageId}"]`)?.getBoundingClientRect().top ?? null;
  }, anchorId);
  await eventually(() => mounted(page), (count) => count > opened, { timeoutMs: 10_000, what: "earlier messages to mount when the reader scrolls up" });
  await eventually(() => mounted(page), (count) => count === saved, { timeoutMs: 15_000, what: "every message to mount at the top" });
  step("scrolling up reaches the first prompt", (await page.locator(`[data-message-id="${ids[0]}"]`).count()) === 1);
  const after = await topOf(page, anchorId);
  step("messages mounted above the reader do not move what is on screen", before !== null && after !== null && Math.abs(before - after) <= 2, `top ${before} then ${after}`);

  step("the button is gone once every message is mounted", (await earlier.count()) === 0);

  await page.reload();
  await page.locator(`[data-message-id="${ids.at(-1)}"]`).waitFor({ timeout: 15_000 });
  await earlier.focus();
  // Focus scrolls the button into view, near enough for the scroll observer. A focused button is the keyboard
  // reader's own control, so nothing mounts until it is pressed and it keeps focus meanwhile.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const beforePress = { mounted: await mounted(page), focused: await page.evaluate(() => document.activeElement?.textContent?.trim() ?? null) };
  step("focusing Earlier messages mounts nothing until it is pressed", beforePress.mounted === opened && beforePress.focused === "Earlier messages", JSON.stringify({ ...beforePress, opened }));
  await page.keyboard.press("Enter");
  await eventually(() => mounted(page), (count) => count > opened, { timeoutMs: 10_000, what: "the Earlier messages button to mount earlier messages" });
  const landed = await eventually(
    () => page.evaluate(() => document.activeElement?.getAttribute("data-turn-id") ?? null),
    (turn) => turn !== null,
    { timeoutMs: 5_000, what: "focus to move to the first earlier prompt" },
  ).catch(() => null);
  step("the button mounts earlier messages and moves focus to the first of them", landed !== null && ids.indexOf(landed) >= 0 && ids.indexOf(landed) < ids.length - opened, `focus on ${landed}`);

  await page.reload();
  await page.locator(`[data-message-id="${ids.at(-1)}"]`).waitFor({ timeout: 15_000 });
  const reopened = await mounted(page);
  const prompts = page.locator('nav[aria-label="Prompts in this chat"] ul button');
  await page.locator('nav[aria-label="Prompts in this chat"]').hover();
  await prompts.first().click();
  await eventually(
    () => page.evaluate(() => document.activeElement?.getAttribute("data-turn-id") ?? null),
    (turn) => turn === ids[0],
    { timeoutMs: 10_000, what: "the first prompt to take focus" },
  ).then(
    () => step("picking the first prompt in the map mounts it and moves focus to it", true),
    (error) => step("picking the first prompt in the map mounts it and moves focus to it", false, String(error?.message ?? error)),
  );
  step("the map jump mounted the earlier messages", (await mounted(page)) > reopened, `${reopened} then ${await mounted(page)}`);

  await page.goto(`${origin}/c/${id}?m=${ids[1]}`);
  await page.locator(`[data-message-id="${ids[1]}"]`).waitFor({ timeout: 15_000 });
  const centered = await eventually(
    () => page.evaluate((messageId) => {
      const box = document.querySelector(`[data-message-id="${messageId}"]`)?.getBoundingClientRect();
      return box ? box.bottom > 0 && box.top < innerHeight : false;
    }, ids[1]),
    Boolean,
    { timeoutMs: 10_000, what: "a search hit to scroll into view" },
  ).catch(() => false);
  step("a search hit in an old message is mounted and on screen", centered === true);
  await shot("search-hit");

  const stored = await (await page.request.get(`${origin}/api/chats/${id}/artifacts`)).json();
  const artifact = Object.keys(stored.artifacts)[0];
  await page.goto(`${origin}/c/${id}?artifact=${encodeURIComponent(artifact)}`);
  const panel = page.getByRole("complementary", { name: "Artifact" });
  step("an artifact link to an old reply opens its panel", await panel.waitFor({ timeout: 15_000 }).then(() => true, () => false), artifact);
  await shot("artifact-link");

  await page.goto(`${origin}/c/${id}`);
  await page.locator(`[data-message-id="${ids.at(-1)}"]`).waitFor({ timeout: 15_000 });
  await eventually(() => mounted(page), (count) => count < saved, { timeoutMs: 5_000, what: "a reloaded chat to mount its latest messages" });
  await scroller(page).then((view) => view.evaluate((element) => element.scrollTo({ top: 0 })));
  await eventually(() => mounted(page), (count) => count === saved, { timeoutMs: 15_000, what: "every message to mount at the top" });
  const forkTurn = page.locator("[data-turn-id]").nth(TURNS - 4);
  await forkTurn.hover();
  await forkTurn.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: "Edit message" }).fill("[qa:text] edited");
  await page.getByRole("button", { name: "Send", exact: true }).first().click();
  const picker = page.locator("[data-turn-id] [data-branch-picker]");
  await picker.getByText("2 / 2", { exact: true }).waitFor({ timeout: 30_000 });
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden", timeout: 10_000 });
  const forked = await mounted(page);
  step("an edited prompt opens its branch with a window, not every message", forked < (TURNS - 3) * 2, `${forked} mounted of ${(TURNS - 3) * 2}`);
  await picker.getByRole("button", { name: "Previous", exact: true }).click();
  await page.locator(`[data-message-id="${ids.at(-1)}"]`).waitFor({ timeout: 10_000 });
  const switched = await mounted(page);
  step("switching to the longer sibling branch mounts only its latest messages", switched <= saved / 2 && (await page.locator(`[data-message-id="${ids[0]}"]`).count()) === 0, `${switched} of ${saved} mounted`);
}
