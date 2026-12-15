import assert from "node:assert/strict";
import { startDropFront } from "../../../../scripts/qa/drop-front.mjs";
import { eventually } from "../../../../src/lib/eventually.mjs";
import { replyText } from "../../../../scripts/qa/reply-text.mjs";

const word = (page, number) => page.getByText(new RegExp(`\\bword${number}\\b`));
const replies = (page) => page.locator('[data-message-role="assistant"]');
const thinking = (page) => page.getByRole("button", { name: /^Thinking ([2-9]|\d{2,})s$/ });
const thought = (page) => page.getByRole("button", { name: /^Thought for / });
const textWords = (text) => text.match(/\bword\d+\b/g) ?? [];
const allWords = Array.from({ length: 50 }, (_, index) => `word${index + 1}`);

async function openChat(page, origin, browserOrigin = origin) {
  const created = await page.request.post(`${origin}/api/chats`);
  assert.equal(created.status(), 201);
  const { id } = await created.json();
  await page.goto(`${browserOrigin}/c/${id}`);
  return id;
}

async function send(page, prompt) {
  const composer = page.getByPlaceholder("Ask anything");
  await composer.fill(prompt);
  await composer.press("Enter");
}

async function readChat(page, origin, id) {
  const response = await page.request.get(`${origin}/api/chats/${id}`);
  assert.equal(response.status(), 200);
  return response.json();
}

// A first send from a new chat has no chat row until the server commits it.
async function readChatOnceSaved(page, origin, id) {
  const response = await page.request.get(`${origin}/api/chats/${id}`);
  return response.status() === 200 ? response.json() : { messages: [] };
}

function savedWords(snapshot) {
  return snapshot.messages
    .filter(({ message }) => message.role === "assistant")
    .flatMap(({ message }) => message.parts)
    .flatMap((part) => part.type === "text" ? textWords(part.text) : []);
}

async function waitForSavedWords(page, origin, id) {
  const words = await eventually(
    async () => savedWords(await readChat(page, origin, id)),
    (words) => words.includes("word50"),
    { timeoutMs: 15_000, what: "word50 in the saved chat" },
  );
  assert.deepEqual(words, allWords);
}

async function dropBeforeHeaders({ page, origin, step, shot }) {
  const id = await openChat(page, origin);
  const isPost = (request) => request.method() === "POST" && new URL(request.url()).pathname === "/api/chat";
  const post = page.waitForResponse((response) => isPost(response.request()));
  const replays = [];
  const record = (request) => {
    if (new URL(request.url()).pathname === `/api/chats/${id}/stream`) replays.push(request.url());
  };
  page.on("request", record);
  try {
    await page.evaluate(() => {
      const send = window.fetch;
      window.fetch = async (input, init) => {
        if (input !== "/api/chat" || init?.method !== "POST") return send(input, init);
        window.fetch = send;
        const response = await send(input, init);
        if (!response.ok) return response;
        void response.body?.cancel();
        throw new TypeError("Network failed before response headers");
      };
    });
    await send(page, "[qa:slow] Answer while I lose the connection before headers");
    const response = await post;
    const replyId = await response.headerValue("x-resumable-stream-id");
    assert.equal(response.status(), 200);
    assert.ok(replyId, "the server accepted the turn and assigned a reply id");
    await waitForSavedWords(page, origin, id);
    const rendered = await word(page, 50).waitFor({ timeout: 4_000 }).then(() => true, () => false);
    const attached = replays.some((url) => new URL(url).searchParams.get("replyId") === replyId);
    step("a drop before response headers reconnects the mounted tab to the saved turn",
      attached && rendered && await replies(page).count() === 1,
      `server replied 200 and saved all 50 words, replay requested=${attached}, final word visible=${rendered}`);
    await shot("before-headers");
  } finally {
    page.off("request", record);
  }
}

async function openDraft(page, origin) {
  await page.goto(`${origin}/new`);
  await page.getByPlaceholder("Ask anything").waitFor();
  return new URL(page.url()).pathname.split("/").at(-1);
}

