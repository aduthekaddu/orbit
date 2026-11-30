import { eventually } from "../../../../src/lib/eventually.mjs";

const isSend = (response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/chat";
const CHANGED = "The chat changed. Reload and try again.";

async function savedPath(page, origin, id) {
  const { messages } = await (await page.request.get(`${origin}/api/chats/${id}`)).json();
  return messages.map(({ parentId, message }) => ({
    id: message.id, parentId, role: message.role,
    text: (message.parts ?? []).filter((part) => part.type === "text").map((part) => part.text).join(""),
    files: (message.parts ?? []).filter((part) => part.type === "file").map((part) => part.filename),
  }));
}

// Sends from the composer with Enter or the Send button and reports the status, the ids the request carried, and which of them the chat had saved.
async function send(page, origin, id, text, { click = false } = {}) {
  const before = new Set((await savedPath(page, origin, id)).map((message) => message.id));
  const composer = page.getByRole("textbox");
  const answered = page.waitForResponse(isSend, { timeout: 30_000 });
  if (text !== null) await composer.fill(text);
  if (click) await page.getByRole("button", { name: "Send", exact: true }).click();
  else await composer.press("Enter");
  const response = await answered;
  const carried = (response.request().postDataJSON()?.messages ?? []).map((message) => `${message.role}:${before.has(message.id) ? "saved" : "new"}`);
  const body = response.ok() ? "" : await response.text().catch(() => "");
  return { status: response.status(), carried, body };
}

const pongAfter = (page, prompt) => page.locator('[data-message-role="assistant"]').last().getByText("pong")
  .waitFor({ timeout: 20_000 }).then(async () => {
    const turns = await page.locator("[data-turn-id]").allInnerTexts();
    return turns.at(-1)?.includes(prompt) ?? false;
  }, () => false);

// The saved reply to `prompt` hangs under that prompt's row, so an earlier "pong" cannot pass for it.
async function replySaved(page, origin, id, prompt) {
  const answered = (path) => {
    const saved = path.find((message) => message.role === "user" && message.text === prompt);
    return Boolean(saved) && path.some((message) => message.role === "assistant" && message.parentId === saved.id && message.text.includes("pong"));
  };
  return eventually(() => savedPath(page, origin, id), answered, { timeoutMs: 20_000, what: `the reply to ${prompt} saved under it` })
    .then(() => true, () => false);
}

const painted = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const shown = (locator, timeout = 15_000) => locator.first().waitFor({ timeout }).then(() => true, () => false);

// A refused send that saved nothing leaves the thread at once and goes back to the composer with the reason. The reason
// is read after the thread settled and painted, since taking the only prompt off an empty chat swaps the composer.
async function takenBack(page, { turns, text, reason, file = null }) {
  const restored = await eventually(() => page.getByRole("textbox").inputValue(), (value) => value === text, { timeoutMs: 15_000, what: "the refused text back in the composer" })
    .then(() => true, () => false);
  await painted(page);
  const reasonShown = await page.getByText(reason, { exact: true }).count() > 0;
  await painted(page);
  const reasonKept = reasonShown && await page.getByText(reason, { exact: true }).count() > 0;
  const onScreen = await page.locator("[data-turn-id]").count();
  const kept = await page.getByRole("textbox").inputValue();
  const retry = await page.getByRole("button", { name: "Retry" }).count();
  const chip = file === null || await shown(page.getByText(file, { exact: true }), 5_000);
  return {
    ok: restored && reasonKept && onScreen === turns && kept === text && retry === 0 && chip,
    detail: `composer restored ${restored}, reason shown after the thread settled ${reasonKept}, prompts on screen ${onScreen} of ${turns}, composer holds ${kept.length} of ${text.length} characters, Retry buttons ${retry}, file chip ${chip}`,
  };
}

export default async function refusedSend({ page, origin, step, shot }) {
  const created = await page.request.post(`${origin}/api/chats`);
  const { id } = await created.json();
  await page.goto(`${origin}/c/${id}`);
  let sends = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/chat") sends++;
  });

  // The first refusal in an empty chat removes its only prompt, which swaps the empty-state composer for the thread's.
  const emptyChat = await (await page.request.post(`${origin}/api/chats`)).json();
  await page.goto(`${origin}/c/${emptyChat.id}`);
  const huge = "word ".repeat(12_000);
  const emptyRefused = await send(page, origin, emptyChat.id, huge);
  const backEmpty = await takenBack(page, { turns: 0, text: huge, reason: "Message is too long." });
  step("the first refusal in an empty chat keeps its reason after the empty composer is swapped", emptyRefused.status === 413 && backEmpty.ok, `status ${emptyRefused.status}, ${backEmpty.detail}`);
  await shot("empty-refused");
  const emptyRetyped = `[qa:plain] after the first refusal ${Date.now()}`;
  const emptyNext = await send(page, origin, emptyChat.id, emptyRetyped);
  step("a new message in that chat gets a reply", emptyNext.status === 200 && await pongAfter(page, emptyRetyped), `status ${emptyNext.status} ${emptyNext.body}`);
  await page.goto(`${origin}/c/${id}`);

  const first = `[qa:plain] first ${Date.now()}`;
  await send(page, origin, id, first);
  step("the first message gets a reply", await pongAfter(page, first), "no pong after the first message");

  const long = "word ".repeat(12_000);
  const tooLong = await send(page, origin, id, long);
  step("a message over the limit is refused with 413", tooLong.status === 413, `status ${tooLong.status}`);
  const back413 = await takenBack(page, { turns: 1, text: long, reason: "Message is too long." });
  step("the refused message goes back to the composer with the reason, and leaves the thread", back413.ok, back413.detail);
  await shot("too-long");

  const sendsBefore = sends;
  await page.getByRole("textbox").fill("");
  await page.getByRole("textbox").press("Enter");
  await painted(page);
  const turnsAfterEmpty = await page.locator("[data-turn-id]").count();
  step("Enter in an empty composer sends nothing", sends === sendsBefore && turnsAfterEmpty === 1, `requests ${sends - sendsBefore}, prompts on screen ${turnsAfterEmpty}`);

  const retyped = `[qa:plain] after the refusal ${Date.now()}`;
  const next = await send(page, origin, id, retyped);
  await shot("after-too-long");
  step("a new message after a 413 gets a reply without a reload", next.status === 200 && await pongAfter(page, retyped), `status ${next.status} ${next.body}, request carried ${next.carried.join(",")}`);
  step("the reply after a 413 is saved under the new message", await replySaved(page, origin, id, retyped), `saved ${JSON.stringify(await savedPath(page, origin, id))}`);
  step("no 'The chat changed' after a 413", await page.getByText(CHANGED).count() === 0);

  // A refusal on one branch must not come back when the thread returns to that branch.
  const picker = page.locator('[data-message-role="assistant"] [data-branch-picker]');
  const regenerate = page.locator('[data-message-role="assistant"]').last().getByRole("button", { name: "Regenerate", exact: true });
  await regenerate.waitFor({ timeout: 15_000 });
  const regenerated = page.waitForResponse(isSend, { timeout: 30_000 });
  await regenerate.click();
  const regeneratedStatus = (await regenerated).status();
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden", timeout: 20_000 });
  const twoReplies = await shown(picker.getByText("2 / 2", { exact: true }), 20_000);
  step("Regenerate makes a second branch", regeneratedStatus === 200 && twoReplies, `status ${regeneratedStatus}, pickers ${JSON.stringify(await picker.allInnerTexts())}`);
  const branchRefused = await send(page, origin, id, long);
  const backBranch = await takenBack(page, { turns: 2, text: long, reason: "Message is too long." });
  step("a 413 on the second branch goes back to the composer", branchRefused.status === 413 && backBranch.ok, `status ${branchRefused.status}, ${backBranch.detail}`);
  await picker.getByRole("button", { name: "Previous", exact: true }).click();
  await shown(picker.getByText("1 / 2", { exact: true }), 5_000);
  const onFirst = `[qa:plain] on the first branch ${Date.now()}`;
  const firstBranch = await send(page, origin, id, onFirst);
  step("a message on the first branch gets a reply", firstBranch.status === 200 && await pongAfter(page, onFirst), `status ${firstBranch.status} ${firstBranch.body}`);
  await picker.first().getByRole("button", { name: "Next", exact: true }).click();
  await shown(picker.first().getByText("2 / 2", { exact: true }), 5_000);
  const turnsBack = await page.locator("[data-turn-id]").allInnerTexts();
  step("the second branch holds no refused message", turnsBack.length === 2 && !turnsBack.some((text) => text.includes("word word word")), `prompts on screen ${turnsBack.length}`);
  const onSecond = `[qa:plain] back on the second branch ${Date.now()}`;
  const secondBranch = await send(page, origin, id, onSecond);
  step("a message back on the refused branch gets a reply", secondBranch.status === 200 && await pongAfter(page, onSecond), `status ${secondBranch.status} ${secondBranch.body}, request carried ${secondBranch.carried.join(",")}`);
  step("the reply on the refused branch is saved under the new message", await replySaved(page, origin, id, onSecond));
  await shot("after-branches");

  await page.reload();
  await page.locator("[data-turn-id]").first().waitFor({ timeout: 15_000 });
  const reloaded = await page.locator("[data-turn-id]").allInnerTexts();
  step("after a reload the thread shows the saved messages only", reloaded.length === 3 && reloaded[1].includes(retyped) && reloaded[2].includes(onSecond) && await pongAfter(page, onSecond), `prompts ${JSON.stringify(reloaded.map((text) => text.slice(0, 40)))}`);

  // A second tab refused with 409 while the first tab's reply runs.
  const tab = await page.context().newPage();
  try {
    await tab.goto(`${origin}/c/${id}`);
    await tab.locator("[data-turn-id]").first().waitFor({ timeout: 15_000 });
    const slow = `[qa:slow] long answer ${Date.now()}`;
    const composer = page.getByRole("textbox");
    await composer.fill(slow);
    await composer.press("Enter");
    await page.locator('[data-message-role="assistant"]').last().getByText("word3").waitFor({ timeout: 15_000 });

    const file = "busy-note.txt";
    const after = `[qa:plain] after the busy refusal ${Date.now()}`;
    const choosing = tab.waitForEvent("filechooser");
    await tab.getByRole("button", { name: "Attach files", exact: true }).click();
    await (await choosing).setFiles({ name: file, mimeType: "text/plain", buffer: Buffer.from("Synthetic note for the busy refusal") });
    await tab.getByRole("textbox").fill(after);
    await eventually(() => tab.getByRole("button", { name: "Send", exact: true }).isEnabled(), Boolean, { timeoutMs: 10_000, what: "the attachment upload to become ready" });
    const turnsBefore = await tab.locator("[data-turn-id]").count();
    const busy = await send(tab, origin, id, null);
    step("the second tab is refused with 409 while a reply runs", busy.status === 409, `status ${busy.status}`);
    const backBusy = await takenBack(tab, { turns: turnsBefore, text: after, reason: "A reply is still running.", file });
    step("the refused message and its file go back to the second tab's composer", backBusy.ok, backBusy.detail);
    // The restored file is still a pending upload, so removing its chip must delete it, or it keeps counting against storage.
    const deleting = tab.waitForResponse((response) => response.request().method() === "DELETE" && new URL(response.url()).pathname.startsWith("/api/files/"), { timeout: 10_000 }).then((response) => response, () => null);
    await tab.getByRole("button", { name: `Remove ${file}`, exact: true }).click();
    const deleted = await deleting;
    step("removing the restored file deletes its pending upload", deleted !== null && deleted.ok() && new URL(deleted.url()).searchParams.get("if") === "pending", `delete ${deleted ? `${deleted.status()} ${new URL(deleted.url()).search}` : "never sent"}`);
    const attaching = tab.waitForEvent("filechooser");
    await tab.getByRole("button", { name: "Attach files", exact: true }).click();
    await (await attaching).setFiles({ name: file, mimeType: "text/plain", buffer: Buffer.from("Synthetic note for the busy refusal") });
    await eventually(() => tab.getByRole("button", { name: "Send", exact: true }).isEnabled(), Boolean, { timeoutMs: 10_000, what: "the second upload to become ready" });
    await eventually(() => savedPath(page, origin, id), (path) => path.some((message) => message.role === "assistant" && message.text.includes("word50")), { timeoutMs: 30_000, what: "the first tab's slow reply saved" });
    await shot("busy-refused", tab);

    const second = await send(tab, origin, id, null, { click: true });
    await shot("after-busy", tab);
    step("the same message sends with the Send button after a 409", second.status === 200 && await pongAfter(tab, after), `status ${second.status} ${second.body}, request carried ${second.carried.join(",")}`);
    step("the reply after a 409 is saved under the new message", await replySaved(page, origin, id, after), `saved ${JSON.stringify(await savedPath(page, origin, id))}`);
    step("no 'The chat changed' after a 409", await tab.getByText(CHANGED).count() === 0);
    const path = await savedPath(page, origin, id);
    const saved = path.find((message) => message.text === after);
    step("the resent message is saved with its file", Boolean(saved) && saved.files.includes(file), `saved ${JSON.stringify(saved ?? null)}`);
    const siblings = path.filter((message) => saved && message.parentId === saved.parentId).length;
    const pickers = (await tab.locator("[data-branch-picker]").allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
    step("the second tab counts only saved branches", pickers.every((text) => Number(text.split("/")[1]) <= siblings), `pickers ${JSON.stringify(pickers)}, saved siblings ${siblings}`);

    // A refused edit of a saved prompt takes its unsaved message off the branch like a refused send, so the next send is not stale.
    await page.reload();
    await page.locator("[data-turn-id]").first().waitFor({ timeout: 15_000 });
    const slowAgain = `[qa:slow] second long answer ${Date.now()}`;
    await page.getByRole("textbox").fill(slowAgain);
    await page.getByRole("textbox").press("Enter");
    await page.locator('[data-message-role="assistant"]').last().getByText("word3").waitFor({ timeout: 15_000 });
    const prompts = await tab.locator("[data-turn-id]").count();
    const edited = `[qa:plain] edited while busy ${Date.now()}`;
    const firstPrompt = tab.locator("[data-turn-id]").first();
    await firstPrompt.hover();
    await firstPrompt.getByRole("button", { name: "Edit", exact: true }).click();
    await tab.getByRole("textbox", { name: "Edit message" }).fill(edited);
    const refusedEdit = tab.waitForResponse(isSend, { timeout: 30_000 });
    await tab.getByRole("button", { name: "Send", exact: true }).first().click();
    const editStatus = (await refusedEdit).status();
    const backEdit = await takenBack(tab, { turns: prompts, text: edited, reason: "A reply is still running." });
    const userPickers = await tab.locator("[data-turn-id] [data-branch-picker]").count();
    step("a refused edit goes back to the composer and leaves no unsaved branch", editStatus === 409 && backEdit.ok && userPickers === 0, `status ${editStatus}, ${backEdit.detail}, prompt pickers ${userPickers}`);
    await eventually(() => savedPath(page, origin, id), (path) => {
      const asked = path.find((message) => message.role === "user" && message.text === slowAgain);
      return Boolean(asked) && path.some((message) => message.role === "assistant" && message.parentId === asked.id && message.text.includes("word50"));
    }, { timeoutMs: 30_000, what: "the second slow reply saved" });
    const afterEdit = await send(tab, origin, id, null);
    step("the next message after a refused edit gets a reply without a reload", afterEdit.status === 200 && await pongAfter(tab, edited), `status ${afterEdit.status} ${afterEdit.body}, request carried ${afterEdit.carried.join(",")}`);
    step("no 'The chat changed' after a refused edit", await tab.getByText(CHANGED).count() === 0);
  } finally {
    await tab.close();
  }
}
