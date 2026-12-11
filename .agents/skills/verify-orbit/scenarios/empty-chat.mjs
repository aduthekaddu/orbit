// The four starter chips that stage 27 removed; none of them may come back.
const STARTERS = ["Make a table", "Explain code", "Summarize", "Brainstorm"];

async function count(locator) {
  return locator.count().catch(() => 0);
}

export default async function emptyChat({ page, origin, step, shot }) {
  // An older chat, so the empty chat has a recent chat to list.
  const older = (await (await page.request.post(`${origin}/api/chats`)).json()).id;
  const created = await page.request.post(`${origin}/api/chats`);
  const { id } = await created.json();
  const chatUrl = `${origin}/c/${id}`;
  await page.goto(chatUrl);
  await page.getByRole("textbox").waitFor({ timeout: 10_000 });

  const nav = page.locator("aside nav");
  step("sidebar shows Untitled for the new chat", (await count(nav.getByRole("link", { name: "Untitled" }))) > 0, "no Untitled link");
  step("sidebar has no chat named New chat", (await count(nav.getByRole("link", { name: "New chat" }))) === 0, "a chat link says New chat");

  await page.keyboard.press("Control+K");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.waitFor({ timeout: 5_000 });
  // The palette opens at once and its list follows when its code arrives.
  await palette.getByRole("option", { name: "Untitled" }).first().waitFor({ timeout: 10_000 }).catch(() => {});
  step("palette lists the new chat as Untitled", (await count(palette.getByRole("option", { name: "Untitled" }))) > 0, "no Untitled option");
  await page.keyboard.press("Escape");
  await palette.waitFor({ state: "hidden", timeout: 2_000 });

  const composer = page.getByPlaceholder("Ask anything");
  step("composer placeholder is Ask anything", (await count(composer)) === 1, "no Ask anything placeholder");

  const found = [];
  for (const label of STARTERS) {
    if ((await count(page.getByRole("button", { name: label, exact: true }))) > 0) found.push(label);
  }
  step("no starter chips show", found.length === 0, `found ${found.join(", ")}`);
  const recents = page.getByRole("navigation", { name: "Recent chats" }).getByRole("link");
  const hrefs = await recents.evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  step("recent chats list at most three other chats, the older one among them", hrefs.length > 0 && hrefs.length <= 3 && hrefs.includes(`/c/${older}`) && !hrefs.includes(`/c/${id}`), JSON.stringify(hrefs));
  await shot("recents");

  const phone = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.addCookies(await page.context().cookies());
  const mobile = await phone.newPage();
  await mobile.goto(chatUrl);
  await mobile.getByRole("textbox").waitFor({ timeout: 10_000 });
  const rows = mobile.getByRole("navigation", { name: "Recent chats" }).getByRole("link");
  await rows.first().waitFor({ timeout: 15_000 });
  const heights = (await rows.evaluateAll((links) => links.map((link) => link.getBoundingClientRect().height))).map(Math.round);
  // The prototype's empty chat reads New chat in its header. The sidebar says Untitled for the same chat so the list does not repeat the New chat button.
  step("phone header shows New chat", (await count(mobile.getByRole("heading", { name: "New chat", exact: true }))) === 1, "header is not New chat");
  step("recent chats are 40px rows on a phone", heights.length > 0 && heights.every((height) => height >= 40), `heights ${heights.join(", ")}`);
  await shot("phone-390x844", mobile);
  // A draft has no row in the list yet and reads New chat too, on a phone and on a desktop.
  await mobile.goto(`${origin}/new`);
  await mobile.waitForURL(/\/c\/[^/?]+/, { timeout: 15_000 });
  await mobile.getByRole("textbox").waitFor({ timeout: 10_000 });
  step("phone header of a draft shows New chat", (await count(mobile.getByRole("heading", { name: "New chat", exact: true }))) === 1, "header is not New chat");
  await page.goto(`${origin}/new`);
  await page.waitForURL(/\/c\/[^/?]+/, { timeout: 15_000 });
  await page.getByRole("textbox").waitFor({ timeout: 10_000 });
  step("desktop header of a draft shows New chat", (await count(page.getByRole("heading", { name: "New chat", exact: true }))) === 1, "header is not New chat");
  await phone.close();
  for (const chat of [id, older]) {
    const removed = await page.request.delete(`${origin}/api/chats/${chat}`);
    step(`chat ${chat === id ? "opened" : "listed"} is deleted`, removed.status() === 204, `HTTP ${removed.status()}`);
  }
}