// The server finishes and saves the reply, and the browser then loses the response headers of its send.
async function dropBeforeHeadersAfterEnd({ page, origin, step, shot }, { draft }) {
  const label = draft ? "a first send from a new chat" : "a send in a saved chat";
  const id = draft ? await openDraft(page, origin) : await openChat(page, origin);
  const replays = [];
  const record = (response) => {
    if (new URL(response.url()).pathname === `/api/chats/${id}/stream`) replays.push(response.status());
  };
  const posts = [];
  const countPost = (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/chat") posts.push(request.url());
  };
  // The refresh that follows the lost headers waits here, so a follow-up can be typed while recovery is pending.
  const refreshes = [];
  const release = Promise.withResolvers();
  const isPage = (url) => url.origin === origin && !url.pathname.startsWith("/api/") && !url.pathname.startsWith("/_next/");
  const hold = async (route) => {
    if (route.request().headers().rsc !== "1") {
      await route.continue();
      return;
    }
    refreshes.push(route.request().url());
    await release.promise;
    await route.continue();
  };
  page.on("response", record);
  page.on("request", countPost);
  await page.route(isPage, hold);
  try {
    const marker = await page.evaluate(() => {
      window.__sameDocument = crypto.randomUUID();
      const send = window.fetch;
      window.fetch = async (input, init) => {
        if (input !== "/api/chat" || init?.method !== "POST") return send(input, init);
        window.fetch = send;
        const response = await send(input, init);
        if (!response.ok) return response;
        await response.text();
        throw new TypeError("Network failed before response headers");
      };
      return window.__sameDocument;
    });
    await send(page, "[qa:plain] Answer before I lose the response headers");
    await page.getByText("Network failed before response headers").waitFor({ timeout: 15_000 });
    await eventually(() => refreshes.length, (count) => count > 0, { timeoutMs: 15_000, what: "the refresh after the lost headers" });
    const composer = page.getByPlaceholder("Ask anything");
    await composer.fill("[qa:plain] Answer after the saved reply");
    const sendButton = page.getByRole("button", { name: "Send", exact: true });
    const held = await eventually(() => sendButton.isDisabled(), Boolean, { timeoutMs: 3_000, what: "Send disabled while recovery waits" })
      .then(() => true, () => false);
    await composer.press("Enter");
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    step(`a follow-up typed in ${label} while the lost send recovers is held and not sent`,
      held && posts.length === 1 && await composer.inputValue() !== "",
      `Send disabled=${held} POST /api/chat count=${posts.length} draft kept=${await composer.inputValue() !== ""}`);
    release.resolve();
    const savedReply = await eventually(
      async () => {
        const reply = (await readChatOnceSaved(page, origin, id)).messages.find(({ message }) => message.role === "assistant");
        return reply?.message.id;
      },
      Boolean,
      { timeoutMs: 15_000, what: "the reply saved in the chat" },
    );
    const rendered = await page.getByText("pong", { exact: true }).waitFor({ timeout: 10_000 }).then(() => true, () => false);
    const error = await page.getByText("Network failed before response headers").count();
    const retry = await page.getByRole("button", { name: "Retry", exact: true }).count();
    const branches = await page.locator("[data-branch-picker]").allInnerTexts();
    const sameDocument = await page.evaluate(() => window.__sameDocument) === marker;
    step(`${label} that ended and saved before the lost response headers shows its reply in the open tab without a reload`,
      rendered && error === 0 && retry === 0 && branches.length === 0 && sameDocument && await replies(page).count() === 1,
      `pong visible=${rendered} error shown=${error > 0} Retry shown=${retry > 0} branch pickers=${JSON.stringify(branches)} same document=${sameDocument} replies=${await replies(page).count()} stream statuses=${JSON.stringify(replays)}`);
    if (!draft) await shot("ended-before-headers");
    await eventually(() => page.getByRole("button", { name: "Send", exact: true }).isEnabled(), Boolean,
      { timeoutMs: 10_000, what: "Send enabled once the saved reply is shown" });
    await composer.press("Enter");
    const followUp = await eventually(
      async () => (await readChatOnceSaved(page, origin, id)).messages.find(({ message }) => message.role === "user" && message.parts.some((part) => part.text?.includes("after the saved reply"))),
      Boolean,
      { timeoutMs: 15_000, what: "the follow-up prompt saved in the chat" },
    );
    const answered = await eventually(() => page.getByText("pong", { exact: true }).count(), (count) => count === 2,
      { timeoutMs: 15_000, what: "a second pong" }).then(() => true, () => false);
    const pickers = await page.locator("[data-branch-picker]").allInnerTexts();
    const stillSameDocument = await page.evaluate(() => window.__sameDocument) === marker;
    step(`the next message after ${label} that lost its headers continues after the saved reply`,
      followUp.parentId === savedReply && answered && pickers.length === 0 && stillSameDocument && await replies(page).count() === 2,
      `follow-up parent=${followUp.parentId} saved reply=${savedReply} second pong=${answered} branch pickers=${JSON.stringify(pickers)} same document=${stillSameDocument}`);
  } finally {
    release.resolve();
    page.off("response", record);
    page.off("request", countPost);
    await page.unroute(isPage, hold);
  }
}

