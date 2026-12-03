import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { eventually } from "../../../../src/lib/eventually.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const requestLog = path.join(repoRoot, ".verify", "mock-requests.jsonl");
const dbFile = path.join(repoRoot, ".verify", "sandbox", "data", "orbit.db");

const LIMITED = "Text search only";
const STATUS_WORDS = ["Working", "Failing", "Not tested", "Off", "On", LIMITED];
const SETUP_ANCHOR = "#memory-embeddings";
const STORAGE_FAILED = "Memory storage is unavailable.";
const CLOSED_URL = "http://127.0.0.1:9";
const SEARCH_FAILED = "Search is unavailable";
const TEA = "I prefer green tea";
const OOLONG = "I keep oolong for Sundays";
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
    // The question shares words with TEA but not the whole text, so TEA in the message is a recalled note.
    recalled: JSON.stringify(entry.body.messages?.at(-1) ?? null).includes(TEA),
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

// Memory works on full-text search alone: the same word, Test, and the setup link in every place, and in the sheet a
// switch that stays on, so it never reads like the ready state.
const limited = (seen, place) =>
  seen.word === LIMITED && seen.reason === "" && seen.test === 1 && Boolean(seen.setup?.endsWith(SETUP_ANCHOR)) &&
  seen.switched === (place === "sheet" ? "true" : null);
// Memory is left out of the chat: Failing with the stored reason, Test, no switch, and no Ollama steps for a storage fault.
const failing = (seen) => seen.word === "Failing" && seen.reason === STORAGE_FAILED && seen.test === 1 && seen.setup === null && seen.switched === null;
// Memory works in full: Working on a page, and in the sheet a bare switch that is on.
const ready = (seen, place) => place === "sheet"
  ? seen.switched === "true" && seen.word === null && seen.test === 0 && seen.setup === null
  : seen.word === "Working" && seen.reason === "" && seen.setup === null;

// Controls a phone user taps must be at least 44px tall.
const touchHeights = (scope) => scope.evaluate((element) =>
  [...element.querySelectorAll("button, a[href]")]
    .filter((control) => /^(Test|Setup instructions)$/.test(control.textContent.trim()))
    .map((control) => Math.round(control.getBoundingClientRect().height)),
);

