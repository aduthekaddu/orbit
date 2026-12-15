import { eventually } from "../../../../src/lib/eventually.mjs";

const WAIT = { timeout: 30_000 };
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const FILE_NAME = "back-fixture.txt";

const toolbarButton = (name) => (page) => page.getByRole("toolbar", { name: "Chat actions" }).getByRole("button", { name, exact: true });
const SHEETS = [
  { name: "Share", trigger: toolbarButton("Share"), sheet: (page) => page.getByRole("dialog", { name: "Share chat" }) },
  { name: "Files", trigger: toolbarButton("Files"), sheet: (page) => page.getByRole("dialog", { name: "Files" }) },
  { name: "Tools", trigger: (page) => page.locator("[data-tools-trigger]"), sheet: (page) => page.locator('[data-tools-sheet="sheet"]') },
  { name: "Model", trigger: (page) => page.locator("[data-model-chip]"), sheet: (page) => page.locator('[data-model-picker="sheet"]') },
  { name: "Prompts", trigger: (page) => page.getByRole("button", { name: "Prompts", exact: true }), sheet: (page) => page.getByRole("dialog", { name: "Prompts" }) },
];

export default async function phoneBack({ page, origin, step, shot, useProvider }) {
  await useProvider();
  const settle = (read, predicate, what, timeoutMs = 10_000) => eventually(read, predicate, { timeoutMs, intervalMs: 100, what });
  const hydrated = (locator) => locator.evaluate((node) => Object.keys(node).some((key) => key.startsWith("__reactProps")));

  const created = await page.request.post(`${origin}/api/chats`);
  const { id } = await created.json();
  const chatPath = `/c/${id}`;
  await page.goto(`${origin}${chatPath}`);
  const composer = page.getByPlaceholder("Ask anything", { exact: true });
  const attach = page.getByRole("button", { name: "Attach files", exact: true });
  await attach.waitFor(WAIT);
  const choosing = page.waitForEvent("filechooser");
  await attach.click();
  await (await choosing).setFiles({ name: FILE_NAME, mimeType: "text/plain", buffer: Buffer.from("Synthetic Back fixture") });
  for (const prompt of ["[qa:plain] First prompt", "[qa:plain] Second prompt", "[qa:plain] Third prompt"]) {
    await composer.fill(prompt);
    await settle(() => page.getByRole("button", { name: "Send", exact: true }).isEnabled(), Boolean, "Send to enable");
    await composer.press("Enter");
    await page.locator('[data-message-role="assistant"]').last().getByRole("button", { name: "Regenerate", exact: true }).waitFor(WAIT);
  }

  const context = await page.context().browser().newContext(PHONE);
  await context.addCookies(await page.context().cookies(origin));
  const phone = await context.newPage();
  const path = () => phone.evaluate(() => location.pathname + location.search);
  // Every entry here is a client navigation, so each Back is a popstate in the same document.
  const back = () => phone.evaluate(() => new Promise((resolve) => {
    window.addEventListener("popstate", () => resolve(location.pathname + location.search), { once: true });
    window.history.back();
  }));
  const hidden = (locator) => settle(() => locator.isVisible(), (visible) => !visible, "the sheet to close").then(() => true, () => false);

  // Opens /tools, then the chat by a client navigation, so the entry before the chat is /tools.
  async function enterChat() {
    await phone.goto(`${origin}/tools`);
    await settle(() => phone.evaluate(() => typeof window.next?.router?.push === "function"), Boolean, "the router to load");
    await phone.evaluate((target) => window.next.router.push(target), chatPath);
    await settle(path, (current) => current === chatPath, "the chat to open");
    await phone.getByPlaceholder("Ask anything", { exact: true }).waitFor(WAIT);
  }
  async function open(sheet) {
    const trigger = sheet.trigger(phone);
    await trigger.waitFor(WAIT);
    await settle(() => hydrated(trigger), Boolean, `the ${sheet.name} button to hydrate`);
    await trigger.click();
    const layer = sheet.sheet(phone);
    await layer.waitFor(WAIT);
    return layer;
  }

  const drawer = phone.getByRole("dialog", { name: "Chats" });
  const opener = phone.getByRole("button", { name: "Open sidebar", exact: true });
  async function openDrawer(keyboard = false) {
    await settle(() => hydrated(opener), Boolean, "the sidebar button to hydrate");
    if (keyboard) await opener.press("Enter");
    else await opener.tap();
    await drawer.waitFor(WAIT);
  }
  async function checkDrawerFocus(action) {
    await drawer.waitFor({ state: "detached", ...WAIT });
    const active = await settle(
      () => opener.evaluate((button) => button === document.activeElement),
      Boolean, "focus to return to Open sidebar", 2000,
    ).catch(() => false);
    step(`Sidebar: ${action} returns focus to Open sidebar in the chat`, active && await path() === chatPath,
      await phone.evaluate(() => document.activeElement?.tagName));
  }
  async function backFromDrawer(label) {
    await phone.goBack();
    const closed = await hidden(drawer);
    const landed = await path();
    if (landed === chatPath) await phone.getByPlaceholder("Ask anything", { exact: true }).waitFor(WAIT);
    if (label === "Sidebar") {
      await checkDrawerFocus("Back");
      await shot("drawer-first-back", phone, { animations: "disabled" });
    }
    step(`${label}: Back closes the drawer and stays in the chat`, closed && landed === chatPath, `closed=${closed} path=${landed}`);
    if (landed !== chatPath) return;
    await phone.goBack();
    const next = await path();
    step(`${label}: the next Back leaves the chat for /tools`, next === "/tools", `path=${next}`);
  }

  try {
    for (const sheet of SHEETS) {
      await enterChat();
      const layer = await open(sheet);
      const landed = await back();
      const closed = await hidden(layer);
      const ok = step(`${sheet.name}: Back with the sheet open closes it and stays in the chat`, closed && landed === chatPath, `closed=${closed} path=${landed}`);
      if (!ok) await shot(`back-${sheet.name.toLowerCase()}`, phone);
      if (landed === chatPath) {
        const next = await back();
        step(`${sheet.name}: the next Back leaves the chat for /tools`, next === "/tools", `path=${next}`);
      }
    }

    await enterChat();
    const share = SHEETS[0];
    await open(share);
    await phone.keyboard.press("Escape");
    await hidden(share.sheet(phone));
    const afterEscape = await back();
    step("Share: after Escape closes the sheet, one Back leaves the chat for /tools", afterEscape === "/tools", `path=${afterEscape}`);

    await enterChat();
    const model = SHEETS[3];
    const picker = await open(model);
    const refreshed = phone.waitForResponse((response) => response.request().headers()["rsc"] === "1", WAIT);
    await phone.evaluate(() => window.next.router.refresh());
    await refreshed;
    const afterRefresh = await back();
    const pickerClosed = await hidden(picker);
    step("Model: after a router refresh, Back still closes the sheet and stays in the chat", pickerClosed && afterRefresh === chatPath, `closed=${pickerClosed} path=${afterRefresh}`);

    await enterChat();
    const files = await open(SHEETS[1]);
    const link = files.getByRole("link", { name: FILE_NAME, exact: true });
    await link.waitFor(WAIT);
    await link.click();
    const followed = await settle(path, (current) => current.startsWith(`${chatPath}?m=`), "the file link to open its message").then(() => true, () => false);
    const filesClosed = await hidden(files);
    step("Files: a file link closes the sheet and opens its message", followed && filesClosed, `closed=${filesClosed} path=${await path()}`);
    const fromMessage = await back();
    step("Files: Back from the linked message returns to the chat", fromMessage === chatPath, `path=${fromMessage}`);
    const fromChat = await back();
    step("Files: the next Back leaves the chat for /tools", fromChat === "/tools", `path=${fromChat}`);

    await enterChat();
    await openDrawer(true);
    await phone.keyboard.press("Escape");
    await checkDrawerFocus("Escape");

    await openDrawer();
    await phone.touchscreen.tap(PHONE.viewport.width - 10, 100);
    await checkDrawerFocus("tapping outside");

    await openDrawer();
    await shot("drawer-open", phone, { animations: "disabled" });
    await backFromDrawer("Sidebar");

    await enterChat();
    await openDrawer();
    await drawer.getByRole("link", { name: "Files", exact: true }).tap();
    await phone.waitForURL(`${origin}/files`, WAIT);
    const drawerClosed = await hidden(drawer);
    step("Sidebar: a link opens Files and closes the drawer", drawerClosed, `closed=${drawerClosed}`);
    await phone.goBack();
    const fromFiles = await path();
    step("Sidebar: Back from Files returns to the chat", fromFiles === chatPath && !(await drawer.isVisible()), `path=${fromFiles}`);
    await phone.goBack();
    const next = await path();
    step("Sidebar: the next Back reaches /tools without an extra drawer entry", next === "/tools", `path=${next}`);

    await enterChat();
    await openDrawer();
    const rowActions = drawer.locator(`[data-chat-link="${id}"]`).locator("xpath=..").getByRole("button", { name: /^Actions for / });
    await rowActions.click();
    const rowMenu = phone.locator('[data-slot="sheet-content"]').filter({ has: phone.getByRole("menu") });
    await rowMenu.waitFor(WAIT);
    const fromMenu = await back();
    const menuClosed = await hidden(rowMenu);
    const drawerOpen = await drawer.isVisible();
    step("Row menu: Back closes the chat's menu sheet and keeps the drawer and the chat", menuClosed && drawerOpen && fromMenu === chatPath, `closed=${menuClosed} drawer=${drawerOpen} path=${fromMenu}`);
    await shot("row-menu-back", phone);

    await rowActions.click();
    await rowMenu.waitFor(WAIT);
    await rowMenu.getByRole("menuitem", { name: "Rename", exact: true }).click();
    const title = drawer.getByRole("textbox", { name: "Chat title", exact: true });
    await title.waitFor(WAIT);
    await title.fill("Back renamed");
    await title.press("Enter");
    await drawer.getByRole("link", { name: "Back renamed", exact: true }).waitFor(WAIT);
    await backFromDrawer("Row menu after Rename");

    await phone.addInitScript(() => { delete window.navigation; });
    for (const action of ["Files", "dismiss"]) {
      const label = `Without Navigation API, ${action}`;
      await phone.goto(`${origin}/tools`);
      await openDrawer();
      await drawer.locator(`[data-chat-link="${id}"]`).tap();
      await phone.waitForURL(`${origin}${chatPath}`, WAIT);
      await drawer.waitFor({ state: "hidden", ...WAIT });
      await openDrawer();
      await rowActions.tap();
      await rowMenu.waitFor(WAIT);
      await phone.goBack();
      await rowMenu.waitFor({ state: "hidden", ...WAIT });
      step(`${label}: Back closes only the menu`, await drawer.isVisible() && await path() === chatPath, `path=${await path()}`);
      if (action === "Files") {
        await shot("menu-back-drawer", phone, { animations: "disabled" });
        await drawer.getByRole("link", { name: "Files", exact: true }).tap();
        await phone.waitForURL(`${origin}/files`, WAIT);
        await drawer.waitFor({ state: "hidden", ...WAIT });
        await shot("menu-back-files", phone, { animations: "disabled" });
        await phone.goBack();
      } else {
        await phone.touchscreen.tap(PHONE.viewport.width - 10, 100);
      }
      await drawer.waitFor({ state: "hidden", ...WAIT });
      await phone.getByPlaceholder("Ask anything", { exact: true }).waitFor(WAIT);
      step(`${label}: the chat is open with the drawer closed`, await path() === chatPath, `path=${await path()}`);
      await shot(`menu-${action}-chat`, phone, { animations: "disabled" });
      await phone.goBack();
      const destination = await path();
      step(`${label}: the next Back reaches /tools`, destination === "/tools", `path=${destination}`);
      await shot(`menu-${action}-back`, phone, { animations: "disabled" });
    }
  } finally {
    await context.close();
  }
}
