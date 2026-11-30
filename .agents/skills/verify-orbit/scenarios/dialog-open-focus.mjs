import { raster } from "../../../../scripts/qa/files-fixtures.mjs";
import { eventually } from "../../../../src/lib/eventually.mjs";

// Issue 377: where focus lands when each DialogContent caller opens. A tooltip trigger that takes focus on open shows
// its tooltip uninvited, so every dialog must open with no tooltip on screen. Issue 381: closing a dialog gives focus
// back to the button that opened it, also when the dialog has no DialogTrigger.
const UI_WAIT = 5_000;
const REPLY_WAIT = 30_000;
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

async function settle(locator) {
  await locator.evaluate(async (node) => {
    // A re-render can cancel an animation, which rejects its finished promise, and a cancelled one has stopped too.
    await Promise.all(node.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => {})));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

const frames = (target) => target.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/** The focused element, named the way a step reads it: "dialog", "body", or the control's label. */
function focused(page) {
  return page.evaluate(() => {
    const node = document.activeElement;
    if (!node || node === document.body) return "body";
    if (node.getAttribute("role") === "dialog") return "dialog";
    const name = node.getAttribute("aria-label") || node.labels?.[0]?.textContent?.trim() || node.getAttribute("placeholder")
      || node.textContent?.trim() || node.tagName.toLowerCase();
    // The corner X that DialogContent adds is also named Close, so the name says which Close has focus.
    return node.matches('[data-slot="dialog-content"] > [data-slot="dialog-close"]') ? `${name} (corner X)` : name;
  });
}

const tooltips = (page) => page.locator('[data-slot="tooltip-content"]').allInnerTexts();

export default async function dialogOpenFocus({ page, origin, step, shot, seedMember }) {
  const stamp = Date.now();
  const imageName = `focus-${stamp}.png`;
  const memoryText = `My focus fixture number is ${stamp}`;
  const cleanups = [];
  const contexts = [];
  const browser = page.context().browser();
  await page.setViewportSize(DESKTOP);

  async function opened(target, dialog, name, expected, shotName) {
    await dialog.waitFor({ timeout: UI_WAIT });
    await settle(dialog);
    const focus = await focused(target);
    const tips = await tooltips(target);
    step(name, focus === expected && tips.length === 0, `focus ${focus}, tooltips ${JSON.stringify(tips)}`);
    await shot(shotName, target);
  }

  async function focusReturns(target, dialog, label, opener, how) {
    const closed = await dialog.waitFor({ state: "hidden", timeout: UI_WAIT }).then(() => true, () => false);
    const onOpener = () => opener.evaluate((node) => node === document.activeElement).catch(() => false);
    const returned = await eventually(onOpener, Boolean, { timeoutMs: UI_WAIT, what: `focus back on the button that opened ${label}` }).catch(() => false);
    const focus = await focused(target);
    const tips = await tooltips(target);
    const extra = tips.length > 0 ? `, tooltips ${JSON.stringify(tips)}` : "";
    step(`${label} closes on ${how}${extra}, focus on ${focus}`, closed && returned, closed ? "focus is not on the button that opened it" : "still open");
  }

  // Escape closes an open tooltip before the dialog, so a dialog that opened with one needs a second press.
  async function closes(target, dialog, label, opener) {
    let presses = 0;
    if ((await tooltips(target)).length > 0) {
      presses += 1;
      await target.keyboard.press("Escape");
      await eventually(() => tooltips(target), (texts) => texts.length === 0, { timeoutMs: UI_WAIT, what: `the tooltip over ${label} to close` });
    }
    if ((await dialog.count()) > 0 && (await dialog.getAttribute("data-state")) === "open") {
      presses += 1;
      await target.keyboard.press("Escape");
    }
    await focusReturns(target, dialog, label, opener, presses > 1 ? `Escape after ${presses} presses` : "Escape");
  }

  // Where Tab goes from the opener with no dialog in between: the next control, or out of the page from the last one.
  async function tabFrom(target, opener) {
    await opener.focus();
    await target.keyboard.press("Tab");
    await frames(target);
    return target.evaluateHandle(() => {
      const node = document.activeElement;
      return node && node !== document.body ? node : null;
    });
  }

  // Opens the dialog again from the keyboard and closes it with one of its buttons. The next Tab must go where it goes
  // from the opener, not start again at the top of the page.
  async function closesWith(target, dialog, label, opener, button) {
    const next = await tabFrom(target, opener);
    await opener.focus();
    await target.keyboard.press("Enter");
    await dialog.waitFor({ timeout: UI_WAIT });
    await settle(dialog);
    const how = (await button.getAttribute("aria-label")) ?? (await button.innerText());
    await button.click();
    await focusReturns(target, dialog, label, opener, how);
    await target.keyboard.press("Tab");
    await frames(target);
    const same = await target.evaluate((expected) => (document.activeElement === document.body ? null : document.activeElement) === expected, next);
    await next.dispose();
    step(`${label}: the next Tab goes where it goes from its opener, focus on ${await focused(target)}`, same, "Tab started over at the top of the page");
  }

  async function tabOnce(target, name, expected, expectedTips) {
    await target.keyboard.press("Tab");
    await frames(target);
    // A tooltip the old focus showed stays in the page while it fades out.
    const closing = target.locator('[data-slot="tooltip-content"][data-state="closed"]');
    await eventually(() => closing.count(), (count) => count === 0, { timeoutMs: UI_WAIT, what: "closing tooltips to leave" });
    const tips = await eventually(() => tooltips(target), (texts) => JSON.stringify(texts) === JSON.stringify(expectedTips), { timeoutMs: UI_WAIT, what: `tooltips ${JSON.stringify(expectedTips)}` })
      .catch(() => tooltips(target));
    const focus = await focused(target);
    step(name, focus === expected && JSON.stringify(tips) === JSON.stringify(expectedTips), `focus ${focus}, tooltips ${JSON.stringify(tips)}`);
  }

  try {
    const { id: chatId } = await (await page.request.post(`${origin}/api/chats`)).json();
    cleanups.push(() => page.request.delete(`${origin}/api/chats/${chatId}`));
    const chatUrl = `${origin}/c/${chatId}`;
    const composer = page.getByPlaceholder("Ask anything", { exact: true });
    const lastReply = page.locator('[data-message-role="assistant"]').last();
    async function send(prompt) {
      const send = page.getByRole("button", { name: "Send", exact: true });
      await composer.fill(prompt);
      await eventually(() => send.isEnabled(), Boolean, { timeoutMs: UI_WAIT, what: "Send to be ready" });
      await composer.press("Enter");
      await lastReply.getByRole("button", { name: "Regenerate", exact: true }).waitFor({ timeout: REPLY_WAIT });
    }

    await page.goto(chatUrl);
    await eventually(() => composer.isEnabled(), Boolean, { timeoutMs: 15_000, what: "the chat to hydrate" });
    const choosing = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Attach files", exact: true }).click();
    await (await choosing).setFiles({ name: imageName, mimeType: "image/png", buffer: raster.png });
    await page.getByText(imageName, { exact: true }).first().waitFor({ timeout: UI_WAIT });
    await send("[qa:plain] Here is a picture.");
    await send("[qa:artifact-html]");
    await eventually(
      async () => Object.keys(await (await page.request.get(`${origin}/api/chats/${chatId}/artifacts`)).json()).length,
      (count) => count > 0,
      { timeoutMs: UI_WAIT, what: "the reply's artifact to be saved" },
    );
    await send(`[qa:remember] ${memoryText}`);
    const { memories } = await (await page.request.get(`${origin}/api/memories`)).json();
    for (const memory of memories.filter((item) => item.text === memoryText)) {
      cleanups.push(() => page.request.delete(`${origin}/api/memories/${memory.id}`));
    }

    await composer.click();
    await page.keyboard.press("Control+K");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await opened(page, palette, "Command palette opens on the Search input with no tooltip", "Search", "palette");
    await closes(page, palette, "Command palette", composer);

    const shareButton = page.getByRole("toolbar", { name: "Chat actions" }).getByRole("button", { name: "Share", exact: true });
    const shareDialog = page.getByRole("dialog", { name: "Share chat" });
    await shareButton.click();
    await opened(page, shareDialog, "Share dialog opens on the dialog itself with no tooltip", "dialog", "share");
    await tabOnce(page, "Share dialog: the first Tab reaches Expires", "Expires", []);
    const create = shareDialog.getByRole("button", { name: "Create link", exact: true });
    await create.waitFor({ timeout: UI_WAIT });
    const published = page.waitForResponse((response) => response.request().method() === "PUT" && response.url().endsWith("/share"), { timeout: UI_WAIT });
    await create.click();
    const shareUrl = (await (await published).json()).share.url;
    await shareDialog.getByRole("button", { name: "Copy link", exact: true }).waitFor({ timeout: UI_WAIT });
    await closes(page, shareDialog, "Share dialog", shareButton);

    const preview = page.getByRole("dialog", { name: imageName });
    const previewButton = page.getByRole("button", { name: `Preview ${imageName}`, exact: true });
    await previewButton.click();
    await opened(page, preview, "image preview opens on its Close button with no tooltip", "Close", "image-preview");
    await closes(page, preview, "image preview", previewButton);

    const signOut = page.locator("aside").getByRole("button", { name: "Sign out", exact: true });
    const signOutDialog = page.getByRole("dialog", { name: "Sign out?" });
    await signOut.click();
    await opened(page, signOutDialog, "Sign out confirm opens on Cancel with no tooltip", "Cancel", "sign-out");
    await closes(page, signOutDialog, "Sign out confirm", signOut);

    const reader = await browser.newContext({ viewport: DESKTOP });
    contexts.push(reader);
    const publicPage = await reader.newPage();
    await publicPage.goto(shareUrl);
    const publicOpen = publicPage.getByRole("button", { name: /^Open / }).first();
    await eventually(() => publicOpen.evaluate((node) => Object.keys(node).some((key) => key.startsWith("__reactProps"))), Boolean, { timeoutMs: 15_000, what: "the public page to hydrate" });
    await publicOpen.click();
    const publicArtifact = publicPage.getByRole("dialog");
    await opened(publicPage, publicArtifact, "public shared artifact opens on Close with no tooltip", "Close", "public-artifact");
    await closes(publicPage, publicArtifact, "public shared artifact", publicOpen);

    const phoneContext = await browser.newContext(PHONE);
    contexts.push(phoneContext);
    await phoneContext.addCookies(await page.context().cookies());
    const phone = await phoneContext.newPage();
    await phone.goto(chatUrl);
    const phoneArtifact = phone.getByRole("dialog");
    const phoneOpen = phone.locator('[data-message-role="assistant"]').filter({ has: phone.getByRole("button", { name: /^Open / }) }).last()
      .getByRole("button", { name: /^Open / });
    await phoneOpen.tap();
    await phoneArtifact.getByRole("button", { name: "Rename artifact", exact: true }).waitFor({ timeout: UI_WAIT });
    await opened(phone, phoneArtifact, "phone artifact dialog opens on the dialog itself with no tooltip", "dialog", "phone-artifact");
    await tabOnce(phone, "phone artifact dialog: the first Tab reaches Rename and shows its tooltip", "Rename artifact", ["Rename artifact"]);
    await closes(phone, phoneArtifact, "phone artifact dialog", phoneOpen);

    await page.goto(`${origin}/memory`);
    const memoryRow = page.locator("li").filter({ hasText: memoryText });
    const memoryDelete = memoryRow.getByRole("button", { name: "Delete", exact: true });
    await memoryDelete.click();
    const memoryDialog = page.getByRole("dialog", { name: "Delete this memory?" });
    await opened(page, memoryDialog, "Delete memory confirm opens on Cancel with no tooltip", "Cancel", "memory-delete");
    await closes(page, memoryDialog, "Delete memory confirm", memoryDelete);
    await closesWith(page, memoryDialog, "Delete memory confirm", memoryDelete, memoryDialog.getByRole("button", { name: "Cancel", exact: true }));
    await memoryDelete.click();
    await memoryDialog.getByRole("button", { name: "Delete", exact: true }).click();
    await memoryDialog.waitFor({ state: "hidden", timeout: UI_WAIT });
    await memoryRow.waitFor({ state: "detached", timeout: UI_WAIT });
    await frames(page);
    const connected = await page.evaluate(() => document.activeElement?.isConnected ?? false);
    step(`Delete memory confirm removes the row that opened it, focus on ${await focused(page)}`, connected, "focus is on a removed element");

    await page.goto(`${origin}/files`);
    const fileDelete = page.getByRole("button", { name: `Delete ${imageName}`, exact: true });
    await fileDelete.click();
    const fileDialog = page.getByRole("dialog", { name: `Delete ${imageName}?` });
    await opened(page, fileDialog, "Delete file confirm opens on Cancel with no tooltip", "Cancel", "file-delete");
    await closes(page, fileDialog, "Delete file confirm", fileDelete);
    await closesWith(page, fileDialog, "Delete file confirm", fileDelete, fileDialog.getByRole("button", { name: "Cancel", exact: true }));

    await page.goto(`${origin}/settings`);
    const stopSharing = page.locator("li[data-share-row]").first().getByRole("button", { name: "Stop sharing", exact: true });
    await stopSharing.click();
    const stopDialog = page.getByRole("dialog", { name: /^Stop sharing / });
    await opened(page, stopDialog, "Stop sharing confirm in Settings opens on Cancel with no tooltip", "Cancel", "stop-sharing");
    await closes(page, stopDialog, "Stop sharing confirm", stopSharing);
    await closesWith(page, stopDialog, "Stop sharing confirm", stopSharing, stopDialog.getByRole("button", { name: "Cancel", exact: true }));

    const connections = page.locator("#connections");
    const addConnectionButton = connections.getByRole("button", { name: "Add", exact: true });
    await addConnectionButton.click();
    const addConnection = page.getByRole("dialog", { name: "Add connection" });
    await opened(page, addConnection, "Add connection opens on its first kind, OpenAI-compatible, with no tooltip", "OpenAI-compatible", "connection-add");
    await closes(page, addConnection, "Add connection", addConnectionButton);
    await closesWith(page, addConnection, "Add connection", addConnectionButton, addConnection.locator('> [data-slot="dialog-close"]'));
    const connectionRow = page.locator("[data-connection-row]").first();
    const editConnectionButton = connectionRow.getByRole("button", { name: /^Edit / });
    await editConnectionButton.click();
    const editConnection = page.getByRole("dialog", { name: "Edit connection" });
    await opened(page, editConnection, "Edit connection opens on the Label input with no tooltip", "Label", "connection-edit");
    const selected = await page.evaluate(() => {
      const input = document.activeElement;
      return input instanceof HTMLInputElement && input.value.length > 0 && input.selectionStart === 0 && input.selectionEnd === input.value.length;
    });
    step("Edit connection selects the saved label", selected, `selected ${selected}`);
    await closes(page, editConnection, "Edit connection", editConnectionButton);
    await closesWith(page, editConnection, "Edit connection", editConnectionButton, editConnection.getByRole("button", { name: "Cancel", exact: true }));
    const deleteConnectionButton = connectionRow.getByRole("button", { name: /^Delete / });
    await deleteConnectionButton.click();
    const deleteConnection = page.getByRole("dialog", { name: /^Delete .*\?$/ });
    await opened(page, deleteConnection, "Delete connection confirm opens on Cancel with no tooltip", "Cancel", "connection-delete");
    await closes(page, deleteConnection, "Delete connection confirm", deleteConnectionButton);
    await closesWith(page, deleteConnection, "Delete connection confirm", deleteConnectionButton, deleteConnection.getByRole("button", { name: "Cancel", exact: true }));

    const serverLabel = `Focus fixture ${stamp}`;
    const created = await page.request.post(`${origin}/api/mcp/servers`, { data: { label: serverLabel, url: "http://127.0.0.1:9/mcp", authKind: "none" } });
    if (created.status() !== 201) throw new Error(`POST /api/mcp/servers answered ${created.status()}`);
    const createdBody = await created.json();
    const serverId = createdBody.server?.id ?? createdBody.id;
    cleanups.push(() => page.request.delete(`${origin}/api/mcp/servers/${serverId}`));
    await page.goto(`${origin}/tools`);
    const addServerButton = page.getByRole("button", { name: "Add server", exact: true });
    await addServerButton.click();
    const addServer = page.getByRole("dialog", { name: "Add server" });
    await opened(page, addServer, "Add server opens on the Label input with no tooltip", "Label", "server-add");
    await closes(page, addServer, "Add server", addServerButton);
    await closesWith(page, addServer, "Add server", addServerButton, addServer.getByRole("button", { name: "Cancel", exact: true }));
    const serverRow = page.locator(`[data-mcp-server="${serverId}"]`);
    await serverRow.getByRole("button", { name: new RegExp(serverLabel) }).click();
    const disconnectButton = serverRow.getByRole("button", { name: "Disconnect", exact: true });
    await disconnectButton.click();
    const disconnect = page.getByRole("dialog", { name: `Disconnect ${serverLabel}?` });
    await opened(page, disconnect, "Disconnect server confirm opens on Cancel with no tooltip", "Cancel", "server-disconnect");
    await closes(page, disconnect, "Disconnect server confirm", disconnectButton);
    await closesWith(page, disconnect, "Disconnect server confirm", disconnectButton, disconnect.getByRole("button", { name: "Cancel", exact: true }));

    const adminSettings = `${origin}/api/admin/settings`;
    const { hostingMode: priorMode } = await (await page.request.get(adminSettings)).json();
    if (!(await page.request.put(adminSettings, { data: { hostingMode: "team" } })).ok()) throw new Error("could not switch to Team");
    cleanups.push(() => page.request.put(adminSettings, { data: { hostingMode: priorMode } }));
    const member = await seedMember();
    cleanups.push(async () => {
      const { users } = await (await page.request.get(`${origin}/api/admin/users`)).json();
      for (const user of users.filter((account) => account.email === member.email)) await page.request.delete(`${origin}/api/admin/users/${user.id}`);
    });
    await page.goto(`${origin}/admin`);
    const hostingMode = page.getByRole("combobox", { name: "Hosting mode", exact: true });
    await hostingMode.click();
    await page.getByRole("option", { name: "Community", exact: true }).click();
    const switchDialog = page.getByRole("dialog", { name: "Switch to Community?" });
    await opened(page, switchDialog, "Switch hosting confirm opens on Cancel with no tooltip", "Cancel", "hosting-switch");
    await closes(page, switchDialog, "Switch hosting confirm", hostingMode);
    const removeButton = page.getByRole("button", { name: `Remove ${member.email}`, exact: true });
    await removeButton.click();
    const removeDialog = page.getByRole("dialog", { name: "Remove account" });
    await opened(page, removeDialog, "Remove account confirm opens on Cancel with no tooltip", "Cancel", "account-remove");
    await closes(page, removeDialog, "Remove account confirm", removeButton);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
}
