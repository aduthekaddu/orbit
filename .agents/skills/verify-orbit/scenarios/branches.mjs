export default async function branches({ page, origin, useProvider, step, shot }) {
  const requests = [];
  page.on("request", (request) => {
    if (request.method() !== "POST" || !request.url().endsWith("/api/chat")) return;
    const body = request.postDataJSON();
    const ids = body.messages.map(({ id, role }) => ({ id, role }));
    requests.push(body);
    console.log(JSON.stringify({ trigger: body.trigger, messageId: body.messageId, editMessageId: body.editMessageId, messages: ids }));
  });
  const real = Boolean(process.env.ORBIT_API_KEY);
  const say = (word) => real ? `Reply with the single word ${word}` : `[qa:text] ${word}`;
  const { ORBIT_BASE_URL, ORBIT_API_KEY, ORBIT_MODEL } = process.env;
  await useProvider(ORBIT_BASE_URL && ORBIT_API_KEY && ORBIT_MODEL ? { baseUrl: ORBIT_BASE_URL, apiKey: ORBIT_API_KEY, model: ORBIT_MODEL } : {});
  const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
  await page.goto(`${origin}/c/${id}`);
  const composer = page.getByRole("textbox", { name: "Ask anything" });
  await composer.fill(say("first"));
  await composer.press("Enter");
  const regenerate = page.getByRole("button", { name: "Regenerate", exact: true });
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  const settle = async () => {
    await stop.waitFor({ state: "hidden", timeout: 120_000 });
    await regenerate.last().waitFor({ timeout: 120_000 });
  };
  await settle();
  const storedReplies = async () => (await (await page.request.get(`${origin}/api/chats/${id}`)).json()).messages
    .map((entry) => entry.message ?? entry).filter((message) => message.role === "assistant").map((message) => message.id);
  const [originalReplyId] = await storedReplies();
  const replyPicker = page.locator('[data-message-role="assistant"] [data-branch-picker]').first();
  const promptPicker = page.locator('[data-turn-id] [data-branch-picker]').first();
  await regenerate.click();
  await settle();
  const exists = await replyPicker.getByText("2 / 2", { exact: true }).waitFor({ timeout: 3000 }).then(() => true, () => false);
  await shot("regenerated");
  step("regenerate shows 2 / 2 picker", exists, "no assistant branch picker");
  if (exists) {
    await replyPicker.getByRole("button", { name: "Previous", exact: true }).click();
    step("Previous opens first reply", await replyPicker.getByText("1 / 2", { exact: true }).isVisible() && await page.locator('[data-message-role="assistant"]').first().getAttribute("data-message-id") === originalReplyId);
    await shot("previous");
  }
  await regenerate.first().click();
  await settle();
  const thirdShown = await replyPicker.getByText("3 / 3", { exact: true }).waitFor({ timeout: 3000 }).then(() => true, () => false);
  step("second regenerate shows 3 / 3 picker", thirdShown);
  const newestReplyId = (await storedReplies()).at(-1);
  await composer.fill(say("followup"));
  await composer.press("Enter");
  await settle();
  const view = () => page.evaluate(() => ({
    pickers: [...document.querySelectorAll("[data-branch-picker]")].map((picker) => picker.querySelector(".num")?.textContent.replace(/\s+/g, " ").trim()),
    prompts: [...document.querySelectorAll("[data-turn-id]")].map((turn) => turn.innerText.trim()),
    firstReplyId: document.querySelector('[data-message-role="assistant"]')?.getAttribute("data-message-id") ?? null,
  }));
  const followupShown = (state) => state.prompts.length === 2 && state.prompts[1].includes("followup");
  const original = await view();
  step("follow-up continues the third reply", followupShown(original) && original.firstReplyId === newestReplyId, JSON.stringify(original));
  const prompt = page.locator('[data-turn-id]').first();
  await prompt.hover();
  await prompt.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: "Edit message" }).fill(say("edited"));
  await page.getByRole("button", { name: "Send", exact: true }).first().click();
  await settle();
  await shot("edited");
  const edited = requests.at(-1);
  const originalPromptId = requests[0]?.messages[0]?.id;
  step("edit sends a new user id", edited?.messages.at(-1)?.id !== originalPromptId, `old=${originalPromptId} new=${edited?.messages.at(-1)?.id}`);
  step("edit shows user picker", await promptPicker.getByText("2 / 2", { exact: true }).isVisible().catch(() => false));
  const sent = requests.length;
  await promptPicker.getByRole("button", { name: "Previous", exact: true }).click();
  const beforeReload = await view();
  step("Previous before reload shows the third reply and the follow-up", followupShown(beforeReload) && beforeReload.pickers[1] === "3 / 3" && beforeReload.firstReplyId === newestReplyId, JSON.stringify(beforeReload));
  await page.reload();
  await page.locator('[data-turn-id]').first().waitFor();
  await shot("reloaded");
  step("reload opens last written edit", await page.locator('[data-turn-id]').first().innerText().then(text => text.includes("edited")));
  const tree = await (await page.request.get(`${origin}/api/chats/${id}`)).json();
  const count = tree.messages.length;
  step("tree keeps both prompts and every reply", count === 8 && tree.headId != null, `messages=${count} headId=${tree.headId}`);
  const badPath = [tree.messages.find(({ message }) => message.id === originalPromptId), tree.messages.find(({ message }) => message.id === tree.headId)].map(entry => entry.message);
  const stale = await page.request.post(`${origin}/api/chat`, { data: { id, messages: badPath, trigger: "regenerate-message" } });
  step("missing-link path gets 409", stale.status() === 409, `status=${stale.status()}`);
  const afterStale = await (await page.request.get(`${origin}/api/chats/${id}`)).json();
  step("stale request changes nothing", JSON.stringify(afterStale) === JSON.stringify(tree));
  await promptPicker.getByRole("button", { name: "Previous", exact: true }).click({ timeout: 3000 });
  const afterReload = await view();
  await shot("restored");
  step("original reply picker survives reload", await replyPicker.isVisible());
  step("Previous after reload shows the third reply and the follow-up", followupShown(afterReload) && afterReload.pickers[1] === "3 / 3" && afterReload.firstReplyId === newestReplyId, JSON.stringify(afterReload));
  await replyPicker.getByRole("button", { name: "Previous", exact: true }).click();
  await promptPicker.getByRole("button", { name: "Next", exact: true }).click();
  await promptPicker.getByRole("button", { name: "Previous", exact: true }).click();
  const remembered = await view();
  step("a reply picked after reload stays picked across a prompt switch", remembered.pickers[1] === "2 / 3" && !followupShown(remembered), JSON.stringify(remembered));
  step("switching sends no chat request", requests.length === sent, `requests=${requests.length - sent}`);
  await page.setViewportSize({ width: 390, height: 844 });
  await shot("mobile");
  step("mobile has no horizontal overflow", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
}
