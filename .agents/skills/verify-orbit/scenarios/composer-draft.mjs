import { connectProvider } from "../../../../scripts/qa/connect-provider.mjs";
import { eventually } from "../../../../src/lib/eventually.mjs";

// A draft is text typed into a chat's composer and not sent. A check that leaves the page right after typing does it
// while the browser's clock stands still, so the save after a pause in typing cannot run and only the save on leaving
// can keep the text. The clock is shared by every tab of the browser.

const isSend = (response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/chat";
const isSendRequest = (request) => request.method() === "POST" && new URL(request.url()).pathname === "/api/chat";
const composerOf = (page) => page.getByPlaceholder("Ask anything");
const describe = (text) => (text.length > 80 ? `${text.length} characters starting ${JSON.stringify(text.slice(0, 40))}` : JSON.stringify(text));
const TOO_LONG_TO_KEEP = "Too long to keep if you leave";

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

// The texts this browser still keeps anywhere in the origin's storage.
const storedTexts = (page, texts) => page.evaluate((texts) => {
  const values = [];
  for (const area of [localStorage, sessionStorage]) {
    for (let index = 0; index < area.length; index += 1) values.push(area.getItem(area.key(index)) ?? "");
  }
  return texts.filter((text) => values.some((value) => value.includes(text)));
}, texts);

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

  // 4. One new-chat draft, whatever draft id New chat mints.
  const draftNew = `[qa:plain] new chat draft ${stamp}`;
  const firstDraftId = await newChat(page);
  const newEmpty = await isEmpty(page);
  step("New chat starts empty while no new-chat draft is kept", newEmpty.ok, newEmpty.detail);
  await typeAndLeave(page, origin, draftNew, "Files");
  const secondDraftId = await newChat(page);
  const offered = await holds(page, draftNew);
  step("New chat offers the unsent new-chat text again under a new draft id", offered.ok && secondDraftId !== firstDraftId, `${offered.detail}, draft ids ${firstDraftId} then ${secondDraftId}`);
  await page.reload();
  const newReloaded = await holds(page, draftNew);
  step("the new-chat draft is back after a reload", newReloaded.ok, newReloaded.detail);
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
  step("a kept new-chat draft that is sent is gone from that chat and from the next New chat", keptNew.ok && sentNew.replied && savedChatEmpty.ok && nextNewEmpty.ok, `before the send: ${keptNew.detail}; reply ${sentNew.replied}; saved chat: ${savedChatEmpty.detail}; next New chat: ${nextNewEmpty.detail}`);

  // A follow-up typed while the first message of a new chat waits for its answer belongs to the chat that message makes.
  const firstOfChat = `[qa:plain] first message of chat C ${stamp}`;
  const followUp = `[qa:plain] follow-up typed before the first reply ${stamp}`;
  await composer.fill(firstOfChat);
  const releaseFirst = await holdAnswers(page);
  const firstLeft = page.waitForRequest(isSendRequest, { timeout: 15_000 });
  await composer.press("Enter");
  await firstLeft;
  await composer.fill(followUp);
  await eventually(() => storedTexts(page, [followUp]), (found) => found.length === 1, { timeoutMs: 5_000, what: "the follow-up saved after a pause in typing" }).catch(() => {});
  await releaseFirst();
  await page.waitForURL((url) => !url.searchParams.has("new"), { timeout: 15_000 }).catch(() => {});
  const firstReplied = await replyTo(page, firstOfChat, 0).catch(() => false);
  await page.reload();
  const followUpKept = await holds(page, followUp);
  await newChat(page);
  const newChatClean = await isEmpty(page);
  step("a follow-up typed before the first reply stays with its chat, not with New chat", firstReplied && followUpKept.ok && newChatClean.ok, `reply ${firstReplied}; saved chat after a reload: ${followUpKept.detail}; next New chat: ${newChatClean.detail}`);

  await openChat(page, origin, chatB);
  const tooLong = `${draftB} ${"word ".repeat(12_000)}`;
  await composer.fill(tooLong);
  const refused = await send(page, tooLong);
  const takenBack = await holds(page, tooLong);
  await page.reload();
  const refusedReloaded = await holds(page, tooLong);
  step("a refused message stays in the composer after a reload", refused.status === 413 && takenBack.ok && refusedReloaded.ok, `HTTP ${refused.status}, after the refusal: ${takenBack.detail}, after the reload: ${refusedReloaded.detail}`);

  // Over 100,000 characters is more than this browser keeps for one chat, and the composer says so.
  const overKept = `${draftB} ${"word ".repeat(20_001)}`;
  await composer.fill(overKept);
  const refusedOver = await send(page, overKept);
  const overTakenBack = await holds(page, overKept);
  const told = await page.getByText(TOO_LONG_TO_KEEP, { exact: true }).isVisible();
  await shot("too-long-to-keep");
  await page.reload();
  const overReloaded = await isEmpty(page);
  step("a refused message too long to keep says so, and is not kept after a reload", refusedOver.status === 413 && overTakenBack.ok && told && overReloaded.ok, `HTTP ${refusedOver.status}, after the refusal: ${overTakenBack.detail}, "${TOO_LONG_TO_KEEP}" shown ${told}, after the reload: ${overReloaded.detail}`);

  // Leaving the chat while a send waits for the server's answer.
  const refusedAway = `${draftB} refused while away ${"word ".repeat(12_000)}`;
  await composer.fill(refusedAway);
  const releaseRefused = await holdAnswers(page);
  const refusedLeft = page.waitForRequest(isSendRequest, { timeout: 15_000 });
  await composer.press("Enter");
  await refusedLeft;
  await leaveFor(page, origin, "Files");
  await releaseRefused();
  await openChat(page, origin, chatB);
  const backAfterRefusal = await holds(page, refusedAway);
  step("a message the server refused after its chat closed is back in the composer", backAfterRefusal.ok, backAfterRefusal.detail);

  const savedAway = `[qa:plain] saved while away ${stamp}`;
  await composer.fill(savedAway);
  const releaseSaved = await holdAnswers(page);
  const savedLeft = page.waitForRequest(isSendRequest, { timeout: 15_000 });
  await composer.press("Enter");
  await savedLeft;
  await leaveFor(page, origin, "Files");
  await releaseSaved();
  await openChat(page, origin, chatB);
  const inThread = await eventually(() => page.locator("[data-turn-id]").allInnerTexts(), (turns) => turns.some((turn) => turn.includes(savedAway)), { timeoutMs: 15_000, what: "the message in the thread" }).then(() => true, () => false);
  const notInComposer = await isEmpty(page);
  step("a message the server saved after its chat closed shows in the thread and not in the composer", inThread && notInComposer.ok, `in the thread ${inThread}; ${notInComposer.detail}`);

  await composer.fill("   \n  ");
  await page.reload();
  const blankReloaded = await isEmpty(page);
  step("a draft of only spaces and line breaks is not kept", blankReloaded.ok, blankReloaded.detail);

  // Two tabs on one chat.
  const tabOne = `[qa:plain] typed in tab one ${stamp}`;
  await openChat(page, origin, chatA);
  await settled(page);
  await composer.fill(tabOne);
  await page.reload();
  await restoredOrTyped(page, tabOne);
  const second = await page.context().newPage();
  second.on("pageerror", (error) => errors.push(`second tab: ${error.message}`));
  await second.goto(`${origin}/c/${chatA}`);
  const secondOpened = await holds(second, tabOne);
  step("a second tab opens with the kept draft", secondOpened.ok, secondOpened.detail);

  const tabTwo = `[qa:plain] typed in tab two ${stamp}`;
  await composerOf(second).fill(tabTwo);
  const oneSees = await holds(page, tabTwo);
  step("text typed in one tab shows in the other tab's composer", oneSees.ok, oneSees.detail);

  const older = `[qa:plain] older edit in tab one ${stamp}`;
  const newer = `[qa:plain] newer edit in tab two ${stamp}`;
  await whileClockStands(page, async () => {
    await composer.fill(older);
    await page.clock.runFor(100);
    await composerOf(second).fill(newer);
    await leaveFor(second, origin, "Files");
    // Tab one's save after a pause in typing comes due after tab two saved the newer edit.
    await page.clock.runFor(1_000);
  });
  await page.reload();
  const newest = await holds(page, newer);
  step("an older edit saved late does not replace a newer edit typed in the other tab", newest.ok, newest.detail);

  await openChat(second, origin, chatA);
  const secondHolds = await holds(second, newer);
  const sentNewer = await send(page, newer);
  const secondEmptied = await holds(second, "");
  await second.reload();
  const secondReloaded = await isEmpty(second);
  step("a send in one tab empties the other tab's composer", secondHolds.ok && sentNewer.replied && secondEmptied.ok && secondReloaded.ok, `second tab before the send: ${secondHolds.detail}; reply ${sentNewer.replied}; second tab after the send: ${secondEmptied.detail}; after its reload: ${secondReloaded.detail}`);
  await second.close();

  // A 375 px phone moves through the drawer.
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

  // 6. Another account on the same browser, then Sign out.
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
    const asMember = async (pathname, { method = "GET", json } = {}) => {
      const response = await memberTab.request.fetch(origin + pathname, { method, data: json, headers: { origin } });
      return { status: response.status(), text: await response.text() };
    };
    await connectProvider(asMember, { label: "Mock", baseUrl: mockUrl, apiKey: "test-key-not-real", model: "mock-genui" });
    await memberTab.goto(`${origin}/new`);
    const memberEmpty = await isEmpty(memberTab);
    step("another account on this browser gets an empty New chat", memberEmpty.ok, memberEmpty.detail);
    await shot("other-account", memberTab);

    const renamed = await renameInSidebar(page, chatA, `Renamed ${stamp}`);
    await eventually(() => page.locator("aside").locator(`a[href="/c/${chatA}"]`).count(), (count) => count === 0, { timeoutMs: 15_000, what: "the first tab to show the member's chats" }).catch(() => {});
    const switched = await settled(page);
    step("a tab whose account changed in place drops the other account's text", !switched.includes(adminDraft), `rename answered ${renamed}; first tab's composer holds ${describe(switched)}`);
    const afterSwitch = `[qa:plain] typed after the account changed ${stamp}`;
    await composer.press("End");
    await page.keyboard.type(afterSwitch);
    await eventually(() => storedTexts(page, [afterSwitch]), (found) => found.length === 1, { timeoutMs: 5_000, what: "the text typed after the switch to be saved" }).catch(() => {});
    await memberTab.reload();
    const memberNew = await settled(memberTab);
    step("text typed after the account changed is not kept with the other account's text", !memberNew.includes(adminDraft), `the member's New chat holds ${describe(memberNew)}`);

    const memberDraft = `[qa:plain] member draft ${stamp}`;
    await composerOf(memberTab).fill(memberDraft);
    await memberTab.reload();
    const memberReloaded = await holds(memberTab, memberDraft);
    step("that account's own draft is back after a reload", memberReloaded.ok, memberReloaded.detail);
    await signOut(memberTab);
    const memberLeft = await storedTexts(memberTab, [memberDraft, afterSwitch]);
    step("Sign out leaves none of that account's drafts on this browser", memberLeft.length === 0, `still stored: ${memberLeft.join(" | ")}`);

    await page.context().clearCookies();
    await page.context().addCookies(adminCookies);
    await page.goto(`${origin}/new`);
    const adminBack = await holds(page, adminDraft);
    step("the first account's new-chat draft is still there when it comes back", adminBack.ok, adminBack.detail);
    step("the fixture account is removed", (await removeMember()) === 200);
  } finally {
    await memberTab.close();
    if (!memberRemoved) {
      await page.context().clearCookies();
      await page.context().addCookies(adminCookies);
      await removeMember().catch(() => {});
    }
  }

  const adminTexts = [adminDraft, followUp, phoneDraft];
  const before = await storedTexts(page, adminTexts);
  step("this browser keeps the account's drafts before Sign out", before.length === adminTexts.length, `stored: ${before.length} of ${adminTexts.length}`);
  // Another tab of the same account is still saving text when Sign out goes through in this one.
  const lateTab = await page.context().newPage();
  lateTab.on("pageerror", (error) => errors.push(`late tab: ${error.message}`));
  await lateTab.goto(`${origin}/c/${chatA}`);
  await settled(lateTab);
  const late = `[qa:plain] typed in another tab as Sign out runs ${stamp}`;
  await page.bringToFront();
  await page.locator("aside").getByRole("button", { name: "Sign out" }).click();
  await signOutButton(page).waitFor({ timeout: 5_000 });
  await whileClockStands(page, async () => {
    await composerOf(lateTab).fill(late);
    await signOutButton(page).click();
    await page.waitForURL((url) => url.pathname === "/login", { timeout: 15_000 });
    await page.clock.runFor(1_000);
  });
  await lateTab.close();
  const after = await storedTexts(page, [...adminTexts, late]);
  step("Sign out in one tab drops the text another tab was still saving", !after.includes(late), `still stored: ${after.join(" | ")}`);
  step("Sign out leaves none of the account's drafts on this browser", after.length === 0, `still stored: ${after.join(" | ")}`);
  step("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
}
