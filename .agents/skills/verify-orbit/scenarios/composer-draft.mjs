import { connectProvider } from "../../../../scripts/qa/connect-provider.mjs";
import { eventually } from "../../../../src/lib/eventually.mjs";

// A draft is text typed into a chat's composer and not sent. Each check leaves the page right after typing, before a
// pause in typing could have saved it, so only the save on leaving can keep it.

const isSend = (response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/chat";
const painted = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const composerOf = (page) => page.getByPlaceholder("Ask anything");
const describe = (text) => (text.length > 80 ? `${text.length} characters starting ${JSON.stringify(text.slice(0, 40))}` : JSON.stringify(text));

// What the composer holds once the page has hydrated and painted, so a draft put back on load has had its chance.
async function settled(page) {
  const composer = composerOf(page);
  await eventually(() => composer.isEnabled().catch(() => false), Boolean, { timeoutMs: 15_000, what: "the composer to take input" });
  await painted(page);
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

async function leaveFor(page, origin, label, scope = page.locator("aside")) {
  await scope.getByRole("link", { name: label, exact: true }).click();
  await page.waitForURL(`${origin}/${label.toLowerCase()}`, { timeout: 15_000 });
  await eventually(() => composerOf(page).count(), (count) => count === 0, { timeoutMs: 10_000, what: `the chat to leave the page for ${label}` });
}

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

// Sends what the composer holds and waits for the mock's reply to that prompt.
async function send(page, prompt) {
  const replies = page.locator('[data-message-role="assistant"]');
  const earlier = await replies.count();
  const answered = page.waitForResponse(isSend, { timeout: 30_000 });
  await composerOf(page).press("Enter");
  const response = await answered;
  if (!response.ok()) return { status: response.status(), replied: false };
  await eventually(() => replies.count(), (count) => count > earlier, { timeoutMs: 30_000, what: "a new reply" });
  await replies.last().getByText("pong").waitFor({ timeout: 30_000 });
  await page.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 30_000 });
  const turns = await page.locator("[data-turn-id]").allInnerTexts();
  return { status: response.status(), replied: turns.at(-1)?.includes(prompt) ?? false };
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

async function signOut(page) {
  await page.locator("aside").getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("dialog", { name: "Sign out?" }).getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL((url) => url.pathname === "/login", { timeout: 15_000 });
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
  await page.goto(`${origin}/c/${chatA}`);

  // 1. Leaving the chat for another page and coming back.
  const draftA = `[qa:plain] follow-up for A ${stamp}`;
  await settled(page);
  await composer.fill(draftA);
  await leaveFor(page, origin, "Files");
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
    await composer.fill(text);
    await leaveFor(page, origin, label);
    await openChat(page, origin, chatA);
    const back = await holds(page, text);
    if (!back.ok) others.push(`${label}: ${back.detail}`);
  }
  step("the draft is back after opening Settings, Tools, Memory and Artifacts", others.length === 0, others.join("; "));

  // 2. A reload right after typing.
  await composer.fill(draftA);
  await page.reload();
  const afterReload = await holds(page, draftA);
  step("the draft is back after a reload", afterReload.ok, afterReload.detail);

  // 3. Each chat keeps its own draft.
  const draftB = `[qa:plain] draft for B ${stamp}`;
  await openChat(page, origin, chatB);
  const bEmpty = await isEmpty(page);
  step("another chat does not show the first chat's draft", bEmpty.ok, bEmpty.detail);
  await composer.fill(draftB);
  await openChat(page, origin, chatA);
  const aAgain = await holds(page, draftA);
  await openChat(page, origin, chatB);
  const bAgain = await holds(page, draftB);
  step("each chat keeps its own draft across switches", aAgain.ok && bAgain.ok, `A: ${aAgain.detail}; B: ${bAgain.detail}`);

  // 4. One new-chat draft, whatever draft id New chat mints.
  const draftNew = `[qa:plain] new chat draft ${stamp}`;
  const firstDraftId = await newChat(page);
  const newEmpty = await isEmpty(page);
  step("New chat starts empty while no new-chat draft is kept", newEmpty.ok, newEmpty.detail);
  await composer.fill(draftNew);
  await leaveFor(page, origin, "Files");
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

  await openChat(page, origin, chatB);
  const tooLong = `${draftB} ${"word ".repeat(12_000)}`;
  await composer.fill(tooLong);
  const refused = await send(page, tooLong);
  const takenBack = await holds(page, tooLong);
  await page.reload();
  const refusedReloaded = await holds(page, tooLong);
  step("a refused message stays in the composer after a reload", refused.status === 413 && takenBack.ok && refusedReloaded.ok, `HTTP ${refused.status}, after the refusal: ${takenBack.detail}, after the reload: ${refusedReloaded.detail}`);

  await composer.fill("   \n  ");
  await page.reload();
  const blankReloaded = await isEmpty(page);
  step("a draft of only spaces and line breaks is not kept", blankReloaded.ok, blankReloaded.detail);

  // Two tabs on one chat: the newest text either tab typed is kept, and a send in one tab keeps the other tab's newer text.
  const tabOne = `[qa:plain] typed in tab one ${stamp}`;
  const tabTwo = `[qa:plain] typed in tab two ${stamp}`;
  await openChat(page, origin, chatA);
  await settled(page);
  await composer.fill(tabOne);
  await page.reload();
  await restoredOrTyped(page, tabOne);
  const second = await page.context().newPage();
  await second.goto(`${origin}/c/${chatA}`);
  const secondOpened = await holds(second, tabOne);
  await composerOf(second).fill(tabTwo);
  await second.reload();
  const secondKept = await holds(second, tabTwo);
  const sentOne = await send(page, tabOne);
  await page.reload();
  const keptTwo = await holds(page, tabTwo);
  await second.close();
  step("a second tab opens with the kept draft, and the newest text either tab typed is kept", secondOpened.ok && secondKept.ok, `second tab on open: ${secondOpened.detail}; second tab after its reload: ${secondKept.detail}`);
  step("a send in one tab keeps the newer draft typed in the other tab", sentOne.replied && keptTwo.ok, `reply in tab one ${sentOne.replied}; tab one after its reload: ${keptTwo.detail}`);

  // A 375 px phone moves through the drawer.
  const phoneDraft = `[qa:plain] phone draft for B ${stamp}`;
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`${origin}/c/${chatB}`);
  await settled(page);
  await composer.fill(phoneDraft);
  const drawer = page.getByRole("dialog", { name: "Chats" });
  await page.getByRole("button", { name: "Open sidebar" }).click();
  await leaveFor(page, origin, "Files", drawer);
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
  try {
    const member = await seedMember({ id: memberId, email: `draft-${memberId}@orbit.local`, password: crypto.randomUUID(), mockBaseUrl: mockUrl });
    await page.context().clearCookies();
    await signIn(page, origin, member);
    const asMember = async (pathname, { method = "GET", json } = {}) => {
      const response = await page.request.fetch(origin + pathname, { method, data: json, headers: { origin } });
      return { status: response.status(), text: await response.text() };
    };
    await connectProvider(asMember, { label: "Mock", baseUrl: mockUrl, apiKey: "test-key-not-real", model: "mock-genui" });
    await page.goto(`${origin}/new`);
    const memberEmpty = await isEmpty(page);
    step("another account on this browser gets an empty New chat", memberEmpty.ok, memberEmpty.detail);
    await shot("other-account");
    const memberDraft = `[qa:plain] member draft ${stamp}`;
    await composer.fill(memberDraft);
    await page.reload();
    const memberReloaded = await holds(page, memberDraft);
    step("that account's own draft is back after a reload", memberReloaded.ok, memberReloaded.detail);
    await signOut(page);
    const memberLeft = await storedTexts(page, [memberDraft]);
    step("Sign out leaves none of that account's drafts on this browser", memberLeft.length === 0, `still stored: ${memberLeft.join(" | ")}`);

    await page.context().clearCookies();
    await page.context().addCookies(adminCookies);
    await page.goto(`${origin}/new`);
    const adminBack = await holds(page, adminDraft);
    step("the first account's new-chat draft is still there when it comes back", adminBack.ok, adminBack.detail);
    step("the fixture account is removed", (await removeMember()) === 200);
  } finally {
    if (!memberRemoved) {
      await page.context().clearCookies();
      await page.context().addCookies(adminCookies);
      await removeMember().catch(() => {});
    }
  }

  const adminTexts = [adminDraft, tabTwo, phoneDraft];
  const before = await storedTexts(page, adminTexts);
  step("this browser keeps the account's drafts before Sign out", before.length === adminTexts.length, `stored: ${before.length} of ${adminTexts.length}`);
  await signOut(page);
  const after = await storedTexts(page, adminTexts);
  step("Sign out leaves none of the account's drafts on this browser", after.length === 0, `still stored: ${after.join(" | ")}`);
  step("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
}