// The page props still lack the first reply when Regenerate is pressed, and its request never reaches the server.
async function regenerateLostBeforeServer({ page, origin, step }) {
  const id = await openChat(page, origin);
  const refreshes = [];
  let finished = 0;
  const release = Promise.withResolvers();
  const isPage = (url) => url.origin === origin && !url.pathname.startsWith("/api/") && !url.pathname.startsWith("/_next/");
  const hold = async (route) => {
    if (route.request().headers().rsc !== "1") {
      await route.continue();
      return;
    }
    refreshes.push(route.request().url());
    await release.promise;
    await route.continue();
  };
  const count = (request) => {
    if (request.headers().rsc === "1") finished += 1;
  };
  page.on("requestfinished", count);
  await page.route(isPage, hold);
  try {
    await send(page, "[qa:plain] Answer once, then regenerate while the page is stale");
    await page.getByText("pong", { exact: true }).waitFor({ timeout: 15_000 });
    await eventually(() => refreshes.length, (n) => n > 0, { timeoutMs: 15_000, what: "the refresh after the reply" });
    await page.evaluate(() => {
      const send = window.fetch;
      window.fetch = async (input, init) => {
        if (input !== "/api/chat" || init?.method !== "POST") return send(input, init);
        window.fetch = send;
        throw new TypeError("Network failed before response headers");
      };
    });
    await replies(page).last().hover();
    await page.getByRole("button", { name: "Regenerate", exact: true }).click();
    await page.getByText("Network failed before response headers").waitFor({ timeout: 10_000 });
    release.resolve();
    await eventually(() => finished, (n) => n >= refreshes.length, { timeoutMs: 15_000, what: "the held refreshes to finish" });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const error = await page.getByText("Network failed before response headers").count();
    const retry = await page.getByRole("button", { name: "Retry", exact: true }).count();
    const pongs = await page.getByText("pong", { exact: true }).count();
    const saved = (await readChat(page, origin, id)).messages.filter(({ message }) => message.role === "assistant").length;
    step("a Regenerate that never reached the server keeps Retry and does not bring back the earlier answer",
      error > 0 && retry > 0 && pongs === 0 && saved === 1,
      `error shown=${error > 0} Retry shown=${retry > 0} earlier answer visible=${pongs > 0} saved replies=${saved}`);
  } finally {
    release.resolve();
    page.off("requestfinished", count);
    await page.unroute(isPage, hold);
  }
}

async function dropDuringText({ page, origin, front, step, shot, phone = false }) {
  const id = await openChat(page, origin, front.origin);
  await send(page, "[qa:slow] Answer while I lose the connection");
  await word(page, 8).waitFor({ timeout: 15_000 });
  const reconnectUrl = `**/api/chats/${id}/stream?**`;
  const reconnect = Promise.withResolvers();
  let held;
  const hold = async (route) => {
    held = route.request();
    await reconnect.promise;
    await route.continue();
  };
  await page.route(reconnectUrl, hold);
  try {
    front.drop();
    await page.getByText("Reconnecting", { exact: true }).waitFor({ timeout: 10_000 });
    const online = await page.evaluate(() => navigator.onLine && document.visibilityState === "visible");
    const noError = await page.getByText(/network error/i).count() === 0;
    const noRetry = await page.getByRole("button", { name: "Retry", exact: true }).count() === 0;
    step(`${phone ? "phone" : "desktop"} shows Reconnecting on an online, visible tab`, online && noError && noRetry,
      `visible and online=${online} error visible=${!noError} Retry visible=${!noRetry}`);
    await eventually(() => held, Boolean, { timeoutMs: 10_000, what: "the held reconnect request" });
    await shot(phone ? "phone" : "dropped");
  } finally {
    reconnect.resolve();
    await page.unrouteAll({ behavior: "wait" });
  }

  await word(page, 50).waitFor({ timeout: 15_000 });
  assert.equal((await held.response())?.status(), 200, "the held reconnect returned the reply stream");
  assert.deepEqual(textWords(await replyText(replies(page).last())), allWords);
  await waitForSavedWords(page, origin, id);
  if (!phone) await shot("finished");
  await page.reload();
  await word(page, 50).waitFor({ timeout: 15_000 });
  step(`${phone ? "phone" : "desktop"} renders all 50 words before reload and one complete reply after reload`,
    await replies(page).count() === 1 && JSON.stringify(textWords(await replyText(replies(page).last()))) === JSON.stringify(allWords),
    "the saved reply is duplicated or incomplete");
}

