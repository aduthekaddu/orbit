import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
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
const REFUSED = "I keep jasmine for guests";
const QUESTION = "[qa:tools] What tea do I prefer?";
const TITLE_PROMPT = "Write a title of at most six words.";
const SAVED_NOTES = "Saved notes follow";
const REMEMBER_INSTRUCTIONS = "Call remember only when";
const REFUSE_TRIGGER = "qa_tool_availability_refuses_memories";
const FTS = "memories_fts";
const FTS_MOVED = "memories_fts_qa_moved";
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 375, height: 812 };
const WORD_OF = { working: "Working", limited: LIMITED, failing: "Failing", untested: "Not tested" };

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

// Every place shows a tool's status with Test beside a problem. In the sheet the switch stays, in every state, so the
// chat can still turn the tool off.
const switchIn = (seen, place) => seen.switched === (place === "sheet" ? "true" : null);
// Memory works on full-text search alone: the word, Test, and the setup link, and no alert.
const limited = (seen, place) =>
  seen.word === LIMITED && seen.reason === "" && seen.test === 1 && Boolean(seen.setup?.endsWith(SETUP_ANCHOR)) && switchIn(seen, place);
// Memory storage failed: Failing with the stored reason and Test, and no Ollama steps for a storage fault.
const failing = (seen, place) => seen.word === "Failing" && seen.reason === STORAGE_FAILED && seen.test === 1 && seen.setup === null && switchIn(seen, place);
// Memory works in full: Working on a page, and in the sheet a bare switch that is on.
const ready = (seen, place) => place === "sheet"
  ? seen.switched === "true" && seen.word === null && seen.test === 0 && seen.setup === null
  : seen.word === "Working" && seen.reason === "" && seen.setup === null;

// Controls a phone user taps must be at least 44px tall.
const touchHeights = (scope) => scope.evaluate((element) =>
  [...element.querySelectorAll("button, a[href]")]
    .filter((control) => /^(Test|Setup instructions)$/.test(control.textContent.trim()))
    // A button is 40 high on a phone (a text link is a line) and its ::after makes the 44px hit area.
    .map((control) => {
      // The hit area that answers a touch: the box, or the ::after the base layer adds, which elementFromPoint finds.
      control.scrollIntoView({ block: "center", inline: "center" });
      const box = control.getBoundingClientRect();
      const grow = Math.max(0, (44 - box.height) / 2);
      const cx = box.left + box.width / 2;
      const hits = (y) => { const found = document.elementFromPoint(cx, y); return found !== null && (control === found || control.contains(found)); };
      return Math.round(grow > 0 && !(hits(box.top - grow + 0.5) && hits(box.bottom + grow - 0.5)) ? box.height : box.height + 2 * grow);
    }),
);

function withDb(use) {
  const db = new Database(dbFile, { fileMustExist: true });
  try {
    db.pragma("busy_timeout = 5000");
    // Renaming the full-text index rewrites every trigger, and one of them names the vector table.
    sqliteVec.load(db);
    return use(db);
  } finally {
    db.close();
  }
}

