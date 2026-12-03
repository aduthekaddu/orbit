import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { eventually } from "../../../../src/lib/eventually.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const requestLog = path.join(repoRoot, ".verify", "mock-requests.jsonl");

const STATUS_WORDS = ["Working", "Failing", "Not tested", "Off", "On"];
const SETUP_ANCHOR = "#memory-embeddings";
const UNREACHABLE = "Ollama is unreachable";
const CLOSED_URL = "http://127.0.0.1:9";
const SEARCH_FAILED = "Search is unavailable";
const TEA = "I prefer green tea";
const QUESTION = "[qa:tools] What tea do I prefer?";
const TITLE_PROMPT = "Write a title of at most six words.";
const SAVED_NOTES = "Saved notes follow";
const REMEMBER_INSTRUCTIONS = "Call remember only when";
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 375, height: 812 };

const pathOf = (response) => new URL(response.url()).pathname;
const logSize = () => (fs.existsSync(requestLog) ? fs.readFileSync(requestLog, "utf8").length : 0);

// The first streamed provider request after `offset` whose last message holds `prompt`. A title request does not stream.
function providerRequest(prompt, offset) {
  const text = fs.existsSync(requestLog) ? fs.readFileSync(requestLog, "utf8").slice(offset) : "";
  const entry = text.split("\n").filter(Boolean).map((line) => JSON.parse(line)).find((line) =>
    line.body?.stream === true && !JSON.stringify(line.body).includes(TITLE_PROMPT) && JSON.stringify(line.body.messages?.at(-1) ?? null).includes(prompt),
  );
  if (!entry) return null;
  const body = JSON.stringify(entry.body);
  return {
    tools: (entry.body.tools ?? []).map((tool) => tool.function?.name).filter(Boolean).sort(),
    savedNotes: body.includes(SAVED_NOTES),
    rememberInstructions: body.includes(REMEMBER_INSTRUCTIONS),
  };
}

// What one place shows for a tool: its status word, the reason line, Test, the setup link, and a switch if it has one.
// One evaluate reads it all, so a row that swaps between reads cannot mix its old and new state.
function observe(scope) {
  return scope.evaluateAll((elements, statusWords) => {
    const text = (node) => (node.textContent ?? "").replace(/\s+/g, " ").trim();
    const within = (selector) => elements.flatMap((element) => [...element.querySelectorAll(selector)]);
    const words = statusWords.filter((word) => within("*").some((node) => text(node) === word));
    const alert = within('[role="alert"]')[0];
    const setup = within("a[href]").find((link) => text(link) === "Setup instructions");
    const toggle = within('[role="switch"]')[0];
    return {
      word: words.join("|") || null,
      reason: alert ? text(alert) : "",
      test: within("button").filter((button) => /^Test(ing)?$/.test(text(button))).length,
      setup: setup ? setup.getAttribute("href") : null,
      switched: toggle ? toggle.getAttribute("aria-checked") : null,
    };
  }, STATUS_WORDS);
}

const unavailable = (seen, reason) =>
  seen.word === "Failing" && reason !== "" && seen.reason === reason && seen.test === 1 && Boolean(seen.setup?.endsWith(SETUP_ANCHOR)) && seen.switched === null;

// Controls a phone user taps must be at least 44px tall.
const touchHeights = (scope) => scope.evaluate((element) =>
  [...element.querySelectorAll("button, a[href]")]
    .filter((control) => /^(Test|Setup instructions)$/.test(control.textContent.trim()))
    .map((control) => Math.round(control.getBoundingClientRect().height)),
);

