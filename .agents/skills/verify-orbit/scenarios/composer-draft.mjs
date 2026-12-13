import { connectProvider } from "../../../../scripts/qa/connect-provider.mjs";
import { eventually } from "../../../../src/lib/eventually.mjs";

// A draft is text typed into a chat's composer and not sent. A check that leaves the page right after typing does it
// while the browser's clock stands still, so the save after a pause in typing cannot run and only the save on leaving
// can keep the text. The clock is shared by every tab of the browser.

const isSend = (response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/chat";
const isSendRequest = (request) => request.method() === "POST" && new URL(request.url()).pathname === "/api/chat";
const composerOf = (page) => page.getByPlaceholder("Ask anything");
// The harness account, which auth-submit.mjs also signs in through the form.
const ADMIN = { email: "verify@orbit.local", password: "orbit-verify-pass" };
const describe = (text) => (text.length > 80 ? `${text.length} characters starting ${JSON.stringify(text.slice(0, 40))}` : JSON.stringify(text));

// What the composer holds once the page has hydrated and painted, so a draft put back on load has had its chance. A tab
// in the background may not paint, so the page comes to the front, and the wait for paint has a deadline.
async function settled(page) {
  await page.bringToFront();
  const composer = composerOf(page);
  await eventually(() => composer.isEnabled().catch(() => false), Boolean, { timeoutMs: 15_000, what: "the composer to take input" });
  await page.evaluate(() => {
    window.__draftPainted = false;
    requestAnimationFrame(() => requestAnimationFrame(() => { window.__draftPainted = true; }));
  });
  await eventually(() => page.evaluate(() => window.__draftPainted), Boolean, { timeoutMs: 5_000, what: "two painted frames" });
  return composer.inputValue();
}

async function holds(page, text) {
  await settled(page);
  const read = () => composerOf(page).inputValue().catch(() => "");
  const value = await eventually(read, (value) => value === text, { timeoutMs: 5_000, what: "the draft in the composer" }).catch(read);
  return { ok: value === text, detail: `composer holds ${describe(value)}, expected ${describe(text)}` };
}

// A send needs the text in the composer even where it was not kept, so later checks still run.
async function restoredOrTyped(page, text) {
  const kept = await holds(page, text);
  if (!kept.ok) await composerOf(page).fill(text);
  return kept;
}

async function isEmpty(page) {
  const value = await settled(page);
  return { ok: value === "", detail: `composer holds ${describe(value)}` };
}

// Runs `act` while the clock of every tab stands still, then lets it run again.
async function whileClockStands(page, act) {
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(now + 1_000);
  try {
    return await act();
  } finally {
    await page.clock.resume();
  }
}

async function leaveFor(page, origin, label, scope = page.locator("aside")) {
  await scope.getByRole("link", { name: label, exact: true }).click();
  await page.waitForURL(`${origin}/${label.toLowerCase()}`, { timeout: 15_000 });
  await eventually(() => composerOf(page).count(), (count) => count === 0, { timeoutMs: 10_000, what: `the chat to leave the page for ${label}` });
}

// Types `text` and leaves for `label` before a pause in typing could save it.
const typeAndLeave = (page, origin, text, label, scope) => whileClockStands(page, async () => {
  await composerOf(page).fill(text);
  await leaveFor(page, origin, label, scope);
});

async function openChat(page, origin, id, scope = page.locator("aside")) {
  await scope.locator(`a[href="/c/${id}"]`).first().click();
  await page.waitForURL(`${origin}/c/${id}`, { timeout: 15_000 });
}

async function newChat(page) {
  const before = page.url();
  await page.locator("aside").getByRole("button", { name: "New chat" }).click();
  await page.waitForURL((url) => url.href !== before && url.pathname.startsWith("/c/") && url.searchParams.has("new"), { timeout: 15_000 });
  return new URL(page.url()).pathname.split("/")[2];
}

// Waits for the mock's reply to `prompt`, the last turn on the page.
async function replyTo(page, prompt, earlier) {
  const replies = page.locator('[data-message-role="assistant"]');
  await eventually(() => replies.count(), (count) => count > earlier, { timeoutMs: 30_000, what: "a new reply" });
  await replies.last().getByText("pong").waitFor({ timeout: 30_000 });
  await page.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 30_000 });
  const turns = await page.locator("[data-turn-id]").allInnerTexts();
  return turns.at(-1)?.includes(prompt) ?? false;
}