async function skewedThinkingClock({ page, origin, step }) {
  const fast = await page.context().newPage();
  const slow = await page.context().newPage();
  try {
    await fast.addInitScript(() => {
      const realNow = Date.now;
      Date.now = () => realNow() + 120_000;
    });
    await openChat(fast, origin);
    await send(fast, "[qa:think-slow] Think with a fast client clock");
    const fastChip = fast.getByRole("button", { name: /^Thinking / });
    await fastChip.waitFor({ timeout: 15_000 });
    const fastLabel = await fastChip.innerText();
    await fast.getByRole("button", { name: "Stop", exact: true }).click();
    await fast.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 10_000 });

    await slow.addInitScript(() => {
      const realNow = Date.now;
      Date.now = () => realNow() - 120_000;
    });
    await openChat(slow, origin);
    await send(slow, "[qa:think-slow] Think with a slow client clock");
    const slowChip = slow.getByRole("button", { name: /^Thinking / });
    await slowChip.waitFor({ timeout: 15_000 });
    await slowChip.click();
    await slow.getByText(/\bthought15\b/).waitFor({ timeout: 15_000 });
    const slowLabel = await slowChip.innerText();
    await slow.reload();
    const reloadedChip = slow.getByRole("button", { name: /^Thinking / });
    await reloadedChip.waitFor({ timeout: 15_000 });
    const reloadedLabel = await reloadedChip.innerText();
    await slow.getByRole("button", { name: "Stop", exact: true }).click();
    await slow.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 10_000 });

    const fastOk = /^Thinking ([0-9]|1[0-5])s$/.test(fastLabel);
    const slowOk = /^Thinking ([2-9]|1[0-5])s$/.test(slowLabel);
    const reloadedOk = /^Thinking ([2-9]|1[0-9]|20)s$/.test(reloadedLabel);
    step("live thinking timer ignores client clock skew",
      fastOk && slowOk && reloadedOk,
      `fast="${fastLabel}", slow="${slowLabel}", reloaded="${reloadedLabel}"`);
  } finally {
    await fast.close();
    await slow.close();
  }
}