export default async function toolAvailability({ page, origin, step, shot, useProvider }) {
  const ollamaUrl = process.env.ORBIT_OLLAMA_URL;
  if (!ollamaUrl) {
    step("the scenario has a mock Ollama to switch", false, "ORBIT_OLLAMA_URL is unset. Start scripts/qa/mock-ollama.mjs and launch with its URL, as scripts/qa/ci-e2e.sh browse does.");
    return;
  }
  const request = page.request;
  const browser = page.context().browser();
  const adminSettings = `${origin}/api/admin/settings`;
  const preferences = `${origin}/api/preferences`;
  const contexts = [];
  const chats = [];
  const changed = { search: false, memory: false };

  const readJson = async (url) => {
    const response = await request.get(url);
    assert.equal(response.status(), 200, `read ${new URL(url).pathname}`);
    return response.json();
  };
  const ollama = async (mode) => {
    const response = await request.post(`${ollamaUrl}/qa/${mode}`);
    assert.equal(response.status(), 204, `mock Ollama ${mode}`);
  };

  const original = { instance: await readJson(adminSettings), memory: (await readJson(preferences)).memory };
  // A saved Tavily key never comes back from the server, so the scenario could not put it back.
  if (original.instance.tavilyKeySet) throw new Error("tool-availability needs a sandbox with no saved Tavily key");

  const composer = (target) => target.getByPlaceholder("Ask anything", { exact: true });
  const composerReady = (target) => eventually(() => composer(target).isEnabled(), Boolean, { timeoutMs: 15_000, what: "the chat to hydrate" });
  const trigger = (target) => target.locator("[data-tools-trigger]").first();
  const sheetOf = (target, phone) => target.locator(`[data-tools-sheet="${phone ? "sheet" : "popover"}"]`);
  const itemIn = (sheet, label) => sheet.getByRole("listitem").filter({ has: sheet.page().getByText(label, { exact: true }) });
  const memoryRow = (target) => target.locator('[data-tool-row="memory"]');

  async function openChat(target, id) {
    await target.goto(`${origin}/c/${id}`);
    await composerReady(target);
  }

  async function openSheet(target, phone) {
    const sheet = sheetOf(target, phone);
    if (!(await sheet.isVisible())) await (phone ? trigger(target).tap() : trigger(target).click());
    await sheet.waitFor();
    await sheet.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)));
    return sheet;
  }

  async function closeSheet(target, phone) {
    await target.keyboard.press("Escape");
    await sheetOf(target, phone).waitFor({ state: "hidden" });
  }

  async function memoryPage(target) {
    await target.goto(`${origin}/memory`);
    // A phone header repeats the page title as a heading, so the page's own heading is the one inside main.
    await target.locator("main").getByRole("heading", { name: "Memory", level: 1 }).last().waitFor();
    return observe(target.locator("main"));
  }

  async function toolsPage(target) {
    await target.goto(`${origin}/tools`);
    await memoryRow(target).waitFor();
    return observe(memoryRow(target));
  }

  async function send(target, prompt, reply) {
    const replies = target.locator('[data-message-role="assistant"]');
    const before = await replies.count();
    await composer(target).fill(prompt);
    await composer(target).press("Enter");
    await replies.nth(before).getByText(reply).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
    await target.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 30_000 });
    return (await replies.nth(before).innerText()).trim();
  }

  // Presses Test until it runs. A check of the same tool less than 10 seconds ago answers 429, and the button stays.
  async function pressTest(scope, target) {
    const button = scope.getByRole("button", { name: "Test", exact: true });
    if (!(await button.count())) return "no Test";
    return eventually(async () => {
      const answered = target.waitForResponse((response) => pathOf(response) === "/api/tools/memory/test" && response.request().method() === "POST", { timeout: 30_000 });
      await button.click();
      return (await answered).status();
    }, (status) => status === 200, { timeoutMs: 30_000, intervalMs: 1_000, what: "Test on Memory to run" }).catch((error) => error.message);
  }

  // Where keyboard focus is: the focused control's role and text, and whether it sits in the tools sheet.
  const focused = (target) => target.evaluate(() => {
    const element = document.activeElement;
    return { role: element?.getAttribute("role") ?? element?.tagName.toLowerCase() ?? null, text: element?.textContent?.trim() ?? "", inSheet: Boolean(element?.closest("[data-tools-sheet]")) };
  });

  // A page that loaded once and only navigated in place keeps this mark. A reload drops it.
  const mark = (target) => target.evaluate(() => { window.__toolAvailability = true; });
  const marked = (target) => target.evaluate(() => window.__toolAvailability === true);

  try {
    await page.setViewportSize(DESKTOP);
    await useProvider();
    if (original.memory !== "on") {
      const switched = await request.patch(preferences, { data: { memory: "on" } });
      assert.equal(switched.status(), 200, "turn Memory on");
      changed.memory = true;
    }
    await ollama("ok");
    const created = await request.post(`${origin}/api/chats`);
    assert.equal(created.status(), 201, "create a chat");
    const chatId = (await created.json()).id;
    chats.push(chatId);
    await openChat(page, chatId);
    await send(page, `[qa:remember] ${TEA}`, "Saved.");

    // --- Ollama refuses: the three places agree -------------------------------------------------
    await ollama("refuse");
    const down = {};
    down.memory = await memoryPage(page);
    const ollamaLine = page.locator("main").getByText(/^Ollama /).first();
    const shown = (await ollamaLine.count()) ? (await ollamaLine.innerText()).trim() : null;
    await shot("memory-failing-desktop");
    down.tools = await toolsPage(page);
    await shot("tools-failing-desktop");
    await openChat(page, chatId);
    const sheet = await openSheet(page, false);
    down.sheet = await observe(itemIn(sheet, "Memory"));
    await shot("sheet-failing-desktop");
    await closeSheet(page, false);
    const reason = down.memory.reason;
    step("desktop /memory shows Memory as Failing with its reason, Test, and Setup instructions", unavailable(down.memory, reason), JSON.stringify({ ...down.memory, shown }));
    step("desktop /tools shows the same Failing state and reason for Memory, not Not tested", unavailable(down.tools, reason), JSON.stringify(down.tools));
    step("desktop tools sheet shows Memory as Failing with the same reason, Test, and Setup instructions, and no switch", unavailable(down.sheet, reason), JSON.stringify(down.sheet));
    step("the reason is the one Ollama gave", reason === UNREACHABLE, JSON.stringify(reason));

    const offset = logSize();
    const reply = await send(page, QUESTION, "tools:");
    const sent = providerRequest(QUESTION, offset);
    step(
      "a chat sent while Memory is Failing gets a reply, and its request carries no remember, forget, memory instruction, or saved notes",
      reply.startsWith("tools:") && sent !== null && !sent.tools.includes("remember") && !sent.tools.includes("forget") && !sent.rememberInstructions && !sent.savedNotes,
      JSON.stringify({ reply, sent }),
    );

    const storageState = await page.context().storageState();
    const phoneContext = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true, storageState });
    contexts.push(phoneContext);
    const phone = await phoneContext.newPage();
    const phoneDown = {};
    const fits = () => phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    phoneDown.memory = await memoryPage(phone);
    const memoryTouch = await touchHeights(phone.locator("main"));
    const memoryFits = await fits();
    await shot("memory-failing-375", phone);
    phoneDown.tools = await toolsPage(phone);
    const toolsTouch = await touchHeights(memoryRow(phone));
    const toolsFits = await fits();
    await shot("tools-failing-375", phone);
    await openChat(phone, chatId);
    const phoneSheet = await openSheet(phone, true);
    phoneDown.sheet = await observe(itemIn(phoneSheet, "Memory"));
    const sheetTouch = await touchHeights(itemIn(phoneSheet, "Memory"));
    await shot("sheet-failing-375", phone);
    await closeSheet(phone, true);
    step("at 375px /memory, /tools, and the tools sheet show the same Failing state and reason for Memory", ["memory", "tools", "sheet"].every((place) => unavailable(phoneDown[place], reason)), JSON.stringify(phoneDown));
    const heights = [...memoryTouch, ...toolsTouch, ...sheetTouch];
    step("at 375px every Test and Setup instructions is at least 44px tall", heights.length === 6 && heights.every((height) => height >= 44), JSON.stringify({ memoryTouch, toolsTouch, sheetTouch }));
    step("/memory and /tools have no horizontal overflow at 375px", memoryFits && toolsFits, JSON.stringify({ memoryFits, toolsFits }));

    // --- Another tool with the same rule: a Web search whose test failed --------------------------
    const closed = await request.put(adminSettings, { data: { searxngUrl: CLOSED_URL } });
    assert.equal(closed.status(), 200, "save a closed SearXNG URL");
    changed.search = true;
    const searched = await request.post(`${origin}/api/tools/web_search/test`);
    const searchBody = await searched.json();
    await openChat(page, chatId);
    const searchSheet = await openSheet(page, false);
    const search = itemIn(searchSheet, "Web search");
    const searchSeen = await observe(search);
    const configure = search.getByRole("link", { name: "Configure", exact: true });
    const configureHref = (await configure.count()) ? await configure.getAttribute("href") : null;
    await shot("sheet-web-search-failing");
    await closeSheet(page, false);
    step(
      "after a failed Web search test the sheet shows Web search as Failing with its reason, Test, and Configure, and no switch",
      searchBody.ok === false && searchSeen.word === "Failing" && searchSeen.reason === SEARCH_FAILED && searchSeen.test === 1 && searchSeen.switched === null && configureHref === "/admin#search",
      JSON.stringify({ test: searchBody.error ?? searchBody, searchSeen, configureHref }),
    );
    const restored = await request.put(adminSettings, { data: { searxngUrl: original.instance.searxngUrl } });
    assert.equal(restored.status(), 200, "restore the SearXNG URL");
    changed.search = false;

    // --- Ollama answers again: Test in the sheet, then every place without a reload ---------------
    await ollama("ok");
    await openChat(page, chatId);
    await mark(page);
    const retest = await openSheet(page, false);
    const tested = await pressTest(itemIn(retest, "Memory"), page);
    const turnedOn = await eventually(() => observe(itemIn(retest, "Memory")), (seen) => seen.switched === "true" && seen.word === null, { timeoutMs: 15_000, what: "Memory to show its switch after Test" })
      .catch(() => observe(itemIn(retest, "Memory")));
    const switchFocus = await focused(page);
    await shot("sheet-ready-after-test-desktop");
    step(
      "after Ollama answers, Test in the sheet turns Memory back into a switch that is on, and focus moves to that switch",
      tested === 200 && turnedOn.switched === "true" && turnedOn.word === null && turnedOn.reason === "" && switchFocus.role === "switch" && switchFocus.inSheet,
      JSON.stringify({ tested, turnedOn, switchFocus }),
    );

    await retest.getByRole("link", { name: "Tools", exact: true }).click();
    await page.waitForURL(`${origin}/tools`);
    const toolsUp = await eventually(() => observe(memoryRow(page)), (seen) => seen.word === "Working", { timeoutMs: 10_000, what: "/tools to show Memory Working" }).catch(() => observe(memoryRow(page)));
    await shot("tools-ready-desktop");
    await page.getByRole("link", { name: "Memory", exact: true }).click();
    await page.waitForURL(`${origin}/memory`);
    const memoryUp = await eventually(() => observe(page.locator("main")), (seen) => seen.word === "Working", { timeoutMs: 10_000, what: "/memory to show Working" }).catch(() => observe(page.locator("main")));
    await shot("memory-ready-desktop");
    await page.goBack();
    await page.waitForURL(`${origin}/tools`);
    const toolsBack = await eventually(() => observe(memoryRow(page)), (seen) => seen.word !== null, { timeoutMs: 10_000, what: "/tools after Back" }).catch(() => observe(memoryRow(page)));
    await page.goBack();
    await page.waitForURL(`${origin}/c/${chatId}`);
    await composerReady(page);
    const sheetBack = await observe(itemIn(await openSheet(page, false), "Memory"));
    await closeSheet(page, false);
    const stayed = await marked(page);
    step(
      "after that Test, /tools, /memory, and the chat show Memory as ready, through links and Back, with no reload",
      toolsUp.word === "Working" && toolsUp.reason === "" && memoryUp.word === "Working" && memoryUp.reason === "" && toolsBack.word === "Working" && sheetBack.switched === "true" && sheetBack.word === null && stayed,
      JSON.stringify({ toolsUp, memoryUp, toolsBack, sheetBack, stayed }),
    );

    // --- At 375px: Test on /memory recovers the page in place, and the other places agree --------
    await ollama("refuse");
    const phoneAgain = await memoryPage(phone);
    await mark(phone);
    await ollama("ok");
    const phoneTested = await pressTest(phone.locator("main"), phone);
    const phoneUp = await eventually(() => observe(phone.locator("main")), (seen) => seen.word === "Working", { timeoutMs: 15_000, what: "/memory to show Working after Test" }).catch(() => observe(phone.locator("main")));
    const phoneStayed = await marked(phone);
    const testFocus = await focused(phone);
    await shot("memory-ready-375", phone);
    step(
      "at 375px Test on /memory turns Failing into Working with no reload, and focus stays on Test",
      unavailable(phoneAgain, phoneAgain.reason) && phoneTested === 200 && phoneUp.word === "Working" && phoneUp.reason === "" && phoneStayed && testFocus.role === "button" && testFocus.text === "Test",
      JSON.stringify({ phoneAgain, phoneTested, phoneUp, phoneStayed, testFocus }),
    );
    const phoneTools = await toolsPage(phone);
    await shot("tools-ready-375", phone);
    await openChat(phone, chatId);
    const phoneSheetUp = await observe(itemIn(await openSheet(phone, true), "Memory"));
    await shot("sheet-ready-375", phone);
    await closeSheet(phone, true);
    step("at 375px /tools and the tools sheet show Memory as ready", phoneTools.word === "Working" && phoneTools.reason === "" && phoneSheetUp.switched === "true" && phoneSheetUp.word === null, JSON.stringify({ phoneTools, phoneSheetUp }));

    // --- Test on /tools reaches a chat that Back restores from the router's cache ----------------
    // A status change the tab did not ask for leaves that cached chat as it was, so each Test refreshes server data.
    await ollama("refuse");
    await memoryPage(page);
    await openChat(page, chatId);
    const cachedBefore = await observe(itemIn(await openSheet(page, false), "Memory"));
    await closeSheet(page, false);
    await page.getByRole("link", { name: "Tools", exact: true }).click();
    await page.waitForURL(`${origin}/tools`);
    await ollama("ok");
    const toolsTested = await pressTest(memoryRow(page), page);
    await page.goBack();
    await page.waitForURL(`${origin}/c/${chatId}`);
    await composerReady(page);
    const cachedAfter = await observe(itemIn(await openSheet(page, false), "Memory"));
    await closeSheet(page, false);
    step(
      "Test on /tools, then Back to the chat, shows Memory as a switch again",
      cachedBefore.word === "Failing" && toolsTested === 200 && cachedAfter.switched === "true" && cachedAfter.word === null,
      JSON.stringify({ cachedBefore, toolsTested, cachedAfter }),
    );

    // --- With Memory ready, the switch works as before -------------------------------------------
    await openChat(page, chatId);
    const toggles = [];
    for (const on of [false, true]) {
      const switchSheet = await openSheet(page, false);
      const saved = page.waitForResponse((response) => response.request().method() === "PATCH" && pathOf(response) === `/api/chats/${chatId}`);
      await itemIn(switchSheet, "Memory").getByRole("switch").click();
      const answer = await saved;
      toggles.push({ on, status: answer.status(), disabledTools: (await answer.json()).disabledTools });
      await closeSheet(page, false);
    }
    const nextOffset = logSize();
    const nextReply = await send(page, QUESTION, "tools:");
    const next = providerRequest(QUESTION, nextOffset);
    step(
      "with Memory ready, turning it off and on in the sheet saves each switch, and the next reply gets the memory tools, instruction, and saved notes",
      toggles.length === 2 && toggles.every((toggle) => toggle.status === 200 && toggle.disabledTools.includes("memory") === !toggle.on) &&
        next !== null && next.tools.includes("remember") && next.tools.includes("forget") && next.rememberInstructions && next.savedNotes,
      JSON.stringify({ toggles, nextReply, next }),
    );
  } finally {
    await request.post(`${ollamaUrl}/qa/ok`).catch(() => {});
    if (changed.search) await request.put(adminSettings, { data: { searxngUrl: original.instance.searxngUrl } }).catch(() => {});
    if (changed.memory) await request.patch(preferences, { data: { memory: original.memory } }).catch(() => {});
    for (const id of chats) await request.delete(`${origin}/api/chats/${id}`).catch(() => {});
    const { memories } = await readJson(`${origin}/api/memories?q=${encodeURIComponent("green tea")}`);
    for (const memory of memories.filter((item) => item.text === TEA)) await request.delete(`${origin}/api/memories/${memory.id}`).catch(() => {});
    for (const context of contexts) await context.close().catch(() => {});
    const after = { instance: await readJson(adminSettings), memory: (await readJson(preferences)).memory };
    const memoryView = (await readJson(`${origin}/api/tools`)).tools.find((tool) => tool.id === "memory");
    const memoryState = typeof memoryView?.status === "string" ? memoryView.status : memoryView?.status?.state;
    step(
      "the scenario leaves the search URL and the Memory switch as it found them, and Memory not Failing",
      after.instance.searxngUrl === original.instance.searxngUrl && after.memory === original.memory && memoryState !== "failing",
      JSON.stringify({ searxngUrl: after.instance.searxngUrl, memory: after.memory, memoryState }),
    );
  }
}
