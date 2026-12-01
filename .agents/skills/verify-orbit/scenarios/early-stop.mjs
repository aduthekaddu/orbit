import { eventually } from "../../../../src/lib/eventually.mjs";
import { replyText } from "../../../../scripts/qa/reply-text.mjs";
export default async function earlyStop({ page, origin, step, shot }) {
  const created = await page.request.post(`${origin}/api/chats`);
  const { id } = await created.json();
  await page.goto(`${origin}/c/${id}`);

  const composer = page.getByRole("textbox");
  await composer.fill(`[qa:slow] stop at once ${Date.now()}`);
  await composer.press("Enter");
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.getByRole("button", { name: "Send" }).waitFor({ timeout: 10_000 });

  const replies = page.locator('[data-message-role="assistant"]');
  const live = replies.last();
  const liveText = (await replies.count()) > 0 ? await replyText(live) : "";
  step("Stop lands before the first word", !liveText.includes("word1"), `text at stop "${liveText}"`);
  const liveStopped = await live.locator('[data-reply-end="stopped"]').waitFor({ timeout: 5_000 }).then(() => true, () => false);
  await shot("after-stop");
  step("Stopped shows after an early Stop", liveStopped, `replies=${await replies.count()}`);
  step("Regenerate shows after an early Stop", await live.getByRole("button", { name: "Regenerate" }).isVisible());

  const saved = await eventually(async () => {
    const { messages } = await (await page.request.get(`${origin}/api/chats/${id}`)).json();
    return messages.find(({ message }) => message.role === "assistant")?.message ?? null;
  }, Boolean, { timeoutMs: 5_000, what: "the stopped reply saved in the chat" }).catch(() => null);
  step("the stopped reply is saved", saved !== null, `saved parts ${JSON.stringify(saved?.parts ?? null)}`);

  await page.reload();
  await page.locator("[data-turn-id]").first().waitFor({ timeout: 15_000 });
  await shot("after-reload");
  const count = await replies.count();
  step("one reply after reload", count === 1, `found ${count} replies`);
  step("Stopped survives reload", count > 0 && await replies.last().locator('[data-reply-end="stopped"]').isVisible());

  const regenerate = replies.last().getByRole("button", { name: "Regenerate" });
  const canRegenerate = count > 0 && await regenerate.isVisible();
  step("Regenerate shows after reload", canRegenerate);
  if (!canRegenerate) return;
  await regenerate.click();
  await replies.last().getByText("word3").waitFor({ timeout: 15_000 });
  step("Regenerate after an early Stop streams a reply", true);
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.getByRole("button", { name: "Send" }).waitFor({ timeout: 10_000 });

  await replies.last().getByRole("button", { name: "Regenerate" }).click();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.getByRole("button", { name: "Send" }).waitFor({ timeout: 10_000 });
  const regenerated = replies.last();
  const regeneratedText = await replyText(regenerated);
  const branches = async () => {
    const picker = regenerated.locator("[data-branch-picker]");
    return (await picker.count()) ? (await picker.textContent()).replace(/\s+/g, "") : "none";
  };
  const liveBranches = await branches();
  const regenerateStopped = await regenerated.locator('[data-reply-end="stopped"]').waitFor({ timeout: 5_000 }).then(() => true, () => false);
  await shot("regenerate-stopped");
  step("an early-stopped Regenerate shows Stopped", regenerateStopped && !regeneratedText.includes("word1"),
    `text "${regeneratedText}" branches "${liveBranches}"`);

  await page.reload();
  await page.locator("[data-turn-id]").first().waitFor({ timeout: 15_000 });
  await shot("regenerate-reloaded");
  const reloadedBranches = await branches();
  step("an early-stopped Regenerate keeps Stopped after reload",
    await regenerated.locator('[data-reply-end="stopped"]').isVisible() && await replyText(regenerated) === "" && reloadedBranches === "3/3",
    `branches live "${liveBranches}", after reload "${reloadedBranches}"`);
}
