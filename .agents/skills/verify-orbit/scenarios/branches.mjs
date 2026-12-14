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
  const calls = [];
  page.on("request", (request) => {
    const headers = request.headers();
    if (["fetch", "xhr", "eventsource"].includes(request.resourceType()) && !headers["next-router-prefetch"] && !headers["next-router-segment-prefetch"]) {
      calls.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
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

  const composer = page.getByRole("textbox", { name: "Ask anything" });
  const regenerate = page.getByRole("button", { name: "Regenerate", exact: true });
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  const replyPicker = page.locator('[data-message-role="assistant"] [data-branch-picker]').first();
  const promptPicker = page.locator('[data-turn-id] [data-branch-picker]').first();
  const press = (picker, name) => picker.getByRole("button", { name, exact: true }).click({ timeout: 3000 });
  const tree = async (id) => (await page.request.get(`${origin}/api/chats/${id}`)).json();
  const replies = async (id) => (await tree(id)).messages.map((entry) => entry.message).filter((message) => message.role === "assistant").map((message) => message.id);
  const view = () => page.evaluate(() => ({
    pickers: [...document.querySelectorAll("[data-branch-picker]")].map((picker) => picker.textContent.replace(/\s+/g, " ").trim()),
    prompts: [...document.querySelectorAll("[data-turn-id]")].map((turn) => turn.innerText.trim()),
    replyIds: [...document.querySelectorAll('[data-message-role="assistant"]')].map((reply) => reply.getAttribute("data-message-id")),
  }));
  // A reply counts once the chat stores `count` messages, nothing streams, and the page shows the newest stored reply.
  const settle = (id, count, timeoutMs = 120_000) => eventually(
    async () => ({ count: (await tree(id)).messages.length, newest: (await replies(id)).at(-1), streaming: await stop.isVisible(), shown: (await view()).replyIds.at(-1) }),
    (state) => state.count === count && !state.streaming && state.shown === state.newest,
    { timeoutMs, what: `${count} stored messages with the newest reply on screen` },
  );
  const followupShown = (state) => state.prompts.length === 2 && state.prompts[1].includes("followup");
  const openChat = async () => {
    const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
    await page.goto(`${origin}/c/${id}`);
    return id;
  };
  const send = async (id, text, count) => {
    await composer.fill(text);
    await composer.press("Enter");
    await settle(id, count);
  };
  const edit = async (id, text, count) => {
    const before = requests.length;
    const prompt = page.locator('[data-turn-id]').first();
    await prompt.hover();
    await prompt.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("textbox", { name: "Edit message" }).fill(text);
    await page.getByRole("button", { name: "Send", exact: true }).first().click();
    await settle(id, count);
    return requests.slice(before);
  };
  const quiet = async (action) => {
    const before = calls.length;
    const result = await action();
    return { result, sent: calls.slice(before) };
  };

  const id = await openChat();
  await send(id, say("first"), 2);
  const [originalReplyId] = await replies(id);
  await regenerate.click();
  await settle(id, 3);
  const exists = await replyPicker.getByText("2 / 2", { exact: true }).waitFor({ timeout: 3000 }).then(() => true, () => false);
  await shot("regenerated");
  step("regenerate shows 2 / 2 picker", exists, "no assistant branch picker");
  if (exists) {
    await press(replyPicker, "Previous");
    step("Previous opens first reply", await replyPicker.getByText("1 / 2", { exact: true }).isVisible() && (await view()).replyIds[0] === originalReplyId);
    await shot("previous");
    const onPrevious = await pressArrow(page, replyPicker, "Next", "reply Previous");
    step("Enter on the reply's Next shows 2 / 2 and moves focus to Previous", onPrevious === "reply Previous" && await replyPicker.getByText("2 / 2", { exact: true }).isVisible(), `focus ${onPrevious}`);
    await shot("keyboard-next");
    const onNext = await pressArrow(page, replyPicker, "Previous", "reply Next");
    step("Enter on the reply's Previous shows 1 / 2 and moves focus to Next", onNext === "reply Next" && await replyPicker.getByText("1 / 2", { exact: true }).isVisible(), `focus ${onNext}`);
  }
  await regenerate.first().click();
  await settle(id, 4);
  step("second regenerate shows 3 / 3 picker", await replyPicker.getByText("3 / 3", { exact: true }).isVisible());
  const newestReplyId = (await replies(id)).at(-1);
  await send(id, say("followup"), 6);
  const original = await view();
  step("follow-up continues the third reply", followupShown(original) && original.replyIds[0] === newestReplyId, JSON.stringify(original));
  const originalPromptId = requests[0]?.messages[0]?.id;
  const editRequests = await edit(id, say("edited"), 8);
  await shot("edited");
  const edited = editRequests[0]?.messages;
  step("edit sends one request with a new user id and no parent", editRequests.length === 1 && edited.length === 1 && edited[0].role === "user" && edited[0].id !== originalPromptId, JSON.stringify(edited?.map(({ id, role }) => ({ id, role }))));
  const onPromptNext = await pressArrow(page, promptPicker, "Previous", "prompt Next");
  step("Enter on the prompt's Previous shows 1 / 2 and moves focus to Next", onPromptNext === "prompt Next" && await promptPicker.getByText("1 / 2", { exact: true }).isVisible(), `focus ${onPromptNext}`);
  const onPromptPrevious = await pressArrow(page, promptPicker, "Next", "prompt Previous");
  step("Enter on the prompt's Next shows 2 / 2 and moves focus to Previous", onPromptPrevious === "prompt Previous" && await promptPicker.getByText("2 / 2", { exact: true }).isVisible(), `focus ${onPromptPrevious}`);
  step("edit shows user picker", await promptPicker.getByText("2 / 2", { exact: true }).isVisible());
  const beforeReload = await quiet(async () => { await press(promptPicker, "Previous"); return view(); });
  step("Previous before reload shows the third reply and the follow-up", followupShown(beforeReload.result) && beforeReload.result.pickers[1] === "3 / 3" && beforeReload.result.replyIds[0] === newestReplyId, JSON.stringify(beforeReload.result));
  await page.reload();
  await page.locator('[data-turn-id]').first().waitFor();
  await shot("reloaded");
  step("reload opens last written edit", await page.locator('[data-turn-id]').first().innerText().then(text => text.includes("edited")));
  const stored = await tree(id);
  step("tree keeps both prompts and every reply", stored.messages.length === 8 && stored.headId != null, `messages=${stored.messages.length} headId=${stored.headId}`);
  const badPath = [stored.messages.find(({ message }) => message.id === originalPromptId), stored.messages.find(({ message }) => message.id === stored.headId)].map(entry => entry.message);
  const stale = await page.request.post(`${origin}/api/chat`, { data: { id, messages: badPath, trigger: "regenerate-message" } });
  step("missing-link path gets 409", stale.status() === 409, `status=${stale.status()}`);
  step("stale request changes nothing", JSON.stringify(await tree(id)) === JSON.stringify(stored));
  const afterReload = await quiet(async () => { await press(promptPicker, "Previous"); return view(); });
  await shot("restored");
  step("original reply picker survives reload", await replyPicker.isVisible());
  step("Previous after reload shows the third reply and the follow-up", followupShown(afterReload.result) && afterReload.result.pickers[1] === "3 / 3" && afterReload.result.replyIds[0] === newestReplyId, JSON.stringify(afterReload.result));
  const remembered = await quiet(async () => {
    await press(replyPicker, "Previous");
    await press(promptPicker, "Next");
    await press(promptPicker, "Previous");
    return view();
  });
  step("a reply picked after reload stays picked across a prompt switch", remembered.result.pickers[1] === "2 / 3" && !followupShown(remembered.result), JSON.stringify(remembered.result));
  const switchCalls = [...beforeReload.sent, ...afterReload.sent, ...remembered.sent];
  step("switching sends no request", switchCalls.length === 0, JSON.stringify(switchCalls));
  await page.setViewportSize({ width: 390, height: 844 });
  await shot("mobile");
  step("mobile has no horizontal overflow", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  // An edit that cannot send must not mark the next message as an edit. A blank edit closed with Escape left its
  // target set, and the next send got 400 "Invalid edit request".
  await page.setViewportSize({ width: 1280, height: 800 });
  const fresh = await (await page.request.post(`${origin}/api/chats`)).json();
  await page.goto(`${origin}/c/${fresh.id}`);
  await composer.fill(`[qa:plain] blank edit ${Date.now()}`);
  await composer.press("Enter");
  await page.locator('[data-message-role="assistant"]').getByText("pong").waitFor({ timeout: 15_000 });
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Edit message" });
  await editor.fill("");
  await editor.press("Enter");
  step("a blank edit sends nothing and stays open", await editor.isVisible());
  await editor.press("Escape");
  await editor.waitFor({ state: "detached", timeout: 3_000 });
  const answered = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/chat" && response.request().method() === "POST", { timeout: 15_000 });
  await composer.fill(`[qa:plain] after blank edit ${Date.now()}`);
  await composer.press("Enter");
  const status = (await answered).status();
  step("the next message after a blank edit closed with Escape is sent", status === 200, `POST /api/chat status=${status}`);
  await page.setViewportSize({ width: 1280, height: 800 });
  if (real) return;

  for (const kind of ["completed", "stopped"]) {
    const chat = await openChat();
    const finish = async (count) => {
      if (kind === "stopped") {
        await page.getByText(/\bword2\b/).waitFor({ timeout: 15_000 });
        await stop.click();
        await page.locator('[data-reply-end="stopped"]').waitFor();
      }
      await settle(chat, count + 1);
    };
    await composer.fill(kind === "stopped" ? "[qa:slow] count" : "[qa:plain] count");
    await composer.press("Enter");
    await finish(1);
    await page.reload();
    await settle(chat, 2);
    for (const count of [2, 3]) {
      await regenerate.click();
      await finish(count);
      const expected = `${count} / ${count}`;
      const { pickers } = await view();
      step(`${kind} Regenerate after reload shows ${expected} live`, pickers[0] === expected, `${count} saved replies, pickers ${JSON.stringify(pickers)}`);
      await shot(`${kind}-live-${count}`);
    }
    const ids = await replies(chat);
    if ((await view()).pickers[0] === "3 / 3") {
      const switched = await quiet(async () => {
        for (const [arrow, index] of [["Previous", 1], ["Previous", 0], ["Next", 1], ["Next", 2]]) {
          await press(replyPicker, arrow);
          const { pickers, replyIds } = await view();
          step(`${kind} ${arrow} shows saved reply ${index + 1}`, replyIds[0] === ids[index] && pickers[0] === `${index + 1} / 3`);
          if (index === 0) await shot(`${kind}-original`);
        }
      });
      step(`${kind} reply switches send no request`, switched.sent.length === 0, JSON.stringify(switched.sent));
    }
    await page.reload();
    await settle(chat, 4);
    const saved = await view();
    step(`${kind} reload keeps 3 / 3 and the newest reply`, saved.pickers[0] === "3 / 3" && saved.replyIds[0] === ids[2]);
    await shot(`${kind}-reloaded`);
  }

  const live = await openChat();
  await send(live, say("first"), 2);
  await regenerate.click();
  await settle(live, 3);
  const liveNewest = (await replies(live)).at(-1);
  await send(live, say("followup"), 5);
  await edit(live, "[qa:slow] edited", 7);
  await regenerate.last().click();
  await page.getByText(/\bword3\b/).last().waitFor({ timeout: 30_000 });
  await page.reload();
  await settle(live, 8, 60_000);
  await shot("regenerate-reloaded");
  const afterLive = await quiet(async () => { await press(promptPicker, "Previous"); return view(); });
  await shot("regenerate-restored");
  step("Previous after a reload during a regenerate shows the newest reply and the follow-up", followupShown(afterLive.result) && afterLive.result.pickers[1] === "2 / 2" && afterLive.result.replyIds[0] === liveNewest, JSON.stringify(afterLive.result));
  step("switching after the resumed reply sends no request", afterLive.sent.length === 0, JSON.stringify(afterLive.sent));
}