// A browser cannot break SQLite, so the scenario does it to the sandbox database: a trigger that refuses every new
// memory, as a full disk would, or a full-text index under another name, as a broken index would.
const refuseMemories = () => withDb((db) => db.exec(`CREATE TRIGGER IF NOT EXISTS ${REFUSE_TRIGGER} BEFORE INSERT ON memories BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END`));
const acceptMemories = () => withDb((db) => db.exec(`DROP TRIGGER IF EXISTS ${REFUSE_TRIGGER}`));
const tableExists = (db, name) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
const moveIndex = () => withDb((db) => db.exec(`ALTER TABLE ${FTS} RENAME TO ${FTS_MOVED}`));
// Without its vector table, saving still works, but a delete, the memory list, and the vector search fail.
const vectorRows = () => withDb((db) => tableExists(db, "memories_vec") ? db.prepare("SELECT rowid AS id, user_id, hex(embedding) AS embedding FROM memories_vec ORDER BY rowid").all() : []);
// The rows and the definition the scenario found, so it puts back the vectors of memories that were there before it.
let heldVectors = null;
const dropVectors = () => withDb((db) => {
  if (tableExists(db, "memories_vec")) {
    heldVectors = {
      sql: db.prepare("SELECT sql FROM sqlite_master WHERE name = 'memories_vec'").pluck().get(),
      rows: db.prepare("SELECT rowid AS id, user_id, embedding FROM memories_vec").all(),
    };
  }
  db.exec("DROP TABLE IF EXISTS memories_vec");
});
const restoreVectors = () => withDb((db) => {
  db.exec(heldVectors?.sql ?? "CREATE VIRTUAL TABLE IF NOT EXISTS memories_vec USING vec0(user_id text partition key, embedding float[768])");
  if (!heldVectors) return;
  const insert = db.prepare("INSERT INTO memories_vec (rowid, user_id, embedding) VALUES (?, ?, ?)");
  for (const row of heldVectors.rows) insert.run(BigInt(row.id), row.user_id, row.embedding);
  heldVectors = null;
});
const restoreIndex = () => withDb((db) => {
  if (tableExists(db, FTS_MOVED) && !tableExists(db, FTS)) db.exec(`ALTER TABLE ${FTS_MOVED} RENAME TO ${FTS}`);
});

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
  const created = [];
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
  const memoriesNamed = async (text) => (await readJson(`${origin}/api/memories?q=${encodeURIComponent(text)}`)).memories.filter((memory) => memory.text === text);
  // The scenario deletes only the memories it made, so it records each one's id as it saves it.
  const keep = async (text) => {
    const [memory] = await memoriesNamed(text);
    if (memory && !created.includes(memory.id)) created.push(memory.id);
    return memory ?? null;
  };
  // A Test of the same tool less than 10 seconds ago answers 429, so this asks until one runs.
  let lastTestAt = 0;
  const testByApi = async (id = "memory") => {
    const answer = await eventually(async () => {
      const response = await request.post(`${origin}/api/tools/${id}/test`);
      return { status: response.status(), body: await response.json().catch(() => null) };
    }, (reply) => reply.status === 200, { timeoutMs: 30_000, intervalMs: 1_000, what: `a Test of ${id} to run` });
    lastTestAt = Date.now();
    return answer;
  };
  // A Test that must start on its first press waits until the last one is more than 10 seconds old.
  const restAfterTest = () => eventually(() => Date.now() - lastTestAt, (ms) => ms >= 10_500, { timeoutMs: 15_000, intervalMs: 500, what: "10 seconds since the last Test" });

  const original = { instance: await readJson(adminSettings), memory: (await readJson(preferences)).memory };
  // A saved Tavily key never comes back from the server, so the scenario could not put it back.
  if (original.instance.tavilyKeySet) throw new Error("tool-availability needs a sandbox with no saved Tavily key");
  for (const text of [TEA, OOLONG, REFUSED]) {
    if ((await memoriesNamed(text)).length > 0) throw new Error(`tool-availability needs a sandbox with no memory "${text}", which it would save and then delete`);
  }
  const userId = (await readJson(`${origin}/api/auth/get-session`))?.user?.id;
  assert.ok(userId, "the scenario needs a signed-in account");
  // Memory's tool_status row as the scenario found it. The scenario puts it back, so later scenarios start from it.
  const readSavedRow = () => withDb((db) => db.prepare("SELECT * FROM tool_status WHERE user_id = ? AND tool_id = 'memory'").get(userId) ?? null);
  const savedRow = readSavedRow();
  const restoreSavedRow = () => withDb((db) => {
    db.prepare("DELETE FROM tool_status WHERE user_id = ? AND tool_id = 'memory'").run(userId);
    if (!savedRow) return;
    const columns = Object.keys(savedRow);
    db.prepare(`INSERT INTO tool_status (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...columns.map((column) => savedRow[column]));
  });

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
    // The sheet opens at once and its switches follow when their code arrives; the loading rows pulse until then.
    await sheet.getByRole("status", { name: "Loading", exact: true }).waitFor({ state: "hidden", timeout: 10_000 });
    // `finished` rejects when an animation is cancelled, for example when its element leaves. A cancelled animation has ended too.
    await sheet.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime)).map((animation) => animation.finished.catch(() => null))));
    return sheet;
  }

  async function closeSheet(target, phone) {
    await target.keyboard.press("Escape");
    await sheetOf(target, phone).waitFor({ state: "hidden" });
  }

  async function memoryPage(target) {
    await target.goto(`${origin}/memory`);
    // On a phone the shell's header holds the title and the page's own is out of the accessibility tree, so the page is read as attached.
    await target.locator("main [data-page-title]").waitFor({ state: "attached" });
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

  // Turns a tool off and then on again from the sheet. Each answer is the PATCH that saved the switch.
  async function toggleTool(target, chatId, label = "Memory", id = "memory") {
    const toggles = [];
    for (const on of [false, true]) {
      const sheet = await openSheet(target, false);
      const toggle = itemIn(sheet, label).getByRole("switch");
      if (!(await toggle.count())) {
        toggles.push({ on, error: "no switch" });
        await closeSheet(target, false);
        break;
      }
      const saved = target.waitForResponse((response) => response.request().method() === "PATCH" && pathOf(response) === `/api/chats/${chatId}`);
      await toggle.click();
      const answer = await saved;
      toggles.push({ on, status: answer.status(), off: (await answer.json()).disabledTools.includes(id) });
      await closeSheet(target, false);
    }
    return toggles;
  }
  const toggledBoth = (toggles) => toggles.length === 2 && toggles.every((toggle) => toggle.status === 200 && toggle.off === !toggle.on);

  // Presses Test until it runs. A check of the same tool less than 10 seconds ago answers 429, and the button stays.
  async function pressTest(scope, target, id = "memory") {
    const button = scope.getByRole("button", { name: "Test", exact: true });
    if (!(await button.count())) return { status: "no Test", body: null };
    const ran = await eventually(async () => {
      const answered = target.waitForResponse((response) => pathOf(response) === `/api/tools/${id}/test` && response.request().method() === "POST", { timeout: 30_000 });
      await button.click();
      const response = await answered;
      return { status: response.status(), body: await response.json().catch(() => null) };
    }, (answer) => answer.status === 200, { timeoutMs: 30_000, intervalMs: 1_000, what: `Test on ${id} to run` }).catch((error) => ({ status: error.message, body: null }));
    if (ran.status === 200) lastTestAt = Date.now();
    return ran;
  }

  // Where keyboard focus is: the focused control's role and text, whether it sits in the tools sheet, and the tool row.
  const focused = (target) => target.evaluate(() => {
    const element = document.activeElement;
    const item = element?.closest("li");
    return {
      role: element?.getAttribute("role") ?? element?.tagName.toLowerCase() ?? null,
      text: element?.textContent?.trim() ?? "",
      inSheet: Boolean(element?.closest("[data-tools-sheet]")),
      tool: item?.querySelector("label")?.textContent?.trim() ?? null,
    };
  });
  const onTest = (focus, tool) => focus.role === "button" && focus.text === "Test" && focus.inSheet && focus.tool === tool;

  // A page that loaded once and only navigated in place keeps this mark. A reload drops it.
  const mark = (target) => target.evaluate(() => { window.__toolAvailability = true; });
  const marked = (target) => target.evaluate(() => window.__toolAvailability === true);
  // What a browser does when the person switches back to a tab: the page reads hidden, then visible again.
  const showAgain = (target) => target.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    delete document.visibilityState;
    document.dispatchEvent(new Event("visibilitychange"));
  });

  try {
    await page.setViewportSize(DESKTOP);
    await useProvider();
    if (original.memory !== "on") {
      const switched = await request.patch(preferences, { data: { memory: "on" } });
      assert.equal(switched.status(), 200, "turn Memory on");
      changed.memory = true;
    }
    await ollama("ok");
    const created201 = await request.post(`${origin}/api/chats`);
    assert.equal(created201.status(), 201, "create a chat");
    const chatId = (await created201.json()).id;
    chats.push(chatId);
    await openChat(page, chatId);
    assert.ok((await send(page, `[qa:remember] ${TEA}`, "Saved.")).ok, "save a memory while Ollama answers");
    assert.ok(await keep(TEA), "the saved memory is listed");

    // --- Ollama refuses: memory keeps working on full-text search, and the three places agree -----------
    await ollama("refuse");
    const downSave = await send(page, `[qa:remember] ${OOLONG}`, "Saved.");
    const oolong = await keep(OOLONG);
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

    const limitedToggles = await toggleTool(page, chatId);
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

    // --- Test in the sheet moves Memory between Text search only and Failing, and focus stays on Test --------
    await openChat(page, chatId);
    moveIndex();
    const brokenSheet = await openSheet(page, false);
    const broke = await pressTest(itemIn(brokenSheet, "Memory"), page);
    const brokeSeen = await eventually(() => observe(itemIn(brokenSheet, "Memory")), (seen) => seen.word === "Failing", { timeoutMs: 15_000, what: "Memory to read Failing after Test" })
      .catch(() => observe(itemIn(brokenSheet, "Memory")));
    // Focus is read once the busy Test has given its label back.
    const brokeFocus = await eventually(() => focused(page), (focus) => focus.text !== "Testing", { timeoutMs: 15_000, what: "the Test button to stop reading Testing" }).catch(() => focused(page));
    await shot("sheet-failing-desktop");
    step(
      "with the full-text index gone, Test in the sheet turns Text search only into Failing with its reason, keeps the switch, and keeps focus on Test",
      broke.status === 200 && broke.body?.ok === false && failing(brokeSeen, "sheet") && onTest(brokeFocus, "Memory"),
      JSON.stringify({ status: broke.status, error: broke.body?.error, brokeSeen, brokeFocus }),
    );
    restoreIndex();
    const fixed = await pressTest(itemIn(brokenSheet, "Memory"), page);
    const fixedSeen = await eventually(() => observe(itemIn(brokenSheet, "Memory")), (seen) => seen.word === LIMITED, { timeoutMs: 15_000, what: "Memory to read Text search only after Test" })
      .catch(() => observe(itemIn(brokenSheet, "Memory")));
    const fixedFocus = await eventually(() => focused(page), (focus) => focus.text !== "Testing", { timeoutMs: 15_000, what: "the Test button to stop reading Testing" }).catch(() => focused(page));
    await closeSheet(page, false);
    step(
      "with the index back and Ollama still refusing, Test in the sheet turns Failing into Text search only, and focus stays on Test",
      fixed.status === 200 && fixed.body?.ok === true && limited(fixedSeen, "sheet") && onTest(fixedFocus, "Memory"),
      JSON.stringify({ status: fixed.status, fixedSeen, fixedFocus }),
    );

    // --- SQLite refuses new memories: a remember fails, Failing everywhere, and Test keeps it until saving works --
    refuseMemories();
    // The mock answers Saved. after any remember result, so the remember line is what shows the failure.
    const refusedSave = await send(page, `[qa:remember] ${REFUSED}`, "Saved.");
    const refusedLine = page.locator('[data-message-role="assistant"]').last().locator('[data-tool-name="remember"]');
    const refusedCall = { failed: await refusedLine.locator('[data-tool-status="failed"]').count(), text: (await refusedLine.innerText().catch(() => "")).replace(/\s+/g, " ").trim() };
    const broken = {};
    broken.memory = await memoryPage(page);
    broken.tools = await toolsPage(page);
    await openChat(page, chatId);
    broken.sheet = await observe(itemIn(await openSheet(page, false), "Memory"));
    await closeSheet(page, false);
    step(
      "after a remember fails on storage, the chat shows that call failed, and /memory, /tools, and the sheet show Memory as Failing with that reason and Test, and the sheet keeps its switch",
      refusedCall.failed === 1 && refusedCall.text.includes("Could not save memory") && (await memoriesNamed(REFUSED)).length === 0 &&
        failing(broken.memory, "page") && failing(broken.tools, "page") && failing(broken.sheet, "sheet"),
      JSON.stringify({ reply: refusedSave.text, refusedCall, broken }),
    );
    const brokenOffset = logSize();
    const brokenReply = await send(page, QUESTION, "tools:");
    const brokenSent = providerRequest(QUESTION, brokenOffset);
    step(
      "a chat sent while Memory is Failing still gets remember, forget, the memory instruction, and the saved note, as for any tool that failed",
      brokenReply.ok && brokenSent !== null && brokenSent.tools.includes("remember") && brokenSent.tools.includes("forget") && brokenSent.rememberInstructions && brokenSent.recalled,
      JSON.stringify({ reply: brokenReply.text, sent: brokenSent }),
    );
    const stillRefused = await testByApi().catch((error) => ({ status: error.message, body: null }));
    acceptMemories();
    const accepted = await testByApi().catch((error) => ({ status: error.message, body: null }));
    step(
      "Test keeps Failing while SQLite refuses new memories, and reads Text search only once it saves them again",
      stillRefused.body?.ok === false && stillRefused.body.tool?.status?.state === "failing" && stillRefused.body.error === STORAGE_FAILED &&
        accepted.body?.ok === true && accepted.body.tool?.status?.state === "limited",
      JSON.stringify({ stillRefused: stillRefused.body ?? stillRefused.status, accepted: accepted.body ?? accepted.status }),
    );

    // --- Without the vector table, Test records Failing, and /memory still renders that status -------------------
    const vectorsBefore = vectorRows();
    dropVectors();
    const vectorTest = await testByApi().catch((error) => ({ status: error.message, body: null }));
    await page.goto(`${origin}/memory`);
    const rendered = await page.locator("main").getByRole("heading", { name: "Memory", level: 1 }).last().waitFor({ timeout: 10_000 }).then(() => true, () => false);
    const noVectors = rendered ? await observe(page.locator("main")) : null;
    const unreadable = rendered ? await page.locator("main").getByText("Could not read memories.", { exact: true }).count() : 0;
    await shot("memory-no-vectors");
    restoreVectors();
    const vectorsAfter = vectorRows();
    const vectorsBack = await testByApi().catch((error) => ({ status: error.message, body: null }));
    step(
      "without the vector table, Test records Failing, /memory still renders Failing with its reason and says it could not read memories, and the table comes back with the rows it had",
      vectorTest.body?.ok === false && rendered && noVectors !== null && failing(noVectors, "page") && unreadable === 1 && vectorsBack.body?.ok === true &&
        vectorsBefore.length > 0 && JSON.stringify(vectorsAfter) === JSON.stringify(vectorsBefore),
      JSON.stringify({ vectorTest: vectorTest.body?.error ?? vectorTest.status, rendered, noVectors, unreadable, vectorsBack: vectorsBack.body?.tool?.status?.state ?? vectorsBack.status, vectorRowsBefore: vectorsBefore.length, vectorRowsAfter: vectorsAfter.length }),
    );

    // --- Another tool with the same rule: a Web search whose test failed keeps its switch and its place in the chat --
    const closed = await request.put(adminSettings, { data: { searxngUrl: CLOSED_URL } });
    assert.equal(closed.status(), 200, "save a closed SearXNG URL");
    changed.search = true;
    const searched = await testByApi("web_search");
    await openChat(page, chatId);
    const searchSheet = await openSheet(page, false);
    const search = itemIn(searchSheet, "Web search");
    const searchSeen = await observe(search);
    const configure = search.getByRole("link", { name: "Configure", exact: true });
    const configureHref = (await configure.count()) ? await configure.getAttribute("href") : null;
    await shot("sheet-web-search-failing");
    await closeSheet(page, false);
    const searchOffset = logSize();
    const searchReply = await send(page, QUESTION, "tools:");
    const offered = providerRequest(QUESTION, searchOffset);
    const searchToggles = await toggleTool(page, chatId, "Web search", "web_search");
    step(
      "after a failed Web search Test the sheet keeps its switch on with Failing, its reason, Test, and Configure, a chat still offers web_search, and the switch turns it off and on",
      searched.body?.ok === false && searchSeen.word === "Failing" && searchSeen.reason === SEARCH_FAILED && searchSeen.test === 1 && searchSeen.switched === "true" &&
        configureHref === "/admin#search" && searchReply.ok && offered?.tools.includes("web_search") === true && toggledBoth(searchToggles),
      JSON.stringify({ test: searched.body?.error ?? searched.status, searchSeen, configureHref, offered: offered?.tools ?? null, searchToggles }),
    );
    const restored = await request.put(adminSettings, { data: { searxngUrl: original.instance.searxngUrl } });
    assert.equal(restored.status(), 200, "restore the SearXNG URL");
    changed.search = false;

    // --- A slow Ollama: Test and the pages after it agree, because every question to Ollama waits the same time --
    await ollama("slow");
    await memoryPage(page);
    const slowTest = await pressTest(page.locator("main"), page);
    await page.locator("main").getByRole("button", { name: "Test", exact: true }).waitFor({ timeout: 15_000 }).catch(() => {});
    const slowAfterTest = await observe(page.locator("main"));
    const slowReloaded = await memoryPage(page);
    await ollama("ok");
    const slowWord = WORD_OF[slowTest.body?.tool?.status?.state] ?? null;
    // Orbit waits 1 second for a question's vector, so an Ollama that answers in 1.5 seconds cannot embed one.
    step(
      "with Ollama answering in 1.5 seconds, Test on /memory, the page after that Test, and the page after a reload all show Text search only",
      slowTest.status === 200 && slowWord === LIMITED && slowAfterTest.word === LIMITED && slowReloaded.word === LIMITED,
      JSON.stringify({ test: slowTest.body?.summary ?? slowTest.status, slowWord, slowAfterTest: slowAfterTest.word, slowReloaded: slowReloaded.word }),
    );

    // --- Two tabs: Test on /memory reaches /tools in another tab when that tab is shown again -------------------
    await ollama("refuse");
    await testByApi();
    const other = await page.context().newPage();
    await other.setViewportSize(DESKTOP);
    const tabsBefore = { tools: await toolsPage(page), memory: await memoryPage(other) };
    await mark(page);
    await ollama("ok");
    const tabTest = await pressTest(other.locator("main"), other);
    const memoryTab = await eventually(() => observe(other.locator("main")), (seen) => ready(seen, "page"), { timeoutMs: 15_000, what: "/memory to show Working after Test" })
      .catch(() => observe(other.locator("main")));
    await page.bringToFront();
    await showAgain(page);
    const toolsTab = await eventually(() => observe(memoryRow(page)), (seen) => ready(seen, "page"), { timeoutMs: 15_000, what: "the /tools tab to show Working once shown" })
      .catch(() => observe(memoryRow(page)));
    const toolsTabStayed = await marked(page);
    await other.close();
    step(
      "with /tools and /memory open in two tabs, Test on /memory shows in the /tools tab once that tab is shown again, with no reload",
      limited(tabsBefore.tools, "page") && limited(tabsBefore.memory, "page") && tabTest.status === 200 && ready(memoryTab, "page") && ready(toolsTab, "page") && toolsTabStayed,
      JSON.stringify({ tabsBefore, tabTest: tabTest.status, memoryTab, toolsTab, toolsTabStayed }),
    );

    // --- Ollama answers again: Test in the sheet, then every place without a reload ---------------
    await ollama("refuse");
    await testByApi();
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
      tested.status === 200 && ready(turnedOn, "sheet") && switchFocus.role === "switch" && switchFocus.inSheet && switchFocus.tool === "Memory",
      JSON.stringify({ tested: tested.status, turnedOn, switchFocus }),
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
    await testByApi();
    const phoneAgain = await memoryPage(phone);
    await mark(phone);
    await ollama("ok");
    const phoneTested = await pressTest(phone.locator("main"), phone);
    const phoneUp = await eventually(() => observe(phone.locator("main")), (seen) => ready(seen, "page"), { timeoutMs: 15_000, what: "/memory to show Working after Test" }).catch(() => observe(phone.locator("main")));
    const phoneStayed = await marked(phone);
    const testFocus = await phone.evaluate(() => ({ role: document.activeElement?.tagName.toLowerCase(), text: document.activeElement?.textContent?.trim() }));
    await shot("memory-ready-375", phone);
    step(
      "at 375px Test on /memory turns Text search only into Working with no reload, and focus stays on Test",
      limited(phoneAgain, "page") && phoneTested.status === 200 && ready(phoneUp, "page") && phoneStayed && testFocus.role === "button" && testFocus.text === "Test",
      JSON.stringify({ phoneAgain, phoneTested: phoneTested.status, phoneUp, phoneStayed, testFocus }),
    );
    const phoneTools = await toolsPage(phone);
    await shot("tools-ready-375", phone);
    await openChat(phone, chatId);
    const phoneSheetUp = await observe(itemIn(await openSheet(phone, true), "Memory"));
    await shot("sheet-ready-375", phone);
    await closeSheet(phone, true);
    step("at 375px /tools and the tools sheet show Memory as ready", ready(phoneTools, "page") && ready(phoneSheetUp, "sheet"), JSON.stringify({ phoneTools, phoneSheetUp }));

    // --- The sheet reads current status when it opens, also in a chat that Back restores from the router's cache --
    const listed = () => page.waitForResponse((response) => pathOf(response) === "/api/tools" && response.request().method() === "GET", { timeout: 15_000 }).then((response) => response.status(), () => null);
    await ollama("refuse");
    await testByApi();
    await openChat(page, chatId);
    const cachedBefore = await observe(itemIn(await openSheet(page, false), "Memory"));
    await closeSheet(page, false);
    const chatFetches = [];
    page.on("request", (sent) => {
      if (new URL(sent.url()).pathname === `/c/${chatId}` && sent.headers().rsc === "1") chatFetches.push(sent.url());
    });
    await page.getByRole("link", { name: "Tools", exact: true }).click();
    await page.waitForURL(`${origin}/tools`);
    await memoryRow(page).waitFor();
    await ollama("ok");
    await testByApi();
    const fetchesBeforeBack = chatFetches.length;
    await page.goBack();
    await page.waitForURL(`${origin}/c/${chatId}`);
    await composerReady(page);
    const fetchedOnBack = chatFetches.length - fetchesBeforeBack;
    const listedOnOpen = listed();
    const reopened = await openSheet(page, false);
    const listStatus = await listedOnOpen;
    const cachedAfter = await eventually(() => observe(itemIn(reopened, "Memory")), (seen) => ready(seen, "sheet"), { timeoutMs: 10_000, what: "the sheet to show current status" })
      .catch(() => observe(itemIn(reopened, "Memory")));
    step(
      "after a Test elsewhere, a chat that Back restores from the router's cache shows Memory's current status when its sheet opens",
      limited(cachedBefore, "sheet") && fetchedOnBack === 0 && listStatus === 200 && ready(cachedAfter, "sheet"),
      JSON.stringify({ cachedBefore, fetchedOnBack, listStatus, cachedAfter }),
    );
    // With the sheet open, a Test in another tab shows once this tab is shown again.
    await ollama("refuse");
    await testByApi();
    const listedOnShow = listed();
    await showAgain(page);
    const showStatus = await listedOnShow;
    const shownAgain = await eventually(() => observe(itemIn(reopened, "Memory")), (seen) => limited(seen, "sheet"), { timeoutMs: 10_000, what: "the open sheet to show Text search only" })
      .catch(() => observe(itemIn(reopened, "Memory")));
    step(
      "with the sheet open, a Test in another tab shows in the sheet once the chat's tab is shown again",
      showStatus === 200 && limited(shownAgain, "sheet"),
      JSON.stringify({ showStatus, shownAgain }),
    );

    // --- Focus stays where the person moved it while Test ran ----------------------------------------------
    await ollama("ok");
    await restAfterTest();
    let release = () => {};
    const held = new Promise((resolve) => {
      release = resolve;
    });
    await page.route("**/api/tools/memory/test", async (route) => {
      await held;
      await route.continue();
    });
    const heldAnswer = page.waitForResponse((response) => pathOf(response) === "/api/tools/memory/test" && response.request().method() === "POST", { timeout: 30_000 });
    await itemIn(reopened, "Memory").getByRole("button", { name: "Test", exact: true }).click();
    const elsewhere = reopened.getByRole("link", { name: "Tools", exact: true });
    await elsewhere.focus();
    release();
    const heldStatus = (await heldAnswer).status();
    const afterHeld = await eventually(() => observe(itemIn(reopened, "Memory")), (seen) => ready(seen, "sheet"), { timeoutMs: 15_000, what: "Memory to show a bare switch" })
      .catch(() => observe(itemIn(reopened, "Memory")));
    const keptFocus = await page.evaluate(() => ({ tag: document.activeElement?.tagName.toLowerCase() ?? null, text: document.activeElement?.textContent?.trim() ?? "" }));
    await page.unroute("**/api/tools/memory/test");
    await closeSheet(page, false);
    step(
      "a person who moves focus while Test runs keeps it there when Test takes its button away",
      heldStatus === 200 && ready(afterHeld, "sheet") && keptFocus.tag === "a" && keptFocus.text === "Tools",
      JSON.stringify({ heldStatus, afterHeld, keptFocus }),
    );

    // --- With Memory ready, the switch works as before -------------------------------------------
    await openChat(page, chatId);
    const readyToggles = await toggleTool(page, chatId);
    const nextOffset = logSize();
    const nextReply = await send(page, QUESTION, "tools:");
    const next = providerRequest(QUESTION, nextOffset);
    step(
      "with Memory ready, turning it off and on in the sheet saves each switch, and the next reply gets the memory tools, instruction, and saved notes",
      toggledBoth(readyToggles) && nextReply.ok && next !== null && next.tools.includes("remember") && next.tools.includes("forget") && next.rememberInstructions && next.recalled,
      JSON.stringify({ readyToggles, nextReply: nextReply.text, next }),
    );
  } finally {
    acceptMemories();
    restoreIndex();
    restoreVectors();
    await request.post(`${ollamaUrl}/qa/ok`).catch(() => {});
    if (changed.search) await request.put(adminSettings, { data: { searxngUrl: original.instance.searxngUrl } }).catch(() => {});
    if (changed.memory) await request.patch(preferences, { data: { memory: original.memory } }).catch(() => {});
    for (const id of chats) await request.delete(`${origin}/api/chats/${id}`).catch(() => {});
    for (const id of created) await request.delete(`${origin}/api/memories/${id}`).catch(() => {});
    for (const context of contexts) await context.close().catch(() => {});
    // A Test with Ollama answering leaves the server's record of Ollama answering for later scenarios.
    await testByApi().catch(() => {});
    restoreSavedRow();
    const after = { instance: await readJson(adminSettings), memory: (await readJson(preferences)).memory, row: readSavedRow() };
    step(
      "the scenario leaves the search URL, the Memory switch, Memory's stored status row, the index, and the triggers as it found them",
      after.instance.searxngUrl === original.instance.searxngUrl && after.memory === original.memory && JSON.stringify(after.row) === JSON.stringify(savedRow) &&
        withDb((db) => tableExists(db, FTS) && !db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(REFUSE_TRIGGER)),
      JSON.stringify({ searxngUrl: after.instance.searxngUrl, memory: after.memory, row: after.row, before: savedRow }),
    );
  }
}
