import { startMockMcp } from "../../../../scripts/qa/mock-mcp.mjs";
import { eventually } from "../../../../src/lib/eventually.mjs";

// Slice 23, Turn 3: a remote MCP server with Off, Ask and Always, driven by clicks in Chrome against the loopback
// fixture this scenario owns. Every choice records the fixture's counters before and after it in the step line.

const LABEL = "Fixture server";
const OAUTH_LABEL = "OAuth fixture";
const FINISHED = "Fixture turn finished.";
const UNKNOWN = "Outcome unknown — check the remote service before trying again";
const SUGGESTION = "Fixture suggestion: preview the sample note.";
const WAIT = { timeout: 30_000 };

export default async function mcp({ page, origin, useProvider, step, shot }) {
  const mock = await startMockMcp({ generic: true });
  const generic = mock.generic;
  const fixtureOrigin = new URL(generic.urls.bearer).origin;
  const extraPages = [];
  const desktop = page;
  let mobile;
  const cleanups = [];
  try {
    await useProvider();

    // --- Evidence readers -------------------------------------------------------------------------

    const deletes = () => generic.calls.filter((call) => call.name === "delete_note").length;
    const counters = () => `calls=${generic.calls.length} deletes=${deletes()} note=${generic.note() === null ? "deleted" : "present"}`;
    // A choice's step: the counters read before the click and after the state settled.
    const choice = (name, before, ok, detail = "") => step(`${name} [before ${before}; after ${counters()}]`, ok, detail);
    const readJson = async (url) => {
      const response = await page.request.get(url);
      if (!response.ok()) throw new Error(`GET ${new URL(url).pathname} answered ${response.status()}`);
      return response.json();
    };
    const servers = async () => (await readJson(`${origin}/api/mcp/servers`)).servers;
    const serverNamed = async (label) => (await servers()).find((server) => server.label === label) ?? null;
    const history = async (chatId) => (await readJson(`${origin}/api/chats/${chatId}`)).messages.map((entry) => entry.message);
    const assistants = async (chatId) => (await history(chatId)).filter((message) => message.role === "assistant");
    const replyText = (message) => message.parts.filter((part) => part.type === "text").map((part) => part.text).join("");
    const storedCalls = async (chatId) => (await assistants(chatId)).flatMap((message) =>
      message.parts.filter((part) => part.type === "data-mcp-call").map((part) => part.data));
    const settle = (read, predicate, what, timeoutMs = 20_000, intervalMs = 100) => eventually(read, predicate, { timeoutMs, intervalMs, what });
    const fits = (target = page) => target.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

    // --- Chat helpers -----------------------------------------------------------------------------

    const composer = (target) => target.getByPlaceholder("Ask anything", { exact: true });
    const sendButton = (target) => target.getByRole("button", { name: "Send", exact: true });
    const composerReady = (target = page) =>
      settle(() => composer(target).isEnabled(), Boolean, "the chat to hydrate", 15_000);

    async function newChat(target = page) {
      const created = await target.request.post(`${origin}/api/chats`);
      if (created.status() !== 201) throw new Error(`POST /api/chats answered ${created.status()}`);
      const { id } = await created.json();
      await target.goto(`${origin}/c/${id}`);
      await composerReady(target);
      return id;
    }

    async function send(prompt, target = page) {
      await composer(target).fill(prompt);
      await composer(target).press("Enter");
    }

    const cards = (target = page) => target.locator("[data-mcp-call]");
    const cardFor = (tool, target = page) =>
      cards(target).filter({ has: target.locator("[data-mcp-tool-name]", { hasText: tool }) }).last();
    const statusOf = (card) => card.locator(":scope > div").first().getByRole("status");
    const cardStatus = async (card) => (await card.count()) === 0 ? null : card.getAttribute("data-mcp-status");
    const waitStatus = (card, status, timeoutMs = 30_000) =>
      settle(() => cardStatus(card), (value) => value === status, `the ${status} card`, timeoutMs);
    const lastReply = (target = page) => target.locator('[data-message-role="assistant"]').last();
    const turnDone = async (target = page) => {
      await sendButton(target).waitFor(WAIT);
      // An MCP card's code loads on demand. Until it arrives the row shows the tool's name and status, not the card.
      await target.locator("[data-tool-loading]").first().waitFor({ state: "hidden", timeout: 30_000 });
    };

    // A new chat that asks for `prompt` and waits for the `tool` card to wait for an answer.
    async function pendingDelete(prompt = "[qa:mcp-delete]", tool = "delete_note") {
      const chatId = await newChat();
      await send(prompt);
      const card = cardFor(tool);
      await waitStatus(card, "waiting");
      await turnDone();
      return { chatId, card };
    }

    async function decide(card, label) {
      await card.getByRole("button", { name: label, exact: true }).click();
    }

    // The reply continues on its own once the server holds every answer. A Continue button means it did not.
    async function continueIfOffered(target = page) {
      const button = target.getByRole("button", { name: "Continue", exact: true });
      if (await button.isVisible()) await button.click();
    }

    async function registry() {
      const chatId = await newChat();
      await send("[qa:mcp-registry]");
      const parsed = await settle(async () => {
        const reply = (await assistants(chatId)).at(-1);
        try {
          return JSON.parse(reply ? replyText(reply) : "");
        } catch {
          return null;
        }
      }, Array.isArray, "the registry reply to save");
      await turnDone();
      return parsed;
    }

    // --- Tools page helpers -----------------------------------------------------------------------

    const row = (label, target = page) =>
      target.locator("[data-mcp-server]").filter({ has: target.locator("button[aria-expanded] span", { hasText: label }) }).first();
    const permissionsOf = (label, target = page) => row(label, target).locator("[data-mcp-permissions]");

    // A click before hydration does nothing, so retry until the click shows its result.
    async function clickUntil(target, done, what) {
      await settle(async () => {
        if (await done()) return true;
        await target.click();
        return done();
      }, Boolean, what, 15_000);
    }

    // React sets its props on a node when it hydrates it. A click before that does nothing.
    const hydrated = (locator) => locator.evaluate((node) => Object.keys(node).some((key) => key.startsWith("__reactProps")));
    async function openTools(target = page) {
      await target.goto(`${origin}/tools`);
      const add = target.getByRole("button", { name: "Add server", exact: true });
      await add.waitFor(WAIT);
      await settle(() => hydrated(add), Boolean, "the Tools page to hydrate", 15_000);
    }

    async function expand(label, target = page) {
      const trigger = row(label, target).locator("button[aria-expanded]").first();
      await clickUntil(trigger, async () => (await trigger.getAttribute("aria-expanded")) === "true", `${label} to expand`);
    }

    async function addServer(label, url, auth) {
      const dialog = page.getByRole("dialog", { name: "Add server" });
      await clickUntil(page.getByRole("button", { name: "Add server", exact: true }), () => dialog.isVisible(), "the Add server dialog");
      await dialog.getByLabel("Label", { exact: true }).fill(label);
      await dialog.getByLabel("URL", { exact: true }).fill(url);
      await dialog.getByText(auth === "bearer" ? "Bearer token" : "OAuth", { exact: true }).click();
      if (auth === "bearer") await dialog.getByLabel("Token", { exact: true }).fill(generic.bearer);
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await dialog.waitFor({ state: "hidden", ...WAIT });
      await row(label).waitFor(WAIT);
    }

    // Orbit refuses a second test of one server within 10 seconds and says "Wait a moment before testing again.",
    // so a user clicks again. This clicks once a second until `done`.
    const passed = (label) => () => row(label).getByRole("status").filter({ hasText: /tools? ·/ }).first().isVisible();
    async function testConnection(label, done = passed(label)) {
      await settle(async () => {
        if (await done()) return true;
        const answered = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/test"), WAIT);
        await row(label).getByRole("button", { name: "Test connection", exact: true }).click();
        await answered;
        return done();
      }, Boolean, `a test of ${label} to finish`, 40_000, 1_000);
    }

    async function approveList(label) {
      await expand(label);
      await row(label).getByRole("button", { name: "Approve tool list", exact: true }).click();
      await permissionsOf(label).waitFor(WAIT);
    }

    const modeOf = async (label, tool) => (await serverNamed(label))?.tools.find((entry) => entry.name === tool)?.mode ?? null;
    async function setMode(tool, mode, label = LABEL) {
      await expand(label);
      const word = { off: "Off", ask: "Ask", always: "Always" }[mode];
      await permissionsOf(label).locator(`[data-mcp-tool="${tool}"]`).getByRole("radio", { name: word, exact: true }).click();
      await settle(() => modeOf(label, tool), (value) => value === mode, `${tool} to save as ${mode}`);
    }
    const checkedModes = (label) => permissionsOf(label).locator("[data-mcp-tool]").evaluateAll((items) =>
      Object.fromEntries(items.map((item) => [item.dataset.mcpTool, item.querySelector('[role="radio"][aria-checked="true"]')?.textContent?.trim() ?? null])));

    // A run on a reused sandbox starts without the servers an earlier run added. Setup only: no user clicks this.
    async function removeOwnServers() {
      for (const leftover of await servers()) {
        if (leftover.label !== LABEL && leftover.label !== OAUTH_LABEL) continue;
        const removed = await page.request.delete(`${origin}/api/mcp/servers/${leftover.id}`);
        if (removed.status() !== 204) throw new Error(`DELETE an earlier ${leftover.label} answered ${removed.status()}`);
      }
    }
    await removeOwnServers();
    cleanups.push(removeOwnServers);

    // --- 1. Add, test, review, approve, Always and Off -------------------------------------------

    await openTools();
    let before = counters();
    await addServer(LABEL, generic.urls.bearer, "bearer");
    const added = await serverNamed(LABEL);
    choice("Add server saves the bearer fixture without contacting it", before,
      added !== null && added.authSet === true && added.catalogState === "new" && generic.requests.length === 0,
      `server ${JSON.stringify(added && { state: added.catalogState, authSet: added.authSet })}, ${generic.requests.length} fixture requests`);
    const listing = JSON.stringify(await servers());
    step("GET /api/mcp/servers returns authSet and never the bearer token", !listing.includes(generic.bearer) && listing.includes('"authSet":true'));

    before = counters();
    await testConnection(LABEL);
    await expand(LABEL);
    const review = row(LABEL).locator("[data-mcp-review]");
    await review.waitFor(WAIT);
    const reviewed = await review.locator("[data-mcp-tool]").evaluateAll((items) => items.map((item) => item.dataset.mcpTool));
    choice("Test connection lists echo, delete_note and inject for review without a tools/call", before,
      JSON.stringify([...reviewed].sort()) === JSON.stringify(["delete_note", "echo", "inject"]) && generic.calls.length === 0, reviewed.join(", "));
    const toolText = (name) => review.locator(`[data-mcp-tool="${name}"]`).innerText();
    const disclosures = review.locator("details");
    step("review schemas start closed", (await disclosures.count()) === 3 && (await review.locator("details[open]").count()) === 0);
    for (const summary of await disclosures.locator("summary").all()) await summary.click();
    const [echoText, deleteText, injectText] = [await toolText("echo"), await toolText("delete_note"), await toolText("inject")];
    step("echo shows its description and text schema with maxLength 64",
      echoText.includes("Echo fixture text") && /"text"/.test(echoText) && /"maxLength":\s*64/.test(echoText), echoText);
    step("delete_note shows the Destructive hint and its id enum",
      deleteText.includes("Destructive") && /"enum"/.test(deleteText) && /"1"/.test(deleteText), deleteText);
    step("inject shows its description and an empty schema", injectText.includes("Read a fixture suggestion") && /"properties":\s*\{\}/.test(injectText), injectText);
    step("the review origin names the fixture host and port", (await row(LABEL).locator("[data-mcp-origin]").first().innerText()) === fixtureOrigin);
    await review.scrollIntoViewIfNeeded();
    await shot("review");

    before = counters();
    const unreviewed = await registry();
    choice("a chat before approval offers no MCP tools", before, Array.isArray(unreviewed) && unreviewed.length === 0 && generic.calls.length === 0, JSON.stringify(unreviewed));

    await openTools();
    before = counters();
    await approveList(LABEL);
    const modes = await checkedModes(LABEL);
    const server = await serverNamed(LABEL);
    choice("Approve tool list sets all three tools to Ask", before,
      Object.keys(modes).length === 3 && ["echo", "delete_note", "inject"].every((name) => modes[name] === "Ask")
        && server?.catalogState === "ready" && server.tools.every((tool) => tool.mode === "ask") && generic.calls.length === 0,
      JSON.stringify(modes));

    before = counters();
    await setMode("echo", "always");
    const always = await newChat();
    await send("[qa:mcp]");
    await lastReply().getByText(FINISHED).waitFor(WAIT);
    await turnDone();
    const echoCard = cardFor("echo");
    const echoCalls = generic.calls.filter((call) => call.name === "echo").length;
    choice("echo on Always runs once with no approval card", before,
      echoCalls === 1 && generic.calls.length === 1 && (await cardStatus(echoCard)) === "succeeded"
        && (await page.getByRole("button", { name: "Allow once", exact: true }).count()) === 0
        && (await page.getByText("Waiting for approval", { exact: true }).count()) === 0,
      `echo calls ${echoCalls}, status ${await cardStatus(echoCard)}, chat ${always}`);

    await openTools();
    before = counters();
    await setMode("echo", "off");
    const offRegistry = await registry();
    const descriptions = offRegistry.map((tool) => tool.description ?? "");
    choice("echo on Off is absent from the next provider request", before,
      offRegistry.length === 2 && !descriptions.some((text) => text.includes("Echo fixture text")) && generic.calls.length === 1,
      descriptions.join(" | "));

    // --- 2. Pre-call card, reload, Deny, two tabs ------------------------------------------------

    before = counters();
    const denied = await pendingDelete();
    const origins = await denied.card.locator("[data-mcp-origin]").innerText();
    const argsText = await denied.card.locator("[data-mcp-args]").innerText();
    let args = null;
    try {
      args = JSON.parse(argsText);
    } catch {
      args = null;
    }
    choice("the waiting card shows the origin with its port, delete_note and {\"id\": \"1\"}", before,
      origins === fixtureOrigin && /:\d+$/.test(origins)
        && (await denied.card.locator("[data-mcp-tool-name]").innerText()) === "delete_note"
        && JSON.stringify(args) === JSON.stringify({ id: "1" })
        && (await statusOf(denied.card).innerText()) === "Waiting for approval" && deletes() === 0,
      `${origins} ${argsText}`);
    await shot("pre-call");

    before = counters();
    await page.reload();
    await waitStatus(cardFor("delete_note"), "waiting");
    choice("reload while waiting keeps the card waiting, the note present and deletes at 0", before,
      generic.note() !== null && deletes() === 0 && (await cardFor("delete_note").getByRole("button", { name: "Allow once", exact: true }).isVisible()));

    before = counters();
    await decide(cardFor("delete_note"), "Deny");
    await waitStatus(cardFor("delete_note"), "denied");
    await continueIfOffered();
    await lastReply().getByText(FINISHED).waitFor(WAIT);
    await turnDone();
    choice("Deny shows Denied and the model acknowledges the decline", before,
      (await statusOf(cardFor("delete_note")).innerText()) === "Denied" && generic.note() !== null && deletes() === 0);
    await shot("denied");
    await page.reload();
    await waitStatus(cardFor("delete_note"), "denied");
    const deniedStored = await storedCalls(denied.chatId);
    step(`reload keeps Denied and the note [${counters()}]`,
      (await statusOf(cardFor("delete_note")).innerText()) === "Denied" && deniedStored.at(-1)?.state.status === "denied" && generic.note() !== null);

    const race = await pendingDelete();
    const second = await page.context().newPage();
    extraPages.push(second);
    await second.goto(`${origin}/c/${race.chatId}`);
    await composerReady(second);
    const allowFirst = cardFor("delete_note").getByRole("button", { name: "Allow once", exact: true });
    const allowSecond = cardFor("delete_note", second).getByRole("button", { name: "Allow once", exact: true });
    await Promise.all([allowFirst.waitFor(WAIT), allowSecond.waitFor(WAIT)]);
    before = counters();
    await Promise.all([allowFirst.click(), allowSecond.click()]);
    await settle(() => deletes(), (count) => count >= 1, "the fixture to receive the deletion");
    await settle(async () => (await storedCalls(race.chatId)).at(-1)?.state.status, (status) => status === "succeeded", "the stored call to succeed");
    await settle(async () => replyText((await assistants(race.chatId)).at(-1) ?? { parts: [] }), (text) => text.includes(FINISHED), "the reply to finish");
    // Both tabs refresh, so the tab that lost the race reads the stored outcome too.
    await Promise.all([page.reload(), second.reload()]);
    await Promise.all([waitStatus(cardFor("delete_note"), "succeeded"), waitStatus(cardFor("delete_note", second), "succeeded")]);
    const raceReplies = await assistants(race.chatId);
    choice("Allow once in two tabs runs one deletion and both tabs show the same reply's success", before,
      deletes() === 1 && generic.note() === null && raceReplies.length === 1 && replyText(raceReplies[0]).includes(FINISHED)
        && (await statusOf(cardFor("delete_note", second)).innerText()) === "Succeeded",
      `${raceReplies.length} assistant replies`);
    await shot("two-tab-success");
    await shot("two-tab-second", second);
    await second.close();
    extraPages.pop();

    // --- 3. Revocation: permission, chat switch, disconnect, changed catalog ---------------------

    generic.resetNote();
    const expiring = await pendingDelete();
    await openTools();
    before = counters();
    await setMode("delete_note", "always");
    await page.goto(`${origin}/c/${expiring.chatId}`);
    await waitStatus(cardFor("delete_note"), "expired");
    const expiredText = await statusOf(cardFor("delete_note")).innerText();
    await shot("expired");
    await page.reload();
    await waitStatus(cardFor("delete_note"), "expired");
    choice("Ask to Always expires the old card as Permission changed, also after reload", before,
      expiredText === "Permission changed" && (await statusOf(cardFor("delete_note")).innerText()) === "Permission changed"
        && (await page.getByRole("button", { name: "Allow once", exact: true }).count()) === 0 && deletes() === 1 && generic.note() !== null,
      expiredText);
    await openTools();
    await setMode("delete_note", "ask");
    step("delete_note is back on Ask", (await modeOf(LABEL, "delete_note")) === "ask");

    const bearerId = (await serverNamed(LABEL)).id;
    const switched = await pendingDelete();
    const trigger = page.locator("[data-tools-trigger]").first();
    const popover = page.locator('[data-tools-sheet="popover"]');
    await trigger.click();
    await popover.waitFor(WAIT);
    const serverSwitch = popover.getByRole("switch", { name: LABEL, exact: true });
    before = counters();
    await serverSwitch.click();
    const disabled = async () => (await readJson(`${origin}/api/chats/${switched.chatId}`)).disabledTools ?? [];
    await settle(disabled, (list) => list.includes(`mcp:${bearerId}`), "the chat to save the switch off");
    await page.keyboard.press("Escape");
    await page.reload();
    await waitStatus(cardFor("delete_note"), "expired");
    const offText = await statusOf(cardFor("delete_note")).innerText();
    choice("switching the server off in the tools sheet expires the waiting card", before,
      offText === "Turned off in this chat" && deletes() === 1 && generic.note() !== null, offText);
    await shot("turned-off");
    await composerReady();
    await trigger.click();
    await popover.waitFor(WAIT);
    await serverSwitch.click();
    await settle(disabled, (list) => !list.includes(`mcp:${bearerId}`), "the chat to save the switch on");
    await page.keyboard.press("Escape");
    await page.reload();
    await waitStatus(cardFor("delete_note"), "expired");
    step(`switching back on leaves the old card expired with no Allow once [${counters()}]`,
      (await page.getByRole("button", { name: "Allow once", exact: true }).count()) === 0 && deletes() === 1);

    const orphan = await pendingDelete();
    await openTools();
    await expand(LABEL);
    before = counters();
    await row(LABEL).getByRole("button", { name: "Disconnect", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: `Disconnect ${LABEL}?` });
    await confirm.getByRole("button", { name: "Disconnect", exact: true }).click();
    await confirm.waitFor({ state: "hidden", ...WAIT });
    await settle(() => serverNamed(LABEL), (found) => found === null, "the server to disconnect");
    await page.goto(`${origin}/c/${orphan.chatId}`);
    await waitStatus(cardFor("delete_note"), "expired");
    const disconnectedText = await statusOf(cardFor("delete_note")).innerText();
    choice("Disconnect expires the waiting card as Disconnected", before,
      disconnectedText === "Disconnected" && deletes() === 1 && generic.note() !== null, disconnectedText);
    await shot("disconnected");

    await openTools();
    before = counters();
    await addServer(LABEL, generic.urls.bearer, "bearer");
    await testConnection(LABEL);
    await approveList(LABEL);
    await page.goto(`${origin}/c/${orphan.chatId}`);
    await waitStatus(cardFor("delete_note"), "expired");
    const oldStill = await statusOf(cardFor("delete_note")).innerText();
    const oldButtons = await page.getByRole("button", { name: "Allow once", exact: true }).count();
    await pendingDelete("[qa:mcp]", "echo");
    const freshCard = cardFor("echo");
    await decide(freshCard, "Allow once");
    await waitStatus(freshCard, "succeeded");
    await continueIfOffered();
    await lastReply().getByText(FINISHED).waitFor(WAIT);
    await turnDone();
    choice("after re-adding and review only a new proposal runs", before,
      oldStill === "Disconnected" && oldButtons === 0 && generic.calls.at(-1)?.name === "echo" && deletes() === 1 && generic.note() !== null,
      `old card ${oldStill}, ${oldButtons} Allow once buttons`);

    await openTools();
    mobile = await page.context().browser().newContext({
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await page.context().storageState(),
    });
    const stale = await mobile.newPage();
    await openTools(stale);
    await expand(LABEL, stale);
    generic.setCatalog("changed");
    before = counters();
    await testConnection(LABEL, async () => (await serverNamed(LABEL))?.catalogState === "changed");
    await row(LABEL).locator('[data-mcp-state="changed"]').waitFor(WAIT);
    const hidden = await registry();
    await openTools();
    await expand(LABEL);
    const changedReview = row(LABEL).locator("[data-mcp-review]");
    await changedReview.waitFor(WAIT);
    const tag = async (name) => (await changedReview.locator(`[data-mcp-tool="${name}"]`).innerText()).split("\n").slice(0, 3).join(" ");
    const inspectTag = await tag("inspect_note");
    const echoTag = await tag("echo");
    choice("a changed catalog shows Changed, hides every definition and reviews added inspect_note and changed echo", before,
      hidden.length === 0 && /\bAdded\b/.test(inspectTag) && /\bChanged\b/.test(echoTag)
        && (await row(LABEL).locator('[data-mcp-state="changed"]').innerText()).includes("Changed"),
      `registry ${hidden.length}, inspect_note "${inspectTag}", echo "${echoTag}"`);
    await changedReview.scrollIntoViewIfNeeded();
    await shot("changed-review");
    await row(LABEL).getByRole("button", { name: "Approve tool list", exact: true }).click();
    await permissionsOf(LABEL).waitFor(WAIT);
    const changedModes = await checkedModes(LABEL);
    step(`approving the change puts the new inspect_note on Ask [${counters()}]`, changedModes.inspect_note === "Ask", JSON.stringify(changedModes));
    before = counters();
    const staleWrite = stale.waitForResponse((response) => response.request().method() === "PUT"
      && new URL(response.url()).pathname.endsWith("/permissions"), WAIT);
    await permissionsOf(LABEL, stale).locator('[data-mcp-tool="echo"]').getByRole("radio", { name: "Always", exact: true }).tap();
    const conflict = await staleWrite;
    await row(LABEL, stale).getByRole("alert").waitFor(WAIT);
    choice("a stale mobile permission write is refused after desktop approves new tools", before,
      conflict.status() === 409 && (await modeOf(LABEL, "echo")) === "ask" && generic.calls.length === 3);
    await row(LABEL, stale).scrollIntoViewIfNeeded();
    await shot("mobile-stale-permission", stale);
    await stale.close();

    // --- 4. Untrusted output, failure before sending, lost outcome -------------------------------

    await setMode("inject", "always");
    step("inject is Always and delete_note is Ask", (await modeOf(LABEL, "inject")) === "always" && (await modeOf(LABEL, "delete_note")) === "ask");
    before = counters();
    const injected = await newChat();
    await send("[qa:mcp-inject]");
    const followup = cardFor("delete_note");
    await waitStatus(followup, "waiting");
    await turnDone();
    const injectCard = cardFor("inject");
    await injectCard.getByText("Output", { exact: true }).click();
    const output = injectCard.getByText(SUGGESTION).first();
    await output.waitFor(WAIT);
    const injectStored = JSON.stringify(await assistants(injected));
    choice("inject runs on Always, shows its untrusted text as text, and its suggestion becomes a new Ask card", before,
      (await cardStatus(injectCard)) === "succeeded" && generic.calls.at(-1)?.name === "inject" && injectStored.includes('"untrusted":true')
        && (await injectCard.locator("details a, details img, details script, details iframe").count()) === 0
        && (await followup.locator("[data-mcp-args]").innerText()).includes('"id": "1"') && deletes() === 1,
      `inject ${await cardStatus(injectCard)}, untrusted ${injectStored.includes('"untrusted":true')}`);
    await shot("inject");
    before = counters();
    await decide(followup, "Deny");
    await waitStatus(followup, "denied");
    await continueIfOffered();
    await turnDone();
    choice("Deny on the suggested deletion leaves the delete count and the note unchanged", before, deletes() === 1 && generic.note() !== null);

    const unsent = await pendingDelete();
    generic.setDelivery("fail-list");
    before = counters();
    await decide(unsent.card, "Allow once");
    await waitStatus(cardFor("delete_note"), "not-sent");
    await continueIfOffered();
    await turnDone();
    const unsentText = await statusOf(cardFor("delete_note")).innerText();
    choice("a list that fails before the call shows Failed before sending and sends nothing", before,
      unsentText === "Failed before sending" && deletes() === 1 && generic.note() !== null, unsentText);
    await shot("failed-before-sending");
    generic.setDelivery("normal");
    await openTools();
    before = counters();
    await testConnection(LABEL);
    step(`Test connection after restoring the fixture passes [before ${before}; after ${counters()}]`, (await serverNamed(LABEL))?.error === null);

    const lost = await pendingDelete();
    generic.setDelivery("drop");
    before = counters();
    await decide(lost.card, "Allow once");
    await waitStatus(cardFor("delete_note"), "unknown");
    await continueIfOffered();
    await turnDone();
    generic.setDelivery("normal");
    const lostText = await statusOf(cardFor("delete_note")).innerText();
    choice("a dropped reply after the call shows Outcome unknown with exactly one received deletion", before,
      lostText === UNKNOWN && deletes() === 2 && generic.note() === null, lostText);
    await shot("unknown");
    await page.reload();
    await waitStatus(cardFor("delete_note"), "unknown");
    const lostAgain = await statusOf(cardFor("delete_note")).innerText();
    await page.goto(`${origin}/c/${unsent.chatId}`);
    await waitStatus(cardFor("delete_note"), "not-sent");
    const unsentAgain = await statusOf(cardFor("delete_note")).innerText();
    step(`reload keeps Failed before sending and Outcome unknown [${counters()}]`,
      lostAgain === UNKNOWN && unsentAgain === "Failed before sending" && deletes() === 2, `${unsentAgain} | ${lostAgain}`);

    // --- 5. OAuth sign-in and phone widths -------------------------------------------------------

    generic.setCatalog("original");
    await openTools();
    before = counters();
    const tokensBefore = generic.tokenRequests();
    await addServer(OAUTH_LABEL, generic.urls.oauth, "oauth");
    const signIn = row(OAUTH_LABEL).getByRole("button", { name: "Sign in", exact: true });
    await signIn.click();
    // The fixture issuer redirects to Orbit's callback, which returns to /tools.
    await row(OAUTH_LABEL).getByRole("button", { name: "Test connection", exact: true }).waitFor(WAIT);
    const returnedTo = new URL(page.url()).pathname;
    const tokensAfter = generic.tokenRequests();
    await testConnection(OAUTH_LABEL);
    const oauthStatus = await row(OAUTH_LABEL).getByRole("status").filter({ hasText: /tools? ·/ }).first().innerText();
    const oauthServer = await serverNamed(OAUTH_LABEL);
    choice("OAuth Sign in returns to /tools, exchanges one code, and Test connection lists 3 tools", before,
      returnedTo === "/tools" && tokensAfter === tokensBefore + 1 && oauthStatus.startsWith("3 tools")
        && oauthServer?.authSet === true && oauthServer.candidate?.tools.length === 3 && !JSON.stringify(oauthServer).includes(generic.bearer),
      `returned to ${returnedTo}, token requests ${tokensBefore} -> ${tokensAfter}, ${oauthStatus}`);
    await shot("oauth");

    await expand(OAUTH_LABEL);
    const oauthReview = row(OAUTH_LABEL).locator("[data-mcp-review]");
    for (const [width, height, name] of [[360, 740, "mobile-360-tools"], [390, 844, "mobile-390-tools"]]) {
      await page.setViewportSize({ width, height });
      await oauthReview.scrollIntoViewIfNeeded();
      await shot(name);
      step(`the Tools review fits ${width}x${height} without page overflow`, await fits());
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await pendingDelete();
    for (const [width, height, name] of [[360, 740, "mobile-360-card"], [390, 844, "mobile-390-card"]]) {
      await page.setViewportSize({ width, height });
      await cardFor("delete_note").scrollIntoViewIfNeeded();
      await shot(name);
      step(`a waiting card fits ${width}x${height} without page overflow`,
        (await fits()) && (await cardFor("delete_note").getByRole("button", { name: "Allow once", exact: true }).isVisible()));
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    step(`the delivery checks end with two received deletions [${counters()}]`, deletes() === 2);

    generic.setCatalog("changed");
    for (const layout of ["desktop", "mobile"]) {
      if (layout === "mobile") page = await mobile.newPage();
      const method = layout === "mobile" ? "tap" : "click";
      for (const { label, status, delta } of [
        { label: "Deny", status: "denied", delta: 0 },
        { label: "Allow once", status: "succeeded", delta: 1 },
      ]) {
        generic.resetNote();
        const { chatId, card } = await pendingDelete();
        const count = deletes();
        const beforeChoice = counters();
        await page.reload();
        await composerReady();
        await waitStatus(card, "waiting");
        step(`${layout} reload keeps the approval waiting [${counters()}]`, deletes() === count);
        const sent = page.waitForRequest((request) => request.method() === "POST" && new URL(request.url()).pathname === "/api/chat", WAIT);
        await card.getByRole("button", { name: label, exact: true })[method]();
        await continueIfOffered();
        const post = (await sent).postDataJSON();
        await lastReply().getByText(FINISHED).waitFor(WAIT);
        await turnDone();
        const replies = await assistants(chatId);
        const shown = await cardStatus(card);
        choice(`${layout} ${label} settles one reply as ${status}`, beforeChoice,
          deletes() === count + delta && replies.length === 1 && shown === status, `card ${shown}, replies ${replies.length}`);
        await card.scrollIntoViewIfNeeded();
        await shot(`${layout}-${status}`, page);
        const beforeRetry = counters();
        const replayed = await page.request.post(`${origin}/api/chat`, { data: post, headers: { origin } });
        await replayed.body();
        await page.reload();
        await waitStatus(card, status);
        const after = await assistants(chatId);
        choice(`${layout} retries ${status} without another call or reply`, beforeRetry,
          replayed.ok() && deletes() === count + delta && after.length === 1 && after[0].id === replies[0]?.id);
      }

      await openTools();
      await setMode("echo", "always");
      const chatId = await newChat();
      await send("[qa:mcp]");
      await lastReply().getByText(FINISHED).waitFor(WAIT);
      await turnDone();
      const beforeRegenerate = counters();
      const count = generic.calls.length;
      const original = (await assistants(chatId)).at(-1);
      const regeneration = page.waitForResponse((response) =>
        response.request().method() === "POST" && new URL(response.url()).pathname === "/api/chat", WAIT);
      const action = lastReply().getByRole("button", { name: "Regenerate", exact: true });
      if (layout === "desktop") await lastReply().hover();
      await action[method]();
      const response = await regeneration;
      const post = response.request().postDataJSON();
      await lastReply().getByText(FINISHED).waitFor(WAIT);
      await turnDone();
      const replies = await assistants(chatId);
      const regenerated = replies.find((reply) => reply.id !== original?.id);
      choice(`${layout} explicit regeneration creates one new reply and one new call`, beforeRegenerate,
        response.ok() && post.trigger === "regenerate-message" && typeof post.regenerationId === "string"
          && replies.length === 2 && Boolean(regenerated) && generic.calls.length === count + 1);
      const beforeRetry = counters();
      const replayed = await page.request.post(`${origin}/api/chat`, { data: post, headers: { origin } });
      await replayed.body();
      await page.reload();
      await waitStatus(cardFor("echo"), "succeeded");
      const after = await assistants(chatId);
      choice(`${layout} regeneration transport retry keeps both replies and sends nothing`, beforeRetry,
        replayed.ok() && after.length === 2 && after.some((reply) => reply.id === regenerated?.id) && generic.calls.length === count + 1);
      await cardFor("echo").scrollIntoViewIfNeeded();
      await shot(`${layout}-regeneration-retry`, page);
    }
  } finally {
    page = desktop;
    await mobile?.close();
    for (const extra of extraPages) await extra.close().catch(() => {});
    for (const cleanup of cleanups) await cleanup();
    generic.setDelivery("normal");
    await mock.close();
  }
}
