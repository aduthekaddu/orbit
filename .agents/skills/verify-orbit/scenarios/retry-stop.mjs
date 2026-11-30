import { eventually } from "../../../../src/lib/eventually.mjs";
import { replyText } from "../../../../scripts/qa/reply-text.mjs";
export default async function retryStop({ page, origin, step, shot }) {
  const created = await page.request.post(`${origin}/api/chats`);
  const { id } = await created.json();
  await page.goto(`${origin}/c/${id}`);

  const composer = page.getByRole("textbox");
  await composer.fill(`[qa:fail-first] hello ${Date.now()}`);
  await composer.press("Enter");

  const retry = page.getByRole("button", { name: "Retry" });
  await retry.waitFor({ timeout: 30_000 });
  step("first send shows Retry", true);

  await retry.click();
  const reply = page.locator('[data-message-role="assistant"]').last();
  await reply.getByText("word3").waitFor({ timeout: 15_000 });
  await shot("before-stop");

  await page.getByRole("button", { name: "Stop" }).click();
  const ended = await page.getByRole("button", { name: "Send" }).waitFor({ timeout: 3_000 }).then(() => true, () => false);
  const seen = await replyText(reply);
  const stopped = reply.locator('[data-reply-end="stopped"]');
  await stopped.waitFor({ timeout: 5_000 });
  step("Stop ends the stream early", ended && !seen.includes("word50"), `ended=${ended} text "${seen}"`);
  step("focus returns to the composer after Stop", await composer.evaluate((element) => element === document.activeElement));
  step("reply text visible at stop", seen.includes("word3"), `text was "${seen}"`);

  await eventually(async () => {
    const { messages } = await (await page.request.get(`${origin}/api/chats/${id}`)).json();
    return messages.some(({ message }) => message.role === "assistant");
  }, Boolean, { timeoutMs: 5_000, what: "the stopped reply saved in the chat" });
  await page.reload();
  await page.locator('[data-turn-id]').first().waitFor({ timeout: 15_000 });
  const saved = page.locator('[data-message-role="assistant"]');
  const savedText = (await saved.count()) > 0 ? await replyText(saved.last()) : "";
  await shot("after-reload");
  step("reply text survives reload", savedText.includes(seen), `before stop "${seen}", after reload "${savedText}"`);
  step("Stopped survives reload", await saved.last().locator('[data-reply-end="stopped"]').isVisible());
  step("one reply after reload", (await saved.count()) === 1, `found ${await saved.count()} replies`);

  // Escape in the composer is a second Stop, so it has to end the reply on the server too. A stop that only drops the
  // browser's request leaves the server writing, and the next send gets 409.
  await composer.fill(`[qa:slow] escape ${Date.now()}`);
  await composer.press("Enter");
  const live = page.locator('[data-message-role="assistant"]').last();
  await live.getByText("word3").waitFor({ timeout: 15_000 });
  await composer.press("Enter");
  const draft = await composer.inputValue();
  step("Enter during a reply leaves the draft unchanged", draft === "", `draft was ${JSON.stringify(draft)}`);
  await composer.fill("");
  await composer.press("Escape");
  const escaped = await live.locator('[data-reply-end="stopped"]').waitFor({ timeout: 5_000 }).then(() => true, () => false);
  step("Escape stops the reply and shows Stopped", escaped);
  await page.getByRole("button", { name: "Send" }).waitFor({ timeout: 5_000 }).catch(() => {});
  await composer.fill(`[qa:plain] after escape ${Date.now()}`);
  await composer.press("Enter");
  const answered = await page.locator('[data-message-role="assistant"]').last().getByText("pong").waitFor({ timeout: 15_000 }).then(() => true, () => false);
  const refused = await page.getByText("A reply is still running.").count();
  await shot("after-escape");
  step("the next message sends after Escape", answered && refused === 0, `answered=${answered} refused=${refused}`);
}