// Sends what the composer holds and waits for the mock's reply to that prompt.
async function send(page, prompt) {
  const earlier = await page.locator('[data-message-role="assistant"]').count();
  const answered = page.waitForResponse(isSend, { timeout: 30_000 });
  await composerOf(page).press("Enter");
  const response = await answered;
  if (!response.ok()) return { status: response.status(), replied: false };
  return { status: response.status(), replied: await replyTo(page, prompt, earlier) };
}

// The server answers each send at once, and the browser gets that answer only after release() runs.
async function holdAnswers(page) {
  let release;
  const released = new Promise((resolve) => {
    release = resolve;
  });
  const hold = async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const response = await route.fetch();
    await released;
    // The page stops waiting for the answer when it leaves the chat.
    await route.fulfill({ response }).catch(() => {});
  };
  await page.route("**/api/chat", hold);
  return async () => {
    release();
    await page.unroute("**/api/chat", hold);
  };
}

async function startChat(page, origin, prompt) {
  const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
  await page.goto(`${origin}/c/${id}`);
  await settled(page);
  await composerOf(page).fill(prompt);
  const sent = await send(page, prompt);
  if (!sent.replied) throw new Error(`the first message in chat ${id} got no reply (HTTP ${sent.status})`);
  return id;
}

const isSignIn = (response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/auth/sign-in/email";

// better-auth allows 3 sign-ins from one address per 10 seconds, and on a fast runner the harness's sign-ins before this
// one can use them up. A refused sign-in does not move the window, so the form goes again until the server takes it.
async function signIn(page, origin, { email, password }) {
  await page.goto(`${origin}/login`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  const attempt = async () => {
    const answered = page.waitForResponse(isSignIn, { timeout: 15_000 });
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    return (await answered).status();
  };
  await eventually(attempt, (status) => status !== 429, { timeoutMs: 30_000, intervalMs: 1_000, what: "the server to take the sign-in" });
  await page.waitForURL((url) => url.pathname.startsWith("/c/"), { timeout: 15_000 });
}

const signOutButton = (page) => page.getByRole("dialog", { name: "Sign out?" }).getByRole("button", { name: "Sign out" });

async function signOut(page) {
  await page.locator("aside").getByRole("button", { name: "Sign out" }).click();
  await signOutButton(page).click();
  await page.waitForURL((url) => url.pathname === "/login", { timeout: 15_000 });
}

// Renames a chat from the sidebar's row menu and returns the PATCH status. The shell refreshes the page in place either way.
async function renameInSidebar(page, id, title) {
  const row = page.locator(`aside [data-chat-row="${id}"]`).first();
  await row.hover();
  await row.getByRole("button", { name: /^Actions for / }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const input = page.getByRole("textbox", { name: "Chat title" });
  await input.fill(title);
  const answered = page.waitForResponse((response) => response.request().method() === "PATCH" && new URL(response.url()).pathname === `/api/chats/${id}`, { timeout: 10_000 });
  await input.press("Enter");
  return (await answered).status();
}

// The texts this browser still keeps anywhere in the origin's storage, whatever the keys look like.
const storedTexts = (page, texts) => page.evaluate((texts) => {
  const values = [];
  for (const area of [localStorage, sessionStorage]) {
    for (let index = 0; index < area.length; index += 1) values.push(area.getItem(area.key(index)) ?? "");
  }
  return texts.filter((text) => values.some((value) => value.includes(text)));
}, texts);

const copiesStored = (page, text) => page.evaluate((text) => {
  let copies = 0;
  for (const area of [localStorage, sessionStorage]) {
    for (let index = 0; index < area.length; index += 1) if (area.getItem(area.key(index))?.includes(text)) copies += 1;
  }
  return copies;
}, text);

// Waits for the texts to be stored, or for none of them to be, and returns what is stored at the end.
const storedSoon = (page, texts) => eventually(() => storedTexts(page, texts), (found) => found.length === texts.length, { timeoutMs: 5_000, what: "the text to be saved" }).catch(() => storedTexts(page, texts));
const goneSoon = (page, texts) => eventually(() => storedTexts(page, texts), (found) => found.length === 0, { timeoutMs: 5_000, what: "the text to be removed" }).catch(() => storedTexts(page, texts));

// Replaces the stored value that holds `text` with one that does not parse. Returns whether one was found.
const breakStoredDraft = (page, text) => page.evaluate((text) => {
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key !== null && localStorage.getItem(key)?.includes(text)) {
      localStorage.setItem(key, "{not json");
      return true;
    }
  }
  return false;
}, text);

export default async function composerDraft({ page, origin, step, shot, seedMember, mockUrl }) {
  const stamp = Date.now().toString(36);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const composer = composerOf(page);
  const sendButton = page.getByRole("button", { name: "Send", exact: true });

  const chatA = await startChat(page, origin, `[qa:plain] first message in A ${stamp}`);
  const chatB = await startChat(page, origin, `[qa:plain] first message in B ${stamp}`);
  await page.clock.install();
  await page.goto(`${origin}/c/${chatA}`);

  // 1. Leaving the chat for another page and coming back.
  const draftA = `[qa:plain] follow-up for A ${stamp}`;
  await settled(page);
  await typeAndLeave(page, origin, draftA, "Files");
  await openChat(page, origin, chatA);
  const afterFiles = await holds(page, draftA);
  step("the draft is back after opening Files", afterFiles.ok, afterFiles.detail);
  await shot("back-from-files");
  step("Send is enabled for the restored draft", afterFiles.ok && await sendButton.isEnabled(), `${afterFiles.detail}, Send enabled ${await sendButton.isEnabled()}`);
  await page.keyboard.type(" more");
  const typed = await composer.evaluate((node) => ({ value: node.value, focused: document.activeElement === node, caret: node.selectionStart }));
  step("typing after coming back adds to the end of the draft", typed.value === `${draftA} more`, `focused ${typed.focused}, caret at ${typed.caret}, composer holds ${describe(typed.value)}`);
  const others = [];
  for (const label of ["Settings", "Tools", "Memory", "Artifacts"]) {
    const text = `${draftA} via ${label}`;
    await typeAndLeave(page, origin, text, label);
    await openChat(page, origin, chatA);
    const back = await holds(page, text);
    if (!back.ok) others.push(`${label}: ${back.detail}`);
  }
  step("the draft is back after opening Settings, Tools, Memory and Artifacts", others.length === 0, others.join("; "));

  // 2. A reload right after typing.
  await whileClockStands(page, async () => {
    await composer.fill(draftA);
    await page.reload({ waitUntil: "commit" });
  });
  const afterReload = await holds(page, draftA);
  step("the draft is back after a reload", afterReload.ok, afterReload.detail);

  // 3. Each chat keeps its own draft.
  const draftB = `[qa:plain] draft for B ${stamp}`;
  await openChat(page, origin, chatB);
  const bEmpty = await isEmpty(page);
  step("another chat does not show the first chat's draft", bEmpty.ok, bEmpty.detail);
  await whileClockStands(page, async () => {
    await composer.fill(draftB);
    await openChat(page, origin, chatA);
  });
  const aAgain = await holds(page, draftA);
  await openChat(page, origin, chatB);
  const bAgain = await holds(page, draftB);
  step("each chat keeps its own draft across switches", aAgain.ok && bAgain.ok, `A: ${aAgain.detail}; B: ${bAgain.detail}`);

  // 4. The next New chat takes the text of a new chat left before its first message.
  const draftNew = `[qa:plain] new chat draft ${stamp}`;
  const firstDraftId = await newChat(page);
  const newEmpty = await isEmpty(page);
  step("New chat starts empty while no new chat holds unsent text", newEmpty.ok, newEmpty.detail);
  await typeAndLeave(page, origin, draftNew, "Files");
  const secondDraftId = await newChat(page);
  const offered = await holds(page, draftNew);
  const copies = await copiesStored(page, draftNew);
  step("the next New chat offers the text of the new chat left unsent, which keeps its own copy", offered.ok && secondDraftId !== firstDraftId && copies === 2, `${offered.detail}, chat ids ${firstDraftId} then ${secondDraftId}, stored copies ${copies}`);
  await page.reload();
  const newReloaded = await holds(page, draftNew);
  step("that text is back after a reload", newReloaded.ok, newReloaded.detail);
  await shot("new-chat-draft");

  // 5. Sending clears the draft. A refused send keeps it.
  await openChat(page, origin, chatA);
  const keptA = await restoredOrTyped(page, draftA);
  const sentA = await send(page, draftA);
  await page.reload();
  const aAfterSend = await isEmpty(page);
  step("a kept draft that is sent is gone after a reload", keptA.ok && sentA.replied && aAfterSend.ok, `before the send: ${keptA.detail}; reply ${sentA.replied}; after the reload: ${aAfterSend.detail}`);

  await newChat(page);
  const keptNew = await restoredOrTyped(page, draftNew);
  const sentNew = await send(page, draftNew);
  await page.waitForURL((url) => !url.searchParams.has("new"), { timeout: 15_000 }).catch(() => {});
  await page.reload();
  const savedChatEmpty = await isEmpty(page);
  await newChat(page);
  const nextNewEmpty = await isEmpty(page);
  step("a new chat's draft that is sent is gone from that chat and from the next New chat", keptNew.ok && sentNew.replied && savedChatEmpty.ok && nextNewEmpty.ok, `before the send: ${keptNew.detail}; reply ${sentNew.replied}; saved chat: ${savedChatEmpty.detail}; next New chat: ${nextNewEmpty.detail}`);

  // A follow-up typed while the first message of a new chat waits for its answer belongs to the chat that message makes.
  const firstOfChat = `[qa:plain] first message of chat C ${stamp}`;
  const followUp = `[qa:plain] follow-up typed before the first reply ${stamp}`;
  await composer.fill(firstOfChat);
  const releaseFirst = await holdAnswers(page);
  const firstLeft = page.waitForRequest(isSendRequest, { timeout: 15_000 });
  await composer.press("Enter");
  await firstLeft;
  await composer.fill(followUp);
  const followUpSaved = (await storedSoon(page, [followUp])).length === 1;
  await releaseFirst();
  await page.waitForURL((url) => !url.searchParams.has("new"), { timeout: 15_000 }).catch(() => {});
  const firstReplied = await replyTo(page, firstOfChat, 0).catch(() => false);
  await page.reload();
  const followUpKept = await holds(page, followUp);
  await newChat(page);
  const newChatClean = await isEmpty(page);
  step("a follow-up typed before the first reply stays with its chat, not with New chat", followUpSaved && firstReplied && followUpKept.ok && newChatClean.ok, `saved while the answer was held ${followUpSaved}; reply ${firstReplied}; saved chat after a reload: ${followUpKept.detail}; next New chat: ${newChatClean.detail}`);

  // A new chat whose first message the server refused was never saved, so nothing in the sidebar leads back to it.
  const refusedFirst = `[qa:plain] first message refused in a new chat ${stamp} ${"word ".repeat(12_000)}`;
  await composer.fill(refusedFirst);
  const refusedNew = await send(page, refusedFirst);
  const refusedBack = await holds(page, refusedFirst);
  await leaveFor(page, origin, "Files");
  await newChat(page);
  const refusedOffered = await holds(page, refusedFirst);
  step("a new chat's first message that the server refused comes back in the next New chat", refusedNew.status === 413 && refusedBack.ok && refusedOffered.ok, `HTTP ${refusedNew.status}, after the refusal: ${refusedBack.detail}; next New chat: ${refusedOffered.detail}`);

  await openChat(page, origin, chatB);
  const tooLong = `${draftB} ${"word ".repeat(12_000)}`;
  await composer.fill(tooLong);
  const refused = await send(page, tooLong);
  const takenBack = await holds(page, tooLong);
  await page.reload();
  const refusedReloaded = await holds(page, tooLong);
  step("a refused message stays in the composer after a reload", refused.status === 413 && takenBack.ok && refusedReloaded.ok, `HTTP ${refused.status}, after the refusal: ${takenBack.detail}, after the reload: ${refusedReloaded.detail}`);

  const overHundredThousand = `${draftB} ${"word ".repeat(20_001)}`;
  await composer.fill(overHundredThousand);
  const refusedLong = await send(page, overHundredThousand);
  const longBack = await holds(page, overHundredThousand);
  await page.reload();
  const longReloaded = await holds(page, overHundredThousand);
  step("a refused message over 100,000 characters is kept as well", refusedLong.status === 413 && longBack.ok && longReloaded.ok, `HTTP ${refusedLong.status}, after the refusal: ${longBack.detail}, after the reload: ${longReloaded.detail}`);

  await composer.fill("   \n  ");
  await page.reload();
  const blankReloaded = await isEmpty(page);
  step("a draft of only spaces and line breaks is not kept", blankReloaded.ok, blankReloaded.detail);

  // 6. Two tabs on one chat. Neither tab changes the text in the other's composer, and a reload shows the last save.
  const tabOne = `[qa:plain] typed in tab one ${stamp}`;
  const tabTwo = `[qa:plain] typed in tab two ${stamp}`;
  await openChat(page, origin, chatA);
  await settled(page);
  const second = await page.context().newPage();
  second.on("pageerror", (error) => errors.push(`second tab: ${error.message}`));
  await second.goto(`${origin}/c/${chatA}`);
  await settled(second);
  await whileClockStands(page, async () => {
    await composer.fill(tabOne);
    await page.clock.runFor(1_000);
    await composerOf(second).fill(tabTwo);
    await page.clock.runFor(1_000);
  });
  const oneKeeps = await holds(page, tabOne);
  const twoKeeps = await holds(second, tabTwo);
  step("each tab keeps its own text on screen", oneKeeps.ok && twoKeeps.ok, `tab one: ${oneKeeps.detail}; tab two: ${twoKeeps.detail}`);
  await page.reload();
  const lastSaved = await holds(page, tabTwo);
  step("a reload shows the text saved last", lastSaved.ok, lastSaved.detail);
  const sentFromOne = await send(page, tabTwo);
  const twoStill = await holds(second, tabTwo);
  step("a send in one tab leaves the other tab's text on screen", sentFromOne.replied && twoStill.ok, `reply in tab one ${sentFromOne.replied}; tab two: ${twoStill.detail}`);
  await second.close();

  // A new chat open in two tabs is saved by a send in one. The other tab, refreshed in place, keeps later text in that chat.
  const sharedId = await newChat(page);
  await composer.fill("");
  const other = await page.context().newPage();
  other.on("pageerror", (error) => errors.push(`other tab: ${error.message}`));
  await other.goto(`${origin}/c/${sharedId}?new`);
  await settled(other);
  const firstShared = `[qa:plain] first message of a chat open in two tabs ${stamp}`;
  await settled(page);
  await composer.fill(firstShared);
  const sentShared = await send(page, firstShared);
  const renamedShared = await renameInSidebar(other, chatA, `Renamed from the other tab ${stamp}`);
  const refreshed = await other.waitForURL((url) => !url.searchParams.has("new"), { timeout: 15_000 }).then(() => true, () => false);
  const later = `[qa:plain] typed after the chat was saved in the other tab ${stamp}`;
  await composerOf(other).fill(later);
  const laterSaved = (await storedSoon(other, [later])).length === 1;
  await newChat(page);
  const notTaken = await isEmpty(page);
  await other.reload();
  const laterKept = await holds(other, later);
  step("text typed in a chat saved from another tab stays with that chat, and New chat does not take it", sentShared.replied && refreshed && laterSaved && notTaken.ok && laterKept.ok, `reply ${sentShared.replied}; rename ${renamedShared}, other tab refreshed ${refreshed}; saved ${laterSaved}; next New chat: ${notTaken.detail}; other tab after a reload: ${laterKept.detail}`);
  await other.close();

  // 7. A 375 px phone moves through the drawer.
  const phoneDraft = `[qa:plain] phone draft for B ${stamp}`;
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`${origin}/c/${chatB}`);
  await settled(page);
  const drawer = page.getByRole("dialog", { name: "Chats" });
  await whileClockStands(page, async () => {
    await composer.fill(phoneDraft);
    await page.getByRole("button", { name: "Open sidebar" }).click();
    await leaveFor(page, origin, "Files", drawer);
  });
  await page.getByRole("button", { name: "Open sidebar" }).click();
  await openChat(page, origin, chatB, drawer);
  const phoneBack = await holds(page, phoneDraft);
  step("on a 375 px phone the draft is back after Files through the drawer", phoneBack.ok, phoneBack.detail);
  await shot("phone-375");
  await page.setViewportSize({ width: 1280, height: 800 });

  // 8. A stored value that does not parse, and a browser that refuses storage.
  await page.reload();
  await settled(page);
  const beforeBreak = `[qa:plain] draft whose stored value breaks ${stamp}`;
  await composer.fill(beforeBreak);
  const broke = await eventually(() => breakStoredDraft(page, beforeBreak), Boolean, { timeoutMs: 5_000, what: "the draft to be saved" }).catch(() => false);
  await page.reload();
  const brokenOpen = await isEmpty(page);
  const overBroken = `[qa:plain] typed over the broken value ${stamp}`;
  await composer.fill(overBroken);
  await page.reload();
  const overKept = await holds(page, overBroken);
  step("a stored draft that does not parse opens an empty composer, and the next text is kept", broke && brokenOpen.ok && overKept.ok, `value broken ${broke}; after the reload: ${brokenOpen.detail}; typed again and reloaded: ${overKept.detail}`);

  const blocked = await page.context().newPage();
  blocked.on("pageerror", (error) => errors.push(`tab without storage: ${error.message}`));
  await blocked.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("The operation is insecure.", "SecurityError");
      },
    });
  });
  await blocked.goto(`${origin}/c/${chatB}`);
  const withoutStorage = `[qa:plain] typed while storage is refused ${stamp}`;
  await settled(blocked);
  const refusal = await blocked.evaluate(() => {
    try {
      return typeof window.localStorage;
    } catch (error) {
      return error.name;
    }
  });
  await composerOf(blocked).fill(withoutStorage);
  await leaveFor(blocked, origin, "Files");
  await openChat(blocked, origin, chatB);
  await settled(blocked);
  await composerOf(blocked).fill(withoutStorage);
  const sentWithout = await send(blocked, withoutStorage);
  step("with storage refused, the composer still types, leaves and sends", refusal === "SecurityError" && sentWithout.replied, `storage read gives ${refusal}; HTTP ${sentWithout.status}, reply ${sentWithout.replied}`);
  await blocked.close();

  // 9. Another account on the same browser, then Sign out.
  const adminDraft = `[qa:plain] admin new chat draft ${stamp}`;
  await newChat(page);
  await composer.fill(adminDraft);
  await page.reload();
  await holds(page, adminDraft);
  const adminCookies = await page.context().cookies();
  const memberId = crypto.randomUUID();
  let memberRemoved = false;
  const removeMember = async () => {
    const removed = await page.request.delete(`${origin}/api/admin/users/${memberId}`, { headers: { origin } });
    memberRemoved = removed.status() === 200;
    return removed.status();
  };
  const memberTab = await page.context().newPage();
  memberTab.on("pageerror", (error) => errors.push(`member tab: ${error.message}`));
  try {
    const member = await seedMember({ id: memberId, email: `draft-${memberId}@orbit.local`, password: crypto.randomUUID(), mockBaseUrl: mockUrl });
    // The member signs in in a second tab. The first tab still shows the admin's New chat, and its cookie is now the member's.
    await page.context().clearCookies();
    await signIn(memberTab, origin, member);
    const afterSignIn = await goneSoon(memberTab, [adminDraft]);
    step("after another account signs in, this browser keeps none of the first account's drafts", afterSignIn.length === 0, `still stored: ${afterSignIn.join(" | ")}`);

    // The first tab's composer still belongs to the admin, so what it saves now goes under the admin.
    const adminAgain = `${adminDraft} again`;
    await page.bringToFront();
    await composer.press("End");
    await page.keyboard.type(" again");
    const adminStored = (await storedSoon(page, [adminAgain])).length === 1;
    const asMember = async (pathname, { method = "GET", json } = {}) => {
      const response = await memberTab.request.fetch(origin + pathname, { method, data: json, headers: { origin } });
      return { status: response.status(), text: await response.text() };
    };
    await connectProvider(asMember, { label: "Mock", baseUrl: mockUrl, apiKey: "test-key-not-real", model: "mock-genui" });
    await memberTab.goto(`${origin}/new`);
    const memberEmpty = await isEmpty(memberTab);
    step("another account on this browser gets an empty New chat", adminStored && memberEmpty.ok, `the admin's text stored ${adminStored}; the member's New chat: ${memberEmpty.detail}`);
    await shot("other-account", memberTab);

    const renamed = await renameInSidebar(page, chatA, `Renamed ${stamp}`);
    await eventually(() => page.locator("aside").locator(`a[href="/c/${chatA}"]`).count(), (count) => count === 0, { timeoutMs: 15_000, what: "the first tab to show the member's chats" }).catch(() => {});
    const switched = await settled(page);
    step("a tab whose account changed in place drops the other account's text", !switched.includes(adminDraft), `rename answered ${renamed}; first tab's composer holds ${describe(switched)}`);
    const afterSwitch = `[qa:plain] typed after the account changed ${stamp}`;
    await composer.fill(afterSwitch);
    await storedSoon(page, [afterSwitch]);
    await memberTab.reload();
    const memberNew = await holds(memberTab, afterSwitch);
    step("text typed after the account changed belongs to the new account and comes to its next New chat", memberNew.ok, memberNew.detail);

    const memberDraft = `[qa:plain] member draft ${stamp}`;
    await composerOf(memberTab).fill(memberDraft);
    await memberTab.reload();
    const memberReloaded = await holds(memberTab, memberDraft);
    step("that account's own draft is back after a reload", memberReloaded.ok, memberReloaded.detail);
    await signOut(memberTab);
    const memberLeft = await goneSoon(memberTab, [memberDraft, afterSwitch, adminAgain]);
    step("after Sign out this browser keeps no draft of either account", memberLeft.length === 0, `still stored: ${memberLeft.join(" | ")}`);

    await page.context().clearCookies();
    await page.context().addCookies(adminCookies);
    step("the fixture account is removed", (await removeMember()) === 200);
  } finally {
    await memberTab.close();
    if (!memberRemoved) {
      await page.context().clearCookies();
      await page.context().addCookies(adminCookies);
      await removeMember().catch(() => {});
    }
  }

  // The session ends without Sign out, and the same account signs in again.
  await page.goto(`${origin}/c/${chatA}`);
  await settled(page);
  const beforeExpiry = `[qa:plain] draft typed before the session ended ${stamp}`;
  await composer.fill(beforeExpiry);
  const keptBeforeExpiry = (await storedSoon(page, [beforeExpiry])).length === 1;
  await openChat(page, origin, chatB);
  await settled(page);
  await page.context().clearCookies();
  // Hold the chat refresh so its redirect to Sign in cannot race the composer check.
  const refresh = (url) => url.pathname === `/c/${chatB}`;
  const held = Promise.withResolvers();
  await page.route(refresh, async (route) => {
    await held.promise;
    await route.continue();
  });
  const afterExpiryText = `[qa:plain] sent after the session ended ${stamp}`;
  await composer.fill(afterExpiryText);
  const rejected = await send(page, afterExpiryText);
  const returned = await holds(page, afterExpiryText);
  const onThread = page.locator("[data-turn-id]").filter({ hasText: afterExpiryText });
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  step("a 401 puts the message back in the composer without Retry", rejected.status === 401 && returned.ok && await onThread.count() === 0 && await retry.count() === 0, `HTTP ${rejected.status}, ${returned.detail}`);
  await shot("session-ended");
  held.resolve();
  await page.waitForURL((url) => url.pathname === "/login", { timeout: 15_000 });
  await page.unroute(refresh);
  await signIn(page, origin, ADMIN);
  await page.goto(`${origin}/c/${chatB}`);
  const back = await holds(page, afterExpiryText);
  step("the same account finds the refused message only in the composer after signing in", back.ok && await onThread.count() === 0, back.detail);
  await shot("signed-in-again");
  if (back.ok) {
    const resent = await send(page, afterExpiryText);
    await page.reload();
    const cleared = await isEmpty(page);
    step("sending the recovered draft leaves one message after reload and clears the draft", resent.replied && cleared.ok && await onThread.count() === 1, `HTTP ${resent.status}, ${cleared.detail}, thread copies ${await onThread.count()}`);
  }
  await page.goto(`${origin}/c/${chatA}`);
  const afterExpiry = await holds(page, beforeExpiry);
  step("after the session ends, signing in again as the same account brings the draft back", keptBeforeExpiry && afterExpiry.ok, `kept before the session ended ${keptBeforeExpiry}; ${afterExpiry.detail}`);

  // Sign out is the person's own choice, so it removes the account's drafts, and the text still waiting to be saved
  // when it runs is not saved after it.
  const adminKept = `[qa:plain] admin draft before Sign out ${stamp}`;
  await composer.fill(adminKept);
  const keptBefore = (await storedSoon(page, [adminKept])).length === 1;
  const typedLast = `[qa:plain] typed just before Sign out ${stamp}`;
  await whileClockStands(page, async () => {
    await composer.fill(typedLast);
    await signOut(page);
  });
  const afterSignOut = await goneSoon(page, [adminKept, typedLast]);
  step("Sign out leaves none of the account's drafts on this browser, also text typed just before it", keptBefore && afterSignOut.length === 0, `kept before Sign out ${keptBefore}; still stored: ${afterSignOut.join(" | ")}`);
  step("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
}