function withDb(use) {
  const db = new Database(dbFile, { fileMustExist: true });
  try {
    db.pragma("busy_timeout = 5000");
    return use(db);
  } finally {
    db.close();
  }
}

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
  const memoryStatus = async () => (await readJson(`${origin}/api/tools`)).tools.find((tool) => tool.id === "memory")?.status ?? null;
  const memoriesNamed = async (text) => (await readJson(`${origin}/api/memories?q=${encodeURIComponent(text)}`)).memories.filter((memory) => memory.text === text);

  const original = { instance: await readJson(adminSettings), memory: (await readJson(preferences)).memory, status: await memoryStatus() };
  // A saved Tavily key never comes back from the server, so the scenario could not put it back.
  if (original.instance.tavilyKeySet) throw new Error("tool-availability needs a sandbox with no saved Tavily key");
  const userId = (await readJson(`${origin}/api/auth/get-session`))?.user?.id;
  assert.ok(userId, "the scenario needs a signed-in account");
  // Memory's tool_status row as the scenario found it. The scenario puts it back, so later scenarios start from it.
  const savedRow = withDb((db) => db.prepare("SELECT * FROM tool_status WHERE user_id = ? AND tool_id = 'memory'").get(userId) ?? null);
  const restoreSavedRow = () => withDb((db) => {
    db.prepare("DELETE FROM tool_status WHERE user_id = ? AND tool_id = 'memory'").run(userId);
    if (!savedRow) return;
    const columns = Object.keys(savedRow);
    db.prepare(`INSERT INTO tool_status (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...columns.map((column) => savedRow[column]));
  });
  // What Orbit stores when a memory call fails on storage, such as a remember that SQLite would not save: the reason,
  // newer than the last good call. Nothing in a browser can break SQLite, so the scenario writes that row.
  const storageFails = () => withDb((db) => db.prepare(
    `INSERT INTO tool_status (user_id, tool_id, last_failed_at, last_error) VALUES (?, 'memory', ?, ?)
     ON CONFLICT (user_id, tool_id) DO UPDATE SET last_failed_at = excluded.last_failed_at, last_error = excluded.last_error`,
  ).run(userId, Date.now(), STORAGE_FAILED));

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

  // Sends a prompt and waits for `reply` in the new answer. A reply that never shows comes back as ok false.
  async function send(target, prompt, reply) {
    const replies = target.locator('[data-message-role="assistant"]');
    const before = await replies.count();
    await composer(target).fill(prompt);
    await composer(target).press("Enter");
    const ok = await replies.nth(before).getByText(reply).filter({ visible: true }).first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
    await target.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 30_000 }).catch(() => {});
    const text = ((await replies.nth(before).innerText({ timeout: 5_000 }).catch(() => "")) ?? "").trim();
    return { ok, text };
  }

  // Turns Memory off and then on again from the sheet. Each answer is the PATCH that saved the switch.
  async function toggleMemory(target, chatId) {
    const toggles = [];
    for (const on of [false, true]) {
      const sheet = await openSheet(target, false);
      const toggle = itemIn(sheet, "Memory").getByRole("switch");
      if (!(await toggle.count())) {
        toggles.push({ on, error: "no switch" });
        await closeSheet(target, false);
        break;
      }
      const saved = target.waitForResponse((response) => response.request().method() === "PATCH" && pathOf(response) === `/api/chats/${chatId}`);
      await toggle.click();
      const answer = await saved;
      toggles.push({ on, status: answer.status(), disabledTools: (await answer.json()).disabledTools });
      await closeSheet(target, false);
    }
    return toggles;
  }
  const toggledBoth = (toggles) => toggles.length === 2 && toggles.every((toggle) => toggle.status === 200 && toggle.disabledTools.includes("memory") === !toggle.on);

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
    assert.ok((await send(page, `[qa:remember] ${TEA}`, "Saved.")).ok, "save a memory while Ollama answers");

    // --- Ollama refuses: memory keeps working on full-text search, and the three places agree -----------
    await ollama("refuse");
    const downSave = await send(page, `[qa:remember] ${OOLONG}`, "Saved.");
    const oolong = (await memoriesNamed(OOLONG))[0] ?? null;
    step(
      "with Ollama refusing, remember still saves a memory, which waits for its embedding",
      downSave.ok && oolong?.embedded === false,
      JSON.stringify({ reply: downSave.text, oolong }),
    );

    const down = {};
    down.memory = await memoryPage(page);
    await shot("memory-limited-desktop");
    down.tools = await toolsPage(page);
    await shot("tools-limited-desktop");
    await openChat(page, chatId);
    const sheet = await openSheet(page, false);
    down.sheet = await observe(itemIn(sheet, "Memory"));
    await shot("sheet-limited-desktop");
    await closeSheet(page, false);
    step("desktop /memory shows Memory as Text search only, with Test and Setup instructions", limited(down.memory, "page"), JSON.stringify(down.memory));
    step("desktop /tools shows the same Text search only state for Memory, with Test and Setup instructions", limited(down.tools, "page"), JSON.stringify(down.tools));
    step("desktop tools sheet shows Memory as Text search only with Test and Setup instructions, and keeps its switch on", limited(down.sheet, "sheet"), JSON.stringify(down.sheet));

    const limitedToggles = await toggleMemory(page, chatId);
    step("while Memory is Text search only, its switch turns it off and on again, and each switch saves", toggledBoth(limitedToggles), JSON.stringify(limitedToggles));

    const offset = logSize();
    const reply = await send(page, QUESTION, "tools:");
    const sent = providerRequest(QUESTION, offset);
    step(
      "a chat sent while Memory is Text search only gets remember, forget, the memory instruction, and the saved note found by text",
      reply.ok && sent !== null && sent.tools.includes("remember") && sent.tools.includes("forget") && sent.rememberInstructions && sent.recalled,
      JSON.stringify({ reply: reply.text, sent }),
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
    await shot("memory-limited-375", phone);
    phoneDown.tools = await toolsPage(phone);
    const toolsTouch = await touchHeights(memoryRow(phone));
    const toolsFits = await fits();
    await shot("tools-limited-375", phone);
    await openChat(phone, chatId);
    const phoneSheet = await openSheet(phone, true);
    phoneDown.sheet = await observe(itemIn(phoneSheet, "Memory"));
    const sheetTouch = await touchHeights(itemIn(phoneSheet, "Memory"));
    await shot("sheet-limited-375", phone);
    await closeSheet(phone, true);
    step(
      "at 375px /memory, /tools, and the tools sheet show the same Text search only state, and the sheet keeps the switch",
      limited(phoneDown.memory, "page") && limited(phoneDown.tools, "page") && limited(phoneDown.sheet, "sheet"),
      JSON.stringify(phoneDown),
    );
    const heights = [...memoryTouch, ...toolsTouch, ...sheetTouch];
    step("at 375px every Test and Setup instructions is at least 44px tall", heights.length === 6 && heights.every((height) => height >= 44), JSON.stringify({ memoryTouch, toolsTouch, sheetTouch }));
    step("/memory and /tools have no horizontal overflow at 375px", memoryFits && toolsFits, JSON.stringify({ memoryFits, toolsFits }));

    // --- A memory call failed on storage: Failing everywhere, and the chat leaves memory out ----------------
    storageFails();
    const broken = {};
    broken.memory = await memoryPage(page);
    broken.tools = await toolsPage(page);
    await openChat(page, chatId);
    broken.sheet = await observe(itemIn(await openSheet(page, false), "Memory"));
    await shot("sheet-failing-desktop");
    await closeSheet(page, false);
    step(
      "after a memory call fails on storage, /memory, /tools, and the sheet show Memory as Failing with that reason and Test, and no switch",
      failing(broken.memory) && failing(broken.tools) && failing(broken.sheet),
      JSON.stringify(broken),
    );
    const brokenOffset = logSize();
    const brokenReply = await send(page, QUESTION, "tools:");
    const brokenSent = providerRequest(QUESTION, brokenOffset);
    step(
      "a chat sent while Memory is Failing gets a reply, and its request carries no remember, forget, memory instruction, or saved notes",
      brokenReply.ok && brokenSent !== null && !brokenSent.tools.includes("remember") && !brokenSent.tools.includes("forget") && !brokenSent.rememberInstructions && !brokenSent.savedNotes,
      JSON.stringify({ reply: brokenReply.text, sent: brokenSent }),
    );
    await openChat(page, chatId);
    const brokenSheet = await openSheet(page, false);
    const repaired = await pressTest(itemIn(brokenSheet, "Memory"), page);
    const repairedSeen = await eventually(() => observe(itemIn(brokenSheet, "Memory")), (seen) => seen.word !== "Failing", { timeoutMs: 15_000, what: "Memory to leave Failing after Test" })
      .catch(() => observe(itemIn(brokenSheet, "Memory")));
    const repairedFocus = await focused(page);
    await closeSheet(page, false);
    step(
      "Test in the sheet, with storage working and Ollama still refusing, turns Failing into Text search only with the switch back, and focus moves to that switch",
      repaired === 200 && limited(repairedSeen, "sheet") && repairedFocus.role === "switch" && repairedFocus.inSheet,
      JSON.stringify({ repaired, repairedSeen, repairedFocus }),
    );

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
    const turnedOn = await eventually(() => observe(itemIn(retest, "Memory")), (seen) => ready(seen, "sheet"), { timeoutMs: 15_000, what: "Memory to show a bare switch after Test" })
      .catch(() => observe(itemIn(retest, "Memory")));
    const switchFocus = await focused(page);
    await shot("sheet-ready-desktop");
    step(
      "after Ollama answers, Test in the sheet turns Text search only into a bare switch that is on, and focus moves to that switch",
      tested === 200 && ready(turnedOn, "sheet") && switchFocus.role === "switch" && switchFocus.inSheet,
      JSON.stringify({ tested, turnedOn, switchFocus }),
    );

    await retest.getByRole("link", { name: "Tools", exact: true }).click();
    await page.waitForURL(`${origin}/tools`);
    const toolsUp = await eventually(() => observe(memoryRow(page)), (seen) => ready(seen, "page"), { timeoutMs: 10_000, what: "/tools to show Memory Working" }).catch(() => observe(memoryRow(page)));
    await shot("tools-ready-desktop");
    await page.getByRole("link", { name: "Memory", exact: true }).click();
    await page.waitForURL(`${origin}/memory`);
    const memoryUp = await eventually(() => observe(page.locator("main")), (seen) => ready(seen, "page"), { timeoutMs: 10_000, what: "/memory to show Working" }).catch(() => observe(page.locator("main")));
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
      ready(toolsUp, "page") && ready(memoryUp, "page") && ready(toolsBack, "page") && ready(sheetBack, "sheet") && stayed,
      JSON.stringify({ toolsUp, memoryUp, toolsBack, sheetBack, stayed }),
    );
    const filled = await eventually(async () => (await memoriesNamed(OOLONG))[0] ?? null, (memory) => memory?.embedded === true, { timeoutMs: 10_000, what: "the memory saved while Ollama refused to get its embedding" })
      .catch(async () => (await memoriesNamed(OOLONG))[0] ?? null);
    step("once Ollama answers, the memory saved while it refused gets its embedding", filled?.embedded === true, JSON.stringify(filled));

    // --- At 375px: Test on /memory recovers the page in place, and the other places agree --------
    await ollama("refuse");
    const phoneAgain = await memoryPage(phone);
    await mark(phone);
    await ollama("ok");
    const phoneTested = await pressTest(phone.locator("main"), phone);
    const phoneUp = await eventually(() => observe(phone.locator("main")), (seen) => ready(seen, "page"), { timeoutMs: 15_000, what: "/memory to show Working after Test" }).catch(() => observe(phone.locator("main")));
    const phoneStayed = await marked(phone);
    const testFocus = await focused(phone);
    await shot("memory-ready-375", phone);
    step(
      "at 375px Test on /memory turns Text search only into Working with no reload, and focus stays on Test",
      limited(phoneAgain, "page") && phoneTested === 200 && ready(phoneUp, "page") && phoneStayed && testFocus.role === "button" && testFocus.text === "Test",
      JSON.stringify({ phoneAgain, phoneTested, phoneUp, phoneStayed, testFocus }),
    );
    const phoneTools = await toolsPage(phone);
    await shot("tools-ready-375", phone);
    await openChat(phone, chatId);
    const phoneSheetUp = await observe(itemIn(await openSheet(phone, true), "Memory"));
    await shot("sheet-ready-375", phone);
    await closeSheet(phone, true);
    step("at 375px /tools and the tools sheet show Memory as ready", ready(phoneTools, "page") && ready(phoneSheetUp, "sheet"), JSON.stringify({ phoneTools, phoneSheetUp }));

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
      "Test on /tools, then Back to the chat, shows Memory as a bare switch again",
      limited(cachedBefore, "sheet") && toolsTested === 200 && ready(cachedAfter, "sheet"),
      JSON.stringify({ cachedBefore, toolsTested, cachedAfter }),
    );

    // --- With Memory ready, the switch works as before -------------------------------------------
    await openChat(page, chatId);
    const readyToggles = await toggleMemory(page, chatId);
    const nextOffset = logSize();
    const nextReply = await send(page, QUESTION, "tools:");
    const next = providerRequest(QUESTION, nextOffset);
    step(
      "with Memory ready, turning it off and on in the sheet saves each switch, and the next reply gets the memory tools, instruction, and saved notes",
      toggledBoth(readyToggles) && nextReply.ok && next !== null && next.tools.includes("remember") && next.tools.includes("forget") && next.rememberInstructions && next.recalled,
      JSON.stringify({ readyToggles, nextReply: nextReply.text, next }),
    );
  } finally {
    await request.post(`${ollamaUrl}/qa/ok`).catch(() => {});
    if (changed.search) await request.put(adminSettings, { data: { searxngUrl: original.instance.searxngUrl } }).catch(() => {});
    if (changed.memory) await request.patch(preferences, { data: { memory: original.memory } }).catch(() => {});
    for (const id of chats) await request.delete(`${origin}/api/chats/${id}`).catch(() => {});
    for (const text of [TEA, OOLONG]) {
      for (const memory of await memoriesNamed(text).catch(() => [])) await request.delete(`${origin}/api/memories/${memory.id}`).catch(() => {});
    }
    for (const context of contexts) await context.close().catch(() => {});
    restoreSavedRow();
    const after = { instance: await readJson(adminSettings), memory: (await readJson(preferences)).memory, status: await memoryStatus() };
    step(
      "the scenario leaves the search URL, the Memory switch, and Memory's status as it found them",
      after.instance.searxngUrl === original.instance.searxngUrl && after.memory === original.memory && JSON.stringify(after.status) === JSON.stringify(original.status),
      JSON.stringify({ searxngUrl: after.instance.searxngUrl, memory: after.memory, status: after.status, before: original.status }),
    );
  }
}
