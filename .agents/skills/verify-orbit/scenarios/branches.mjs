import { eventually } from "../../../../src/lib/eventually.mjs";

// What holds keyboard focus: a control in a prompt or a reply, named by its label, or the page body.
const focusAt = (page) => page.evaluate(() => {
  const element = document.activeElement;
  if (!element || element === document.body) return "body";
  const place = element.closest("[data-turn-id]") ? "prompt" : element.closest('[data-message-role="assistant"]') ? "reply" : "page";
  return `${place} ${element.getAttribute("aria-label") ?? element.textContent.trim()}`;
});

// A switch shows another message in the picker's place. Focus stays in its picker, on the other arrow once the
// pressed one is disabled.
async function pressArrow(page, picker, arrow, expected) {
  await picker.getByRole("button", { name: arrow, exact: true }).focus();
  await page.keyboard.press("Enter");
  return eventually(() => focusAt(page), (at) => at === expected, { timeoutMs: 3_000, what: `focus on ${expected}` }).catch(() => focusAt(page));
}

export default async function branches({ page, origin, useProvider, step, shot }) {
  const requests = [];
  page.on("request", (request) => {
    if (request.method() !== "POST" || !request.url().endsWith("/api/chat")) return;
    const body = request.postDataJSON();
    const ids = body.messages.map(({ id, role }) => ({ id, role }));
    requests.push(body);
    console.log(JSON.stringify({ trigger: body.trigger, messageId: body.messageId, editMessageId: body.editMessageId, messages: ids }));
  });
  const { ORBIT_BASE_URL, ORBIT_API_KEY, ORBIT_MODEL } = process.env;
  await useProvider(ORBIT_BASE_URL && ORBIT_API_KEY && ORBIT_MODEL ? { baseUrl: ORBIT_BASE_URL, apiKey: ORBIT_API_KEY, model: ORBIT_MODEL } : {});
  const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
  await page.goto(`${origin}/c/${id}`);
  await page.getByRole("textbox").fill(process.env.ORBIT_API_KEY ? "Reply with the single word first" : "[qa:text] first");
  await page.getByRole("textbox").press("Enter");
  const regenerate = page.getByRole("button", { name: "Regenerate", exact: true });
  await regenerate.waitFor({ timeout: 120_000 });
  const originalTree = await (await page.request.get(`${origin}/api/chats/${id}`)).json();
  const originalReply = originalTree.messages.find(entry => (entry.message ?? entry).role === "assistant");
  const originalReplyId = (originalReply?.message ?? originalReply)?.id;
  await regenerate.click();
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden", timeout: 120_000 });
  await regenerate.waitFor();
  const picker = page.locator('[data-message-role="assistant"] [data-branch-picker]');
  const exists = await picker.getByText("2 / 2", { exact: true }).waitFor({ timeout: 3000 }).then(() => true, () => false);
  await shot("regenerated");
  step("regenerate shows 2 / 2 picker", exists, "no assistant branch picker");
  if (exists) {
    await picker.getByRole("button", { name: "Previous", exact: true }).click();
    step("Previous opens first reply", await picker.getByText("1 / 2", { exact: true }).isVisible() && await page.locator('[data-message-role="assistant"]').getAttribute("data-message-id") === originalReplyId);
    await shot("previous");
    const onPrevious = await pressArrow(page, picker, "Next", "reply Previous");
    step("Enter on the reply's Next shows 2 / 2 and moves focus to Previous", onPrevious === "reply Previous" && await picker.getByText("2 / 2", { exact: true }).isVisible(), `focus ${onPrevious}`);
    await shot("keyboard-next");
    const onNext = await pressArrow(page, picker, "Previous", "reply Next");
    step("Enter on the reply's Previous shows 1 / 2 and moves focus to Next", onNext === "reply Next" && await picker.getByText("1 / 2", { exact: true }).isVisible(), `focus ${onNext}`);
  }
  const prompt = page.locator('[data-turn-id]').first();
  await prompt.hover();
  await prompt.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: "Edit message" }).fill(process.env.ORBIT_API_KEY ? "Reply with the single word edited" : "[qa:text] edited");
  await page.getByRole("button", { name: "Send", exact: true }).first().click();
  await regenerate.waitFor({ timeout: 120_000 });
  await shot("edited");
  const edited = requests.at(-1);
  const original = requests[0]?.messages[0]?.id;
  step("edit sends a new user id", edited?.messages.at(-1)?.id !== original, `old=${original} new=${edited?.messages.at(-1)?.id}`);
  step("edit shows user picker", await page.locator('[data-turn-id] [data-branch-picker]').getByText("2 / 2", { exact: true }).isVisible().catch(() => false));
  const promptPicker = page.locator("[data-turn-id] [data-branch-picker]");
  const onPromptNext = await pressArrow(page, promptPicker, "Previous", "prompt Next");
  step("Enter on the prompt's Previous shows 1 / 2 and moves focus to Next", onPromptNext === "prompt Next" && await promptPicker.getByText("1 / 2", { exact: true }).isVisible(), `focus ${onPromptNext}`);
  const onPromptPrevious = await pressArrow(page, promptPicker, "Next", "prompt Previous");
  step("Enter on the prompt's Next shows 2 / 2 and moves focus to Previous", onPromptPrevious === "prompt Previous" && await promptPicker.getByText("2 / 2", { exact: true }).isVisible(), `focus ${onPromptPrevious}`);
  await page.reload();
  await page.locator('[data-turn-id]').first().waitFor();
  await shot("reloaded");
  step("reload opens last written edit", await page.locator('[data-turn-id]').first().innerText().then(text => text.includes("edited")));
  const tree = await (await page.request.get(`${origin}/api/chats/${id}`)).json();
  const count = tree.messages.length;
  step("tree keeps both prompts and all replies", count === 5 && tree.headId != null, `messages=${count} headId=${tree.headId}`);
  const badPath = [tree.messages.find(({ message }) => message.id === original), tree.messages.find(({ message }) => message.id === tree.headId)].map(entry => entry.message);
  const stale = await page.request.post(`${origin}/api/chat`, { data: { id, messages: badPath, trigger: "regenerate-message" } });
  step("missing-link path gets 409", stale.status() === 409, `status=${stale.status()}`);
  const afterStale = await (await page.request.get(`${origin}/api/chats/${id}`)).json();
  step("stale request changes nothing", JSON.stringify(afterStale) === JSON.stringify(tree));
  await page.locator('[data-turn-id] [data-branch-picker]').getByRole("button", { name: "Previous", exact: true }).click({ timeout: 3000 });
  step("original reply picker survives reload", await page.locator('[data-message-role="assistant"] [data-branch-picker]').isVisible());
  step("restored branch shows original reply", await page.locator('[data-message-role="assistant"]').getAttribute("data-message-id") === originalReplyId);
  await page.setViewportSize({ width: 390, height: 844 });
  await shot("mobile");
  step("mobile has no horizontal overflow", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
}