export default async function durableReply({ page, origin, mockUrl, step, shot }) {
  assert.ok(mockUrl);
  const front = await startDropFront(origin);
  try {
    await skewedThinkingClock({ page, origin, step });
    await dropBeforeHeaders({ page, origin, step, shot });
    await dropBeforeHeadersAfterEnd({ page, origin, step, shot }, { draft: false });
    await dropBeforeHeadersAfterEnd({ page, origin, step, shot }, { draft: true });
    await regenerateLostBeforeServer({ page, origin, step });
    await dropDuringText({ page, origin, front, step, shot });

    const completedThought = await openChat(page, origin, front.origin);
    await send(page, "[qa:think-slow] Think while I lose the connection");
    await thinking(page).waitFor({ timeout: 15_000 });
    await shot("thinking");
    front.drop();
    await word(page, 10).waitFor({ timeout: 15_000 });
    const label = await thought(page).innerText();
    await eventually(
      async () => (await readChat(page, origin, completedThought)).messages.some(({ message }) =>
        message.role === "assistant" && message.parts.some((part) =>
          part.type === "reasoning" && part.providerMetadata?.orbitTiming?.thoughtMs > 0)),
      Boolean,
      { timeoutMs: 5_000, what: "the thinking duration saved in the chat" },
    );
    await page.reload();
    await thought(page).waitFor({ timeout: 15_000 });
    step("thinking finishes after a dropped connection and the saved duration survives reload",
      await thought(page).innerText() === label && await word(page, 10).isVisible(), `duration before reload was ${label}`);
    await shot("thought");

    await openChat(page, origin);
    await send(page, "[qa:think-slow] Think until I press Stop");
    await thinking(page).waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    const endMark = page.locator('[data-reply-end="stopped"]').filter({ hasText: /^Stopped$/ });
    await endMark.waitFor({ timeout: 10_000 });
    await page.reload();
    await endMark.waitFor({ timeout: 10_000 });
    await thought(page).click();
    step("Stop appears live and saves reasoning with its duration", await page.getByText(/\bthought1\b/).isVisible() && await word(page, 1).count() === 0,
      "reasoning is missing or answer text arrived after Stop");
    await shot("stopped");

    const switching = await openChat(page, origin);
    await send(page, "[qa:slow] Answer while I switch chats");
    await word(page, 5).waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "New chat", exact: true }).first().click();
    await page.waitForURL((url) => url.pathname.startsWith("/c/") && url.pathname !== `/c/${switching}`);
    await waitForSavedWords(page, origin, switching);
    await page.goto(`${origin}/c/${switching}`);
    await word(page, 50).waitFor({ timeout: 15_000 });
    step("switching chats leaves the reply running", true);

    const branched = await openChat(page, origin);
    await send(page, "[qa:plain] Earlier branch");
    await page.getByText("pong", { exact: true }).waitFor({ timeout: 15_000 });
    const earlier = await eventually(
      async () => (await readChat(page, origin, branched)).messages.find(({ message }) => message.role === "assistant")?.message,
      Boolean,
      { timeoutMs: 5_000, what: "earlier branch saved in the chat" },
    );
    const earlierPrompt = page.locator("[data-turn-id]").first();
    await earlierPrompt.hover();
    await earlierPrompt.getByRole("button", { name: "Edit", exact: true }).click();
    const editor = page.getByRole("textbox", { name: "Edit message" });
    await editor.fill("[qa:slow] Active branch");
    await page.getByRole("button", { name: "Send", exact: true }).first().click();
    await word(page, 5).waitFor({ timeout: 15_000 });

    const second = await page.context().newPage();
    try {
      await second.goto(`${origin}/c/${branched}`);
      await word(second, 5).waitFor({ timeout: 15_000 });
      const snapshot = await readChat(second, origin, branched);
      const prompt = snapshot.messages.find(({ message }) => message.id === snapshot.headId).message;
      const refusedId = crypto.randomUUID();
      const refused = await second.request.post(`${origin}/api/chat`, {
        data: {
          id: branched,
          trigger: "submit-message",
          messages: [prompt, { id: refusedId, role: "user", parts: [{ type: "text", text: "Refuse this overlapping send" }] }],
        },
      });
      step("the second tab cannot submit while the first reply runs", refused.status() === 409, `HTTP ${refused.status()}`);
      await page.goto(`${origin}/c/${branched}?m=${earlier.id}`);
      await page.getByText("pong", { exact: true }).waitFor({ timeout: 10_000 });
      await word(second, 50).waitFor({ timeout: 15_000 });
      const final = await readChat(second, origin, branched);
      step("the second tab renders all 50 words and the refused prompt stays out of the chat",
        JSON.stringify(textWords(await replyText(replies(second).last()))) === JSON.stringify(allWords) &&
          !final.messages.some(({ message }) => message.id === refusedId),
        "the reply is incomplete or the refused prompt was saved");
      step("focusing the earlier branch keeps only that branch visible",
        await page.getByText("pong", { exact: true }).isVisible() &&
          await page.getByText("[qa:slow] Active branch", { exact: true }).count() === 0 &&
          textWords(await replyText(replies(page).last())).length === 0,
        "the active branch reached the focused page");
    } finally {
      await second.close();
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await dropDuringText({ page, origin, front, step, shot, phone: true });
  } finally {
    await front.close();
  }
}
