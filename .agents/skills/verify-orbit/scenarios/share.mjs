import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { startMockMcp } from "../../../../scripts/qa/mock-mcp.mjs";
import { SHARE_ARTIFACT_TITLE, SHARE_IMAGE_URL, SHARE_PRIVATE, SHARE_WIDGET } from "../../../../scripts/qa/share-fixture.mjs";
import { eventually } from "../../../../src/lib/eventually.mjs";

// Slice 22, Turn 3: preview, publish, read signed out, update, expire, and revoke a share link in Chrome on desktop and
// phones, checked against the real owner API and the sandbox SQLite rows. Every PRIVATE marker sits only in a field a
// share must leave out, so a marker in any public response is a leak.

const WAIT = { timeout: 30_000 };
const DB_PATH = fileURLToPath(new URL("../../../../.verify/sandbox/data/orbit.db", import.meta.url));
// 667 by 375 is a short landscape phone, where the Share panel is taller than the sheet (#347).
const PHONES = [[390, 844], [360, 740], [667, 375]];
const TITLES = { first: "Share demo renamed", final: "Share demo final" };
const OWNER_EMAIL = "verify@orbit.local";
// Owner controls a reader must never see. Content can hold these words, such as the "Open Share demo" card, so names match whole.
const OWNER_CONTROLS = /^(regenerate|edit|edit code|allow once|deny|revoke|stop sharing|share|create link|update link|renew link|copy link|send)$/i;

export default async function share({ page, origin, step, shot, useProvider, signInMember }) {
  const browser = page.context().browser();
  const mock = await startMockMcp({ generic: true });
  const generic = mock.generic;
  const contexts = [];
  const cleanups = [];
  const markers = [...Object.values(SHARE_PRIVATE), OWNER_EMAIL];
  try {
    await useProvider();

    // --- Readers and helpers -------------------------------------------------------------------------

    const settle = (read, predicate, what, timeoutMs = 20_000) => eventually(read, predicate, { timeoutMs, intervalMs: 100, what });
    const fits = (target) => target.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    const leaks = (text) => markers.filter((marker) => text.includes(marker));
    const redact = (text) => text.replace(/\/s\/[A-Za-z0-9_-]{43}/g, "/s/<token>");
    const tokenOf = (url) => new URL(url).pathname.split("/")[2];
    const frameUrl = (url, n = 0) => `${url}/frame/${n}`;
    const db = (write = false) => new Database(DB_PATH, { readonly: !write, fileMustExist: true });
    const rows = (chatId) => {
      const database = db();
      try {
        return database.prepare("SELECT token, title, snapshot, created_at, updated_at, expires_at FROM shares WHERE chat_id = ?").all(chatId);
      } finally {
        database.close();
      }
    };
    const headOf = (chatId) => {
      const database = db();
      try {
        return database.prepare("SELECT head_id FROM chats WHERE id = ?").get(chatId)?.head_id ?? null;
      } finally {
        database.close();
      }
    };
    const json = async (response) => ({ status: response.status(), body: await response.json().catch(() => null) });
    const hydrated = (locator) => locator.evaluate((node) => Object.keys(node).some((key) => key.startsWith("__reactProps")));
    async function clickWhenHydrated(locator, what) {
      await locator.waitFor(WAIT);
      await settle(() => hydrated(locator), Boolean, what, 15_000);
      await locator.click();
    }
    async function pressArtifactButton(panel) {
      // The button can be stable inside the iframe while the opening animation still moves the frame.
      await panel.evaluate((dialog) => Promise.all(dialog.getAnimations().map((animation) => animation.finished)));
      const frame = panel.frameLocator('iframe[title="Artifact preview"]');
      await frame.getByRole("button", { name: "Press me" }).click(WAIT);
      await frame.getByText("Pressed", { exact: true }).waitFor(WAIT);
    }
    async function newContext(options = {}, cookies = []) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
      if (cookies.length) await context.addCookies(cookies);
      contexts.push(context);
      return context;
    }
    const ownerCookies = await page.context().cookies(origin);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    const focused = (target) => target.evaluate(() => {
      const node = document.activeElement;
      return !node || node === document.body ? "" : node.getAttribute("aria-label") || node.textContent?.trim() || node.tagName;
    });
    const linkStatusOf = (dialog) => dialog.locator("[data-link-status]").getAttribute("data-link-status");
    // Closing an artifact gives focus back to its Open button, by keyboard as well as by its Close button.
    async function closeArtifactBy(target, panel, how) {
      if (how === "Escape") await target.keyboard.press("Escape");
      else await panel.getByRole("button", { name: "Close", exact: true }).click();
      await panel.waitFor({ state: "hidden", ...WAIT });
      return settle(() => focused(target), (name) => name === `Open ${SHARE_ARTIFACT_TITLE}`, "focus to return to the artifact's Open button", 5_000).then(() => true, () => false);
    }

    const composer = (target) => target.getByPlaceholder("Ask anything", { exact: true });
    const lastReply = (target) => target.locator('[data-message-role="assistant"]').last();
    async function send(target, prompt) {
      await composer(target).fill(prompt);
      await settle(() => target.getByRole("button", { name: "Send", exact: true }).isEnabled(), Boolean, "Send to enable");
      await composer(target).press("Enter");
    }
    const replyDone = (target) => lastReply(target).getByRole("button", { name: "Regenerate", exact: true }).waitFor(WAIT);

    const shareButton = (target) => target.getByRole("toolbar", { name: "Chat actions" }).getByRole("button", { name: "Share", exact: true });
    const shareDialog = (target) => target.getByRole("dialog", { name: "Share chat" });
    async function openShare(target, revision) {
      const previewed = target.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/share/preview"), WAIT);
      await clickWhenHydrated(shareButton(target), "the Share button to hydrate");
      const dialog = shareDialog(target);
      await dialog.waitFor(WAIT);
      // The dialog zooms in as it opens, so screenshots and their masks wait until it holds still.
      await dialog.evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished)));
      const response = await previewed;
      const preview = await response.json();
      if (revision) await dialog.getByText(`revision ${revision}.`).waitFor(WAIT);
      return { dialog, preview, request: response.request().postDataJSON(), status: response.status() };
    }
    // The dialog's text in the render the click makes, before any request that render sends can answer.
    async function firstOpen(target) {
      await target.evaluate(() => {
        window.__shareFirstRender = new Promise((resolve) => {
          const observer = new MutationObserver(() => {
            const dialog = document.querySelector('[role="dialog"]');
            if (!dialog) return;
            observer.disconnect();
            resolve(dialog.textContent ?? "");
          });
          observer.observe(document.body, { childList: true, subtree: true });
        });
      });
      await clickWhenHydrated(shareButton(target), "the Share button to reopen");
      const text = await target.evaluate(() => window.__shareFirstRender);
      const dialog = shareDialog(target);
      await dialog.waitFor(WAIT);
      await dialog.evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished)));
      return text;
    }
    // Presses Update link and closes the dialog while the PUT is held. `meanwhile` runs while it is closed, then `end`
    // answers the PUT, and Share reopens once the answer has reached the page.
    async function updateEndsWhileClosed(dialog, end, meanwhile = async () => {}) {
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      await page.route("**/api/chats/*/share", async (route) => {
        if (route.request().method() !== "PUT") return route.continue();
        await gate;
        await end(route);
      });
      const put = page.waitForRequest((request) => request.method() === "PUT" && request.url().endsWith("/share"), WAIT);
      await dialog.getByRole("button", { name: "Update link", exact: true }).click();
      const request = await put;
      await dialog.getByRole("button", { name: "Updating link", exact: true }).waitFor(WAIT);
      await closeDialog(page);
      await meanwhile();
      release();
      const response = await request.response();
      await response?.finished();
      await page.unroute("**/api/chats/*/share");
      return { status: response?.status() ?? null, first: await firstOpen(page) };
    }
    // An unsaved expiry makes the first Escape ask instead of close, so a step that wants the dialog gone discards it.
    async function closeDialog(target) {
      await target.keyboard.press("Escape");
      const dialog = shareDialog(target);
      const discard = dialog.getByRole("group", { name: "Unsaved expiry" }).getByRole("button", { name: "Discard", exact: true });
      await settle(async () => {
        if (await dialog.isHidden()) return true;
        if (await discard.isVisible()) await discard.click({ timeout: 2_000 }).catch(() => {});
        return dialog.isHidden();
      }, Boolean, "the Share dialog to close", 30_000);
    }
    async function publishFrom(target, dialog, button, outcome) {
      const put = target.waitForResponse((response) => response.request().method() === "PUT" && response.url().endsWith("/share"), WAIT);
      await dialog.getByRole("button", { name: button, exact: true }).click();
      const response = await put;
      if (outcome) await dialog.getByText(outcome, { exact: true }).waitFor(WAIT);
      return { status: response.status(), body: await response.json().catch(() => null), sent: response.request().postDataJSON() };
    }

    // The public page as one reader sees it, with every request it made and the CSP events it raised.
    async function readPublic(context, url, viewport) {
      const reader = await context.newPage();
      if (viewport) await reader.setViewportSize(viewport);
      const requests = [];
      const violations = [];
      reader.on("request", (request) => requests.push(request.url()));
      reader.on("console", (message) => {
        if (/Content Security Policy|Refused to/i.test(message.text())) violations.push(message.text());
      });
      const response = await reader.goto(url);
      const html = await response.text();
      return { reader, response, html, requests, violations };
    }
    // data-input records the last key or pointer press in this tab. It is input state, so two readers of one page can differ on it.
    const appearanceOf = (target) => target.evaluate(() =>
      Object.fromEntries([...document.documentElement.attributes].filter((attribute) => attribute.name.startsWith("data-") && attribute.name !== "data-input").map((attribute) => [attribute.name, attribute.value])));
    const mainText = (target) => target.locator("main").innerText();
    const nonceOf = (headers) => /'nonce-([^']+)'/.exec(headers["content-security-policy"] ?? "")?.[1] ?? null;
    const frameRequest = (context, url, n = 0) => context.request.get(frameUrl(url, n), { headers: { "sec-fetch-dest": "iframe" } });
    const publicHeaders = (headers) =>
      (headers["cache-control"] ?? "").includes("no-store")
      && headers["x-robots-tag"] === "noindex, nofollow"
      && headers["referrer-policy"] === "no-referrer"
      && headers["x-content-type-options"] === "nosniff";
    const fmtHeaders = (headers) => redact(JSON.stringify({
      status: headers.status, "cache-control": headers["cache-control"], "x-robots-tag": headers["x-robots-tag"], "referrer-policy": headers["referrer-policy"],
    }));

    // --- Setup: owner appearance, an MCP server on Ask, and a three-turn chat -------------------------

    const preferences = await json(await page.request.get(`${origin}/api/preferences`));
    const priorTheme = preferences.body?.theme ?? "system";
    // Light is not the default theme, so a public page that read the owner's preferences would show it.
    await page.request.patch(`${origin}/api/preferences`, { data: { theme: "light" } });
    cleanups.push(() => page.request.patch(`${origin}/api/preferences`, { data: { theme: priorTheme } }));

    const created = await json(await page.request.post(`${origin}/api/mcp/servers`, {
      data: { label: SHARE_PRIVATE.serverLabel, url: generic.urls.bearer, authKind: "bearer", bearerToken: generic.bearer },
    }));
    if (created.status !== 201) throw new Error(`POST /api/mcp/servers answered ${created.status}`);
    const serverId = created.body.id;
    cleanups.push(() => page.request.delete(`${origin}/api/mcp/servers/${serverId}`));
    const candidate = await settle(async () => {
      const tested = await json(await page.request.post(`${origin}/api/mcp/servers/${serverId}/test`));
      return tested.status === 200 ? tested.body : null;
    }, Boolean, "the MCP fixture test to pass", 40_000);
    const approved = await page.request.post(`${origin}/api/mcp/servers/${serverId}/approve`, { data: { candidateHash: candidate.candidateHash, revision: candidate.revision } });
    step("setup: the MCP fixture is approved with echo on Ask", approved.status() === 200, `approve answered ${approved.status()}`);

    const chat = await json(await page.request.post(`${origin}/api/chats`));
    const chatId = chat.body.id;
    await page.goto(`${origin}/c/${chatId}`);
    await settle(() => composer(page).isEnabled(), Boolean, "the chat to hydrate", 15_000);

    const choosing = page.waitForEvent("filechooser");
    await clickWhenHydrated(page.getByRole("button", { name: "Attach files", exact: true }), "Attach files to hydrate");
    await (await choosing).setFiles({ name: SHARE_PRIVATE.fileName, mimeType: "text/plain", buffer: Buffer.from(SHARE_PRIVATE.fileBody) });
    await page.getByText(SHARE_PRIVATE.fileName, { exact: true }).first().waitFor(WAIT);
    await send(page, "[qa:files-echo] Please read the attached packing notes.");
    await replyDone(page);

    await send(page, "[qa:mcp-share] Echo the fixture text.");
    await lastReply(page).getByRole("button", { name: "Allow once", exact: true }).click(WAIT);
    await lastReply(page).getByText("Fixture turn finished.").waitFor(WAIT);
    await replyDone(page);
    step("setup: the MCP call ran once after Allow once", generic.calls.filter((call) => call.name === "echo").length === 1, JSON.stringify(generic.calls.map((call) => call.name)));

    await send(page, "[qa:share-mix] Show the share demo.");
    await lastReply(page).getByText(/revision \d+\./).waitFor(WAIT);
    await replyDone(page);
    // The mock numbers each share-mix reply it serves, so a reused mock starts past 1.
    const rev1 = Number(/revision (\d+)\./.exec(await lastReply(page).innerText())[1]);
    const rev2 = rev1 + 1;
    await lastReply(page).getByRole("button", { name: "Regenerate", exact: true }).click();
    await lastReply(page).getByText(`revision ${rev2}.`).waitFor(WAIT);
    await replyDone(page);
    await lastReply(page).getByRole("button", { name: "Previous", exact: true }).click();
    await lastReply(page).getByText(`revision ${rev1}.`).waitFor(WAIT);
    const history = await json(await page.request.get(`${origin}/api/chats/${chatId}`));
    const internalIds = history.body.messages.map((entry) => entry.message.id);
    markers.push(...internalIds);
    step("setup: the private chat holds the file, MCP approval, reasoning, widget and artifact turns",
      internalIds.length >= 7 && JSON.stringify(history.body).includes(SHARE_PRIVATE.mcpEcho) && JSON.stringify(history.body).includes(SHARE_PRIVATE.reasoning),
      `${internalIds.length} messages`);

    // --- 1. Preview, a changed preview, then publish ------------------------------------------------

    const ownerList = async () => ((await json(await page.request.get(`${origin}/api/shares`))).body?.shares ?? []).filter((entry) => entry.chatId === chatId);
    step("before Create: GET /api/shares has no row for this chat and SQLite has no share row", (await ownerList()).length === 0 && rows(chatId).length === 0);
    const first = await openShare(page, rev1);
    const leafId = first.request.leafId;
    step("Share previews the selected leaf, which is not the chat head", first.status === 200 && typeof leafId === "string" && headOf(chatId) !== leafId,
      `head equals leaf: ${headOf(chatId) === leafId}`);
    const { leftOut, snapshot: firstSnapshot } = first.preview;
    step("the preview counts the omitted file, reasoning and tool details", leftOut.files === 1 && leftOut.reasoning >= 1 && leftOut.toolDetails >= 1, JSON.stringify(leftOut));
    const omitted = (await first.dialog.locator("dt", { hasText: "Left out" }).locator("xpath=following-sibling::dd[1]").innerText()).trim();
    step("the dialog lists the nonzero omissions under Left out", omitted.includes("1 file") && omitted.includes("reasoning") && omitted.includes("tool detail"), omitted);
    step("the dialog says the chat is not shared, who could read a link, and how to undo it",
      await linkStatusOf(first.dialog) === "none"
        && await first.dialog.getByText("Create a link to publish the preview. Anyone with the link can read it without signing in.").isVisible()
        && await first.dialog.getByText("You can stop sharing at any time, here or in Settings.").isVisible());
    const tabbed = [];
    for (let press = 0; press < 4 && !tabbed.includes("Create link"); press++) {
      await page.keyboard.press("Tab");
      tabbed.push(await focused(page));
    }
    step("Tab from the opened dialog reaches Create link before any preview control", tabbed.includes("Create link") && !tabbed.some((name) => name === SHARE_WIDGET.button || name.startsWith("Open ")), tabbed.join(" > "));
    step("the preview shows one File not shared chip and a Remote tool chip",
      (await first.dialog.getByText("File not shared", { exact: true }).count()) === 1 && (await first.dialog.getByText("Remote tool", { exact: true }).count()) >= 1);
    step("the preview JSON, dialog text and HTML hold no private marker",
      leaks(JSON.stringify(first.preview)).length === 0 && leaks(await first.dialog.innerHTML()).length === 0, leaks(JSON.stringify(first.preview) + await first.dialog.innerHTML()).join(", "));
    step("before Create there is no link to copy or stop sharing",
      (await first.dialog.getByRole("button", { name: "Copy link", exact: true }).count()) === 0 && (await first.dialog.getByRole("button", { name: "Stop sharing", exact: true }).count()) === 0);
    await first.dialog.getByRole("button", { name: SHARE_WIDGET.button, exact: true }).click();
    step("the preview widget button shows its local note", await first.dialog.getByText(SHARE_WIDGET.note).isVisible());
    await shot("preview");
    await first.dialog.getByRole("button", { name: `Open ${SHARE_ARTIFACT_TITLE}`, exact: true }).click();
    const previewArtifact = page.getByRole("dialog", { name: SHARE_ARTIFACT_TITLE });
    await previewArtifact.waitFor(WAIT);
    await pressArtifactButton(previewArtifact);
    step("the unpublished preview runs the reviewed artifact locally", (await previewArtifact.locator("iframe[srcdoc]").count()) === 1);
    await shot("preview-artifact");
    step("closing the preview artifact returns focus to its Open button, and the Share dialog stays open",
      await closeArtifactBy(page, previewArtifact, "Close") && await first.dialog.isVisible());

    const secondTab = await page.context().newPage();
    const renamed = await secondTab.request.patch(`${origin}/api/chats/${chatId}`, { data: { title: TITLES.first } });
    step("a second tab renames the chat while the preview is open", renamed.status() === 200);
    const refreshed = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/share/preview"), WAIT);
    const stale = await publishFrom(page, first.dialog, "Create link");
    await first.dialog.getByText("The chat changed. Check the new preview, then try again.", { exact: true }).waitFor(WAIT);
    const second = await (await refreshed).json();
    await first.dialog.getByRole("button", { name: "Create link", exact: true }).waitFor(WAIT);
    step("a stale Create answers 409, refreshes the preview and writes no row",
      stale.status === 409 && stale.sent.previewHash === first.preview.previewHash && second.snapshot.title === TITLES.first
        && second.previewHash !== first.preview.previewHash && rows(chatId).length === 0,
      `status ${stale.status}, rows ${rows(chatId).length}`);
    await shot("preview-changed");
    const published = await publishFrom(page, first.dialog, "Create link", "Link created. Copy it to share.");
    const url = published.body.share.url;
    const [row] = rows(chatId);
    const stored = row?.snapshot ?? "";
    step("the second explicit Create publishes the refreshed preview's hash", published.status === 200 && published.sent.previewHash === second.previewHash && published.sent.expiry === "never");
    step("SQLite stores the reviewed snapshot bytes, and their SHA-256 is the preview hash",
      stored === JSON.stringify(second.snapshot) && createHash("sha256").update(stored, "utf8").digest("hex") === second.previewHash && row.expires_at === null);
    step("the stored snapshot holds no private marker", leaks(stored).length === 0, leaks(stored).join(", "));
    step("the share URL is absolute with a 43-character token", url.startsWith(`${origin}/s/`) && /^[A-Za-z0-9_-]{43}$/.test(tokenOf(url)) && row.token === tokenOf(url));
    step("Copy link and Stop sharing appear only after publishing, and the link reads as showing the preview",
      await first.dialog.getByRole("button", { name: "Copy link", exact: true }).isVisible() && await first.dialog.getByRole("button", { name: "Stop sharing", exact: true }).isVisible()
        && await linkStatusOf(first.dialog) === "current");
    step("after Create, focus moves to Copy link, the next step", await settle(() => focused(page), (name) => name === "Copy link", "focus on Copy link", 5_000).then(() => true, () => false));
    await page.keyboard.press("Enter");
    const copiedUrl = await settle(() => page.evaluate(() => navigator.clipboard.readText()), (text) => text.length > 0, "the clipboard to hold the link", 5_000).catch(() => "");
    step("Copy link puts the link on the clipboard", copiedUrl === url, redact(copiedUrl));
    await shot("published");
    const listed = await ownerList();
    step("GET /api/shares lists this chat's one row", listed.length === 1 && listed[0].url === url && listed[0].title === TITLES.first);
    await closeDialog(page);

    // --- 2. Readers: signed out, owner, member --------------------------------------------------------

    const anon = await newContext();
    const out = await readPublic(anon, url);
    const outHeaders = { status: out.response.status(), ...out.response.headers() };
    const outCsp = outHeaders["content-security-policy"] ?? "";
    step("signed out, the share page answers 200 with the public privacy headers", outHeaders.status === 200 && publicHeaders(outHeaders), fmtHeaders(outHeaders));
    step("the page CSP has a nonce, strict-dynamic and a frame-src scoped to this share",
      /script-src 'self' 'nonce-[^']+' 'strict-dynamic'/.test(outCsp) && outCsp.includes(`frame-src ${url}/frame/`) && outCsp.includes("frame-ancestors 'none'"), redact(outCsp));
    step("the page sets no cookie", outHeaders["set-cookie"] === undefined);
    step("the page HTML and hydration payload hold no private marker, internal ID or account email", leaks(out.html).length === 0, leaks(out.html).length + " leak(s)");
    await out.reader.getByRole("heading", { level: 1, name: TITLES.first }).waitFor(WAIT);
    await out.reader.getByText(`revision ${rev1}.`).waitFor(WAIT);
    const outText = await mainText(out.reader);
    const roles = await out.reader.locator("[data-message-role]").evaluateAll((items) => items.map((item) => item.dataset.messageRole));
    step("the public thread has the preview's messages in order",
      JSON.stringify(roles) === JSON.stringify(second.snapshot.messages.map((message) => message.role)), `${roles.join(",")}`);
    step("the public page shows the same file and tool chips as the preview",
      (await out.reader.getByText("File not shared", { exact: true }).count()) === 1 && (await out.reader.getByText("Remote tool", { exact: true }).count()) >= 1);
    const imageLink = out.reader.getByRole("link", { name: "Share diagram", exact: true });
    step("a Markdown image is a link and starts no fetch",
      (await imageLink.getAttribute("href")) === SHARE_IMAGE_URL && (await out.reader.locator("img[src*='example.invalid']").count()) === 0
        && !out.requests.some((request) => request.includes("example.invalid")));
    await clickWhenHydrated(out.reader.getByRole("button", { name: SHARE_WIDGET.button, exact: true }), "the public widget to hydrate");
    step("the public widget button shows its local note after hydration", await out.reader.getByText(SHARE_WIDGET.note).isVisible());
    step("the public page has no textbox, composer, or owner controls",
      (await out.reader.getByRole("textbox").count()) === 0
        && (await out.reader.getByRole("button", { name: OWNER_CONTROLS }).count()) === 0
        && (await out.reader.getByRole("link", { name: /settings|sign in/i }).count()) === 0);
    await out.reader.getByRole("button", { name: `Open ${SHARE_ARTIFACT_TITLE}`, exact: true }).click();
    const publicPanel = out.reader.getByRole("dialog", { name: SHARE_ARTIFACT_TITLE });
    await publicPanel.waitFor(WAIT);
    step("the public artifact loads its frame URL in a sandbox",
      (await publicPanel.locator("iframe").getAttribute("src")) === `/s/${tokenOf(url)}/frame/0` && (await publicPanel.locator("iframe").getAttribute("sandbox")) === "allow-scripts");
    await pressArtifactButton(publicPanel);
    step("the public artifact runs and its button works", true);
    step("Escape closes the public artifact and returns focus to its Open button", await closeArtifactBy(out.reader, publicPanel, "Escape"));
    await out.reader.getByRole("button", { name: `Open ${SHARE_ARTIFACT_TITLE}`, exact: true }).click();
    await publicPanel.waitFor(WAIT);
    const frame = await settle(() => out.reader.frames().find((candidate) => candidate.url().includes("/frame/0")), Boolean, "the public frame");
    const isolation = await frame.evaluate(() => {
      const attempt = (read) => {
        try {
          return { value: String(read()) };
        } catch (error) {
          return { blocked: error.name };
        }
      };
      return { cookie: attempt(() => document.cookie), storage: attempt(() => localStorage.length), parent: attempt(() => parent.document.title), origin: String(self.origin) };
    });
    step("inside the frame, cookies, storage and the parent DOM are unreachable",
      (isolation.cookie.blocked || isolation.cookie.value === "") && isolation.storage.blocked && isolation.parent.blocked && isolation.origin === "null", JSON.stringify(isolation));
    await shot("public-artifact-desktop", out.reader);
    await publicPanel.getByRole("button", { name: "Close", exact: true }).click();
    await shot("public-desktop", out.reader, { fullPage: true });
    step("signed out, the public page sends no /api request", !out.requests.some((request) => new URL(request).pathname.startsWith("/api/")), out.requests.filter((request) => request.includes("/api/")).join(" "));
    step("hydration raised no CSP violation", out.violations.length === 0, redact(out.violations.join(" | ")));

    const framed = await frameRequest(anon, url);
    const frameHeaders = framed.headers();
    const frameHtml = await framed.text();
    step("the frame answers 200 HTML with the sandbox CSP and privacy headers",
      framed.status() === 200 && frameHeaders["content-type"] === "text/html; charset=utf-8" && publicHeaders(frameHeaders)
        && frameHeaders["content-security-policy"].includes("sandbox allow-scripts") && frameHeaders["content-security-policy"].includes("frame-ancestors 'self'")
        && frameHeaders["content-security-policy"].includes("connect-src 'none'"), fmtHeaders({ status: framed.status(), ...frameHeaders }));
    step("the frame HTML is the published artifact and holds no private marker", frameHtml.includes(`Revision ${rev1}`) && leaks(frameHtml).length === 0);
    const direct = await anon.newPage();
    const directResponse = await direct.goto(frameUrl(url));
    step("a direct navigation to the frame answers 404", directResponse.status() === 404);
    await direct.close();
    const again = await anon.request.get(url);
    step("each page request gets a fresh nonce", nonceOf(again.headers()) !== null && nonceOf(again.headers()) !== nonceOf(outHeaders));
    const miss = await anon.request.get(`${origin}/s/${randomBytes(32).toString("base64url")}`);
    step("an unknown token answers 404 with no-store and noindex", miss.status() === 404 && publicHeaders(miss.headers()), fmtHeaders({ status: miss.status(), ...miss.headers() }));
    const signedOutSettings = await anon.request.get(`${origin}/settings`, { maxRedirects: 0 });
    step("signed out, /settings still redirects to /login", signedOutSettings.status() === 307 && new URL(signedOutSettings.headers().location, origin).pathname === "/login");
    step("signed out, GET /api/shares answers 401", (await anon.request.get(`${origin}/api/shares`)).status() === 401);
    const anonAppearance = await appearanceOf(out.reader);

    const ownerReader = await readPublic(page.context(), url);
    step("the owner sees the same public content with no session refresh cookie",
      ownerReader.response.status() === 200 && ownerReader.response.headers()["set-cookie"] === undefined && (await mainText(ownerReader.reader)) === outText);
    const ownerAppearance = await appearanceOf(ownerReader.reader);
    await ownerReader.reader.goto(`${origin}/c/${chatId}`);
    const privateAppearance = await appearanceOf(ownerReader.reader);
    step("the owner's light theme applies in the app but the public page uses the default appearance",
      privateAppearance["data-theme"] === "light" && JSON.stringify(ownerAppearance) === JSON.stringify(anonAppearance) && ownerAppearance["data-theme"] !== "light",
      JSON.stringify({ ownerAppearance, anonAppearance, privateTheme: privateAppearance["data-theme"] }));
    await ownerReader.reader.close();

    const member = await signInMember();
    contexts.push(member);
    const memberReader = await readPublic(member, url);
    step("a second account sees the same public content and appearance",
      memberReader.response.status() === 200 && (await mainText(memberReader.reader)) === outText && JSON.stringify(await appearanceOf(memberReader.reader)) === JSON.stringify(anonAppearance));
    const memberApi = {
      list: await json(await member.request.get(`${origin}/api/shares`)),
      preview: (await member.request.post(`${origin}/api/chats/${chatId}/share/preview`, { data: { leafId } })).status(),
      put: (await member.request.put(`${origin}/api/chats/${chatId}/share`, { data: { leafId, expiry: "never", previewHash: second.previewHash } })).status(),
      remove: (await member.request.delete(`${origin}/api/chats/${chatId}/share`)).status(),
    };
    step("the second account lists no shares and gets 404 for the owner's preview, publish and revoke",
      JSON.stringify(memberApi.list.body) === '{"shares":[]}' && memberApi.preview === 404 && memberApi.put === 404 && memberApi.remove === 404, JSON.stringify({ ...memberApi, list: memberApi.list.body }));
    await memberReader.reader.goto(`${origin}/settings`);
    await memberReader.reader.getByText("No shared links", { exact: true }).waitFor(WAIT);
    step("the second account's Settings shows no shared links", true);
    step("the owner's row still exists after the second account's attempts", rows(chatId).length === 1 && rows(chatId)[0].token === tokenOf(url));
    const crossSite = await page.request.put(`${origin}/api/chats/${chatId}/share`, {
      headers: { origin: "https://elsewhere.example" }, data: { leafId, expiry: "never", previewHash: second.previewHash },
    });
    step("a cross-site PUT with the owner's session answers 403", crossSite.status() === 403);

    // --- 3. Phones ------------------------------------------------------------------------------------

    for (const [width, height] of PHONES) {
      const viewport = { width, height };
      const phone = await newContext({ viewport, isMobile: true, hasTouch: true }, ownerCookies);
      const ownerPhone = await phone.newPage();
      await ownerPhone.goto(`${origin}/tools`);
      await ownerPhone.goto(`${origin}/c/${chatId}`);
      await settle(() => composer(ownerPhone).isEnabled(), Boolean, "the phone chat to hydrate", 15_000);
      const sheet = await openShare(ownerPhone);
      await sheet.dialog.getByRole("button", { name: "Update link", exact: true }).waitFor(WAIT);
      // The sheet slides up as it opens, so the controls are measured once its bottom edge meets the screen's.
      await settle(() => sheet.dialog.boundingBox(), (box) => box !== null && Math.abs(box.y + box.height - height) <= 1, "the Share sheet to finish opening", 5_000);
      // A control is reachable when it scrolls fully onto the screen and a tap at its center lands on it.
      const reachable = async (scope, name) => {
        const button = scope.getByRole("button", { name, exact: true });
        await button.scrollIntoViewIfNeeded();
        return button.evaluate((node) => {
          const box = node.getBoundingClientRect();
          const inside = box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth;
          return inside && node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        });
      };
      const controls = { update: await reachable(sheet.dialog, "Update link"), copy: await reachable(sheet.dialog, "Copy link"), stop: await reachable(sheet.dialog, "Stop sharing") };
      step(`${width}x${height}: the Share sheet can bring Update, Copy and Stop sharing on screen with no sideways scroll`,
        await fits(ownerPhone) && controls.update && controls.copy && controls.stop, JSON.stringify(controls));
      const previewButton = await sheet.dialog.getByRole("button", { name: SHARE_WIDGET.button, exact: true }).boundingBox();
      step(`${width}x${height}: the preview widget button is at least 44px tall`, previewButton !== null && previewButton.height >= 44, JSON.stringify(previewButton));
      await shot(`sheet-${width}`, ownerPhone);
      const previewOpen = sheet.dialog.getByRole("button", { name: `Open ${SHARE_ARTIFACT_TITLE}`, exact: true });
      const previewPanel = ownerPhone.getByRole("dialog", { name: SHARE_ARTIFACT_TITLE });
      const previewState = async () => ({
        path: new URL(ownerPhone.url()).pathname,
        artifact: await previewPanel.isVisible(),
        share: await sheet.dialog.isVisible(),
      });
      await clickWhenHydrated(previewOpen, "the phone preview artifact card to hydrate");
      await previewPanel.waitFor(WAIT);
      await ownerPhone.goBack();
      const previewBack = await settle(previewState, (state) => !state.artifact || state.path !== `/c/${chatId}`, "Back to close the preview artifact", 5_000).catch(previewState);
      step(`${width}x${height}: Back closes the preview artifact and keeps the Share sheet open in the chat`,
        previewBack.path === `/c/${chatId}` && !previewBack.artifact && previewBack.share, JSON.stringify(previewBack));
      if (previewBack.share) {
        await previewOpen.click();
        await previewPanel.waitFor(WAIT);
        step(`${width}x${height}: Close on the preview artifact returns focus to its Open button`, await closeArtifactBy(ownerPhone, previewPanel, "Close"));
        const previewClosed = await previewState();
        step(`${width}x${height}: the Share sheet stays open in the chat after the preview artifact closes`,
          previewClosed.path === `/c/${chatId}` && !previewClosed.artifact && previewClosed.share, JSON.stringify(previewClosed));
      }
      if (controls.stop) {
        await sheet.dialog.getByRole("button", { name: "Stop sharing", exact: true }).tap();
        const ask = sheet.dialog.getByRole("group", { name: "Stop sharing" });
        await ask.waitFor(WAIT);
        const question = { cancel: await reachable(ask, "Cancel"), stop: await reachable(ask, "Stop sharing") };
        step(`${width}x${height}: the Stop sharing question can bring Cancel and Stop sharing on screen`, question.cancel && question.stop, JSON.stringify(question));
        await shot(`sheet-stop-${width}`, ownerPhone);
        await ask.getByRole("button", { name: "Cancel", exact: true }).tap();
      }
      await sheet.dialog.getByRole("combobox", { name: "Expires" }).click();
      await ownerPhone.getByRole("option", { name: "7 days", exact: true }).click();
      await ownerPhone.getByRole("listbox").waitFor({ state: "hidden", ...WAIT });
      const outside = { x: width / 2, y: (await sheet.dialog.boundingBox()).y / 2 };
      await ownerPhone.touchscreen.tap(outside.x, outside.y);
      await sheet.dialog.getByRole("group", { name: "Unsaved expiry" }).waitFor(WAIT);
      const answers = { keep: await reachable(sheet.dialog, "Keep editing"), discard: await reachable(sheet.dialog, "Discard") };
      step(`${width}x${height}: a tap outside with an unsaved expiry asks in the sheet, with Keep editing and Discard on screen`,
        answers.keep && answers.discard, JSON.stringify(answers));
      await shot(`sheet-ask-${width}`, ownerPhone);
      await ownerPhone.touchscreen.tap(outside.x, outside.y);
      step(`${width}x${height}: a second tap outside closes the sheet and saves nothing`,
        await sheet.dialog.waitFor({ state: "hidden", timeout: 5_000 }).then(() => true, () => false) && rows(chatId)[0].expires_at === null);
      await phone.close();

      const reader = await readPublic(anon, url, viewport);
      await reader.reader.getByRole("heading", { level: 1, name: TITLES.first }).waitFor(WAIT);
      step(`${width}x${height}: the public page has no sideways scroll`, await fits(reader.reader));
      // The reader above resizes a mouse context, so a touch reader measures the coarse-pointer size.
      const touchReader = await newContext({ viewport, isMobile: true, hasTouch: true });
      const touchPage = await readPublic(touchReader, url);
      const publicButton = await touchPage.reader.getByRole("button", { name: SHARE_WIDGET.button, exact: true }).boundingBox();
      step(`${width}x${height}: the public widget button is at least 44px tall on touch`, publicButton !== null && publicButton.height >= 44, JSON.stringify(publicButton));
      await touchReader.close();
      await shot(`public-${width}`, reader.reader, { fullPage: true });
      await clickWhenHydrated(reader.reader.getByRole("button", { name: `Open ${SHARE_ARTIFACT_TITLE}`, exact: true }), "the phone artifact card to hydrate");
      const panel = reader.reader.getByRole("dialog", { name: SHARE_ARTIFACT_TITLE });
      await panel.waitFor(WAIT);
      // The panel zooms in as it opens, so its box is read once the animation ends.
      const box = await settle(() => panel.boundingBox(), (value) => value !== null && value.width >= width - 1 && value.height >= height - 1, "the phone artifact panel to fill the screen", 5_000).catch(() => panel.boundingBox());
      await pressArtifactButton(panel);
      step(`${width}x${height}: the public artifact opens full screen and runs`,
        box !== null && box.width >= width - 1 && box.height >= height - 1 && await fits(reader.reader), JSON.stringify(box));
      await shot(`public-artifact-${width}`, reader.reader);

      const sharePath = new URL(url).pathname;
      const readerOpen = reader.reader.getByRole("button", { name: `Open ${SHARE_ARTIFACT_TITLE}`, exact: true });
      const readerState = async () => ({ path: redact(new URL(reader.reader.url()).pathname), open: await panel.isVisible() });
      const readerSettled = (predicate, what) => settle(readerState, predicate, what, 5_000).catch(readerState);
      await reader.reader.goto(`${origin}/login`);
      await reader.reader.goto(url);
      await clickWhenHydrated(readerOpen, "the phone artifact card to hydrate after a page before it");
      await panel.waitFor(WAIT);
      await reader.reader.goBack();
      const readerBack = await readerSettled((state) => !state.open || state.path !== redact(sharePath), "Back to close the public artifact or leave the page");
      step(`${width}x${height}: Back closes the public artifact and stays on the shared page`, readerBack.path === redact(sharePath) && !readerBack.open, JSON.stringify(readerBack));
      await shot(`public-back-${width}`, reader.reader);
      await reader.reader.goForward();
      const readerForward = await readerSettled((state) => state.open, "Forward to open the public artifact again");
      step(`${width}x${height}: Forward opens the public artifact again`, readerForward.path === redact(sharePath) && readerForward.open, JSON.stringify(readerForward));
      if (readerForward.open) step(`${width}x${height}: Close after Forward returns focus to the Open button`, await closeArtifactBy(reader.reader, panel, "Close"));
      await reader.reader.goBack();
      const readerLeft = await readerSettled((state) => state.path !== redact(sharePath), "Back to leave the shared page");
      step(`${width}x${height}: after Close, one Back leaves the shared page for the page before it`, readerLeft.path === "/login", JSON.stringify(readerLeft));
      await reader.reader.goForward();
      await clickWhenHydrated(readerOpen, "the phone artifact card to hydrate before a reload");
      await panel.waitFor(WAIT);
      await reader.reader.reload();
      const readerReloaded = await readerSettled((state) => state.open, "the public artifact to open again after a reload");
      await reader.reader.goBack();
      const readerReloadBack = await readerSettled((state) => !state.open || state.path !== redact(sharePath), "Back to close the public artifact after a reload");
      step(`${width}x${height}: a reload keeps the public artifact open, and Back then closes it on the shared page`,
        readerReloaded.open && readerReloadBack.path === redact(sharePath) && !readerReloadBack.open, JSON.stringify({ readerReloaded, readerReloadBack }));
      await reader.reader.close();
    }

    // --- 4. Same URL: stale update, update with expiry, reload ----------------------------------------

    await page.bringToFront();
    await page.goto(`${origin}/c/${chatId}`);
    await settle(() => composer(page).isEnabled(), Boolean, "the chat to hydrate", 15_000);
    await lastReply(page).getByText(`revision ${rev2}.`).waitFor(WAIT);
    const update = await openShare(page, rev2);
    await update.dialog.getByRole("button", { name: "Update link", exact: true }).waitFor(WAIT);
    step("with another branch on screen, the dialog says the link still shows the older version",
      await linkStatusOf(update.dialog) === "outdated" && await update.dialog.getByText(/^The link still shows the version from .+\. Update it to publish the preview\.$/).isVisible());
    await shot("outdated");
    const before = await readPublic(anon, url);
    step("while the owner previews another branch, the published copy is unchanged",
      before.response.status() === 200 && before.html.includes(`revision ${rev1}.`) && !before.html.includes(`revision ${rev2}.`));
    await before.reader.close();
    await secondTab.request.patch(`${origin}/api/chats/${chatId}`, { data: { title: TITLES.final } });
    const staleRefresh = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/share/preview"), WAIT);
    const staleUpdate = await publishFrom(page, update.dialog, "Update link");
    await update.dialog.getByText("The chat changed. Check the new preview, then try again.", { exact: true }).waitFor(WAIT);
    step("after a stale Update, focus comes back to Update link once the new preview loads",
      await settle(() => focused(page), (name) => name === "Update link", "focus on Update link", 5_000).then(() => true, () => false));
    const fresh = await (await staleRefresh).json();
    // Cancel must restore its opener even though this changed preview is still current in the dialog.
    await update.dialog.getByRole("button", { name: "Stop sharing", exact: true }).click();
    const staleStop = update.dialog.getByRole("group", { name: "Stop sharing" });
    await staleStop.getByRole("button", { name: "Cancel", exact: true }).click();
    step("canceling Stop sharing after a stale Update gives focus back to Stop sharing",
      await settle(() => focused(page), (name) => name === "Stop sharing", "focus on Stop sharing after the conflict", 5_000).then(() => true, () => false));
    const keptRow = rows(chatId)[0];
    step("a stale Update answers 409 and keeps the old copy, URL and expiry",
      staleUpdate.status === 409 && keptRow.snapshot === stored && keptRow.token === tokenOf(url) && keptRow.expires_at === null);
    await update.dialog.getByRole("combobox", { name: "Expires" }).click();
    await page.getByRole("option", { name: "1 day", exact: true }).click();
    const expiryOf = (dialog) => dialog.getByRole("combobox", { name: "Expires" }).textContent();
    const NOT_PUBLISHED = "Could not publish the link";
    // A first render that still shows "Updating link" opened before the answer landed. The answer then shows in the open
    // dialog, and the next try presses Update link again.
    const reopened = await settle(async () => {
      const result = await updateEndsWhileClosed(update.dialog, (route) => route.abort("failed"));
      if (result.first.includes("Updating link")) await update.dialog.getByText(NOT_PUBLISHED, { exact: true }).waitFor(WAIT);
      return result.first;
    }, (first) => !first.includes("Updating link"), "a Share open after the failed update landed");
    step("an Update link that fails after the dialog closed shows the failure when Share reopens",
      reopened.includes(NOT_PUBLISHED), JSON.stringify({ failure: reopened.includes(NOT_PUBLISHED), checking: reopened.includes("Checking link") }));
    step("the reopened dialog keeps the 1 day pick and offers Update link again",
      await expiryOf(update.dialog) === "1 day" && await update.dialog.getByRole("button", { name: "Update link", exact: true }).isVisible());
    await shot("update-failed-while-closed");
    await closeDialog(page);
    const afterFailure = await openShare(page, rev2);
    await afterFailure.dialog.getByRole("button", { name: "Update link", exact: true }).waitFor(WAIT);
    step("once the failure has been on screen, the next open starts fresh",
      !(await afterFailure.dialog.getByText(NOT_PUBLISHED, { exact: true }).isVisible()) && await expiryOf(afterFailure.dialog) === "Never");
    await afterFailure.dialog.getByRole("combobox", { name: "Expires" }).click();
    await page.getByRole("option", { name: "1 day", exact: true }).click();
    // The PUT is held until the dialog has been closed and reopened, so the check needs no timer.
    let release;
    let puts = 0;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route("**/api/chats/*/share", async (route) => {
      if (route.request().method() === "PUT") {
        puts += 1;
        await held;
      }
      await route.continue();
    });
    const pendingUpdate = publishFrom(page, update.dialog, "Update link", "Link updated. It now shows the preview.");
    await update.dialog.getByRole("button", { name: "Updating link", exact: true }).waitFor(WAIT);
    await page.keyboard.press("Escape");
    await update.dialog.waitFor({ state: "hidden", ...WAIT });
    await clickWhenHydrated(shareButton(page), "the Share button to reopen");
    await update.dialog.getByRole("button", { name: "Updating link", exact: true }).waitFor(WAIT);
    step("closing the dialog while an update is sending keeps it sending, and reopening shows that update", puts === 1);
    await page.setViewportSize({ width: 390, height: 844 });
    await update.dialog.getByRole("button", { name: "Updating link", exact: true }).waitFor(WAIT);
    step("switching to the phone sheet mid-update keeps the same update on screen", await shareDialog(page).count() === 1);
    await page.setViewportSize({ width: 1280, height: 800 });
    await update.dialog.getByRole("button", { name: "Updating link", exact: true }).waitFor(WAIT);
    release();
    const updated = await pendingUpdate;
    step("the reopened dialog sent no second update", puts === 1, `${puts} PUT requests`);
    await page.unroute("**/api/chats/*/share");
    const updatedRow = rows(chatId)[0];
    const day = 86_400_000;
    step("the explicit Update replaces the copy at the same URL with a one-day expiry",
      updated.status === 200 && updated.body.share.url === url && updated.sent.previewHash === fresh.previewHash && updated.sent.expiry === "1d"
        && updatedRow.token === tokenOf(url) && updatedRow.created_at === row.created_at
        && Math.abs(updatedRow.expires_at - (updatedRow.updated_at + day)) <= 1 && updatedRow.snapshot === JSON.stringify(fresh.snapshot),
      JSON.stringify({ status: updated.status, expiry: updated.sent.expiry, delta: updatedRow.expires_at - updatedRow.updated_at }));
    await shot("updated");
    const writes = [];
    const onWrite = (request) => { if (request.method() !== "GET" && request.url().endsWith("/share")) writes.push(request.method()); };
    page.on("request", onWrite);
    const expiresOf = (dialog) => dialog.getByRole("combobox", { name: "Expires" });
    async function pickExpiry(dialog, label) {
      await expiresOf(dialog).click();
      await page.getByRole("option", { name: label, exact: true }).click();
      await page.getByRole("listbox").waitFor({ state: "hidden", ...WAIT });
    }
    const unchanged = () => writes.length === 0 && rows(chatId)[0].expires_at === updatedRow.expires_at && rows(chatId)[0].updated_at === updatedRow.updated_at;
    await pickExpiry(update.dialog, "7 days");
    step("a new expiry reads as not saved, says when the link still ends, and drops the Link updated line",
      await linkStatusOf(update.dialog) === "unsaved"
        && await update.dialog.getByText(/^The link still ends on .+\. Update it to save the new expiry\.$/).isVisible()
        && await update.dialog.getByText(/^Link updated/).count() === 0,
      (await update.dialog.locator('section[aria-label="Link"]').innerText()).replace(/https?:\S+/g, "<link>").replace(/\s*\n\s*/g, " | "));
    await shot("expiry-unsaved");
    const unsaved = update.dialog.getByRole("group", { name: "Unsaved expiry" });
    await page.keyboard.press("Escape");
    step("Escape with an unsaved expiry keeps the dialog open and asks, with focus on Keep editing",
      await unsaved.waitFor({ timeout: 5_000 }).then(() => true, () => false)
        && await settle(() => focused(page), (name) => name === "Keep editing", "focus on Keep editing", 5_000).then(() => true, () => false));
    await shot("expiry-ask");
    await unsaved.getByRole("button", { name: "Keep editing", exact: true }).click();
    step("Keep editing ends the question, keeps the pick, and gives focus back to a working Update link",
      await unsaved.count() === 0 && (await expiresOf(update.dialog).innerText()).trim() === "7 days"
        && await update.dialog.getByRole("button", { name: "Update link", exact: true }).getAttribute("aria-disabled") === null
        && await settle(() => focused(page), (name) => name === "Update link", "focus on Update link", 5_000).then(() => true, () => false));
    await update.dialog.getByRole("button", { name: "Close", exact: true }).click();
    await unsaved.waitFor(WAIT);
    const closeAsked = await settle(() => focused(page), (name) => name === "Keep editing", "focus on Keep editing", 5_000).then(() => true, () => false);
    await unsaved.getByRole("button", { name: "Discard", exact: true }).click();
    await update.dialog.waitFor({ state: "hidden", ...WAIT });
    step("the Close button asks too and moves focus to Keep editing, and Discard closes with no request and the one-day expiry kept",
      closeAsked && unchanged(), writes.join(" "));
    const afterDiscard = await openShare(page);
    step("reopening after Discard shows the saved 1 day and its end date",
      (await expiresOf(afterDiscard.dialog).innerText()).trim() === "1 day" && await afterDiscard.dialog.getByText(/^Ends /).isVisible());
    await pickExpiry(afterDiscard.dialog, "30 days");
    await page.keyboard.press("Escape");
    await unsaved.waitFor(WAIT);
    await page.keyboard.press("Escape");
    step("a second Escape while it asks closes without a request, so the question never traps the owner",
      await afterDiscard.dialog.waitFor({ state: "hidden", timeout: 5_000 }).then(() => true, () => false) && unchanged(), writes.join(" "));
    page.off("request", onWrite);
    await openShare(page);
    await update.dialog.getByRole("combobox", { name: "Expires" }).click();
    await page.getByRole("option", { name: "7 days", exact: true }).click();
    const CHANGED = "The chat changed. Check the new preview, then try again.";
    // Previews wait at this gate, so the dialog can close while the refused update's new preview still loads.
    let openPreviewGate = () => {};
    let previewGate = Promise.resolve();
    const closePreviewGate = () => { previewGate = new Promise((resolve) => { openPreviewGate = resolve; }); };
    await page.route("**/share/preview", async (route) => {
      await previewGate;
      // A reopen sends a newer preview and the page aborts the held one, which leaves nothing to continue.
      await route.continue().catch((error) => { if (!/already handled/.test(error.message)) throw error; });
    });
    let edits = 0;
    const refused = await settle(async () => {
      edits += 1;
      closePreviewGate();
      const result = await updateEndsWhileClosed(update.dialog, (route) => route.continue(),
        () => secondTab.request.patch(`${origin}/api/chats/${chatId}`, { data: { title: `${TITLES.final} edit ${edits}` } }));
      if (result.first.includes("Updating link")) {
        openPreviewGate();
        await update.dialog.getByText(CHANGED, { exact: true }).waitFor(WAIT);
      }
      return result;
    }, ({ first }) => !first.includes("Updating link"), "a Share open after the refused update landed");
    await closeDialog(page);
    const whileLoading = await firstOpen(page);
    openPreviewGate();
    await page.unroute("**/share/preview");
    const changedShown = await update.dialog.getByText(CHANGED, { exact: true }).waitFor(WAIT).then(() => true, () => false);
    step("closing Share while the refused update's new preview loads keeps the refusal for the next open",
      !whileLoading.includes("Checking link") && changedShown, JSON.stringify({ checking: whileLoading.includes("Checking link"), changed: changedShown }));
    step("an Update link refused with 409 after the dialog closed says the chat changed when Share reopens",
      refused.status === 409 && !refused.first.includes("Checking link") && changedShown,
      JSON.stringify({ status: refused.status, checking: refused.first.includes("Checking link"), changed: changedShown }));
    step("the dialog reopened after the 409 keeps the 7 days pick and offers Update link for the new preview",
      await expiryOf(update.dialog) === "7 days" && await update.dialog.getByRole("button", { name: "Update link", exact: true }).isVisible());
    const restored = await secondTab.request.patch(`${origin}/api/chats/${chatId}`, { data: { title: TITLES.final } });
    if (!restored.ok()) throw new Error(`restoring the chat title answered ${restored.status()}`);
    await closeDialog(page);
    await page.route("**/share/preview", (route) => route.fulfill({ status: 413, contentType: "application/json", body: JSON.stringify({ error: "Share snapshot is too large." }) }));
    const tooLarge = await openShare(page);
    await tooLarge.dialog.getByText("This branch is too large to share. The limit is 5 MB.", { exact: true }).waitFor(WAIT);
    // The error text can show before the live link's controls and status render beside it, so wait for them.
    const failedPreview = async () => ({
      copy: await tooLarge.dialog.getByRole("button", { name: "Copy link", exact: true }).isVisible(),
      stop: await tooLarge.dialog.getByRole("button", { name: "Stop sharing", exact: true }).isVisible(),
      status: (await tooLarge.dialog.locator("[data-link-status]").count()) ? await linkStatusOf(tooLarge.dialog) : null,
    });
    const failedPreviewSeen = await settle(failedPreview, (seen) => seen.copy && seen.stop && seen.status === "live", "the failed preview's Copy link, Stop sharing and live status").catch(() => failedPreview());
    step("a preview that fails still offers Copy link and Stop sharing for the live link",
      failedPreviewSeen.copy && failedPreviewSeen.stop && failedPreviewSeen.status === "live", JSON.stringify(failedPreviewSeen));
    await shot("preview-failed");
    await page.unroute("**/share/preview");
    await closeDialog(page);
    const after = await readPublic(anon, url);
    await after.reader.getByRole("heading", { level: 1, name: TITLES.final }).waitFor(WAIT);
    const afterFrame = await (await frameRequest(anon, url)).text();
    step("reloading the same URL shows the updated text, title and frame",
      after.html.includes(`revision ${rev2}.`) && !after.html.includes(`revision ${rev1}.`) && afterFrame.includes(`Revision ${rev2}`) && leaks(after.html + afterFrame).length === 0);
    await after.reader.close();

    await page.goto(`${origin}/settings`);
    const section = page.getByRole("heading", { name: "Shared links" });
    await section.waitFor(WAIT);
    const settingsRow = page.locator("li[data-share-row]").filter({ hasText: TITLES.final });
    await settingsRow.waitFor(WAIT);
    const rowText = await settingsRow.innerText();
    step("Settings lists the link with its title, expiry, updated date, Copy link, Open chat and Stop sharing",
      /^Expires .+ · Updated /m.test(rowText) && await settingsRow.getByRole("button", { name: "Copy link", exact: true }).isVisible()
        && await settingsRow.getByRole("button", { name: "Stop sharing", exact: true }).isVisible()
        && (await settingsRow.getByRole("link", { name: "Open chat", exact: true }).getAttribute("href")) === `/c/${chatId}`, rowText);
    await settingsRow.scrollIntoViewIfNeeded();
    await shot("settings");

    // --- 5. Expiry and renewal ------------------------------------------------------------------------
    // The exact boundary is covered by the backend tests with a fixed clock. Here the row ages by a day and a second, so
    // its publication and expiry keep the one-day gap the owner chose, as they would if the day had passed.

    // Settings stays open while the link reaches its end, so the row must turn Expired on its own, without a reload.
    const writable = db(true);
    const endsAt = Date.now() + 5_000;
    try {
      writable.prepare("UPDATE shares SET updated_at = ?, expires_at = ? WHERE chat_id = ?").run(endsAt - day, endsAt, chatId);
    } finally {
      writable.close();
    }
    await page.reload();
    await settingsRow.getByText(/^Expires /).waitFor(WAIT);
    const turned = await settle(() => settingsRow.getAttribute("data-expired"), (value) => value === "true", "the open Settings row to turn Expired", 15_000).then(() => true, () => false);
    step("open Settings shows Expired once the link ends, without a reload, and drops Copy link",
      turned && Date.now() >= endsAt && await settingsRow.getByText(/^Expired /).isVisible() && (await settingsRow.getByRole("button", { name: "Copy link", exact: true }).count()) === 0);
    const expiredPage = await anon.request.get(url);
    const expiredFrame = await frameRequest(anon, url);
    step("after expiry the page and frame answer 404 with no-store",
      expiredPage.status() === 404 && expiredFrame.status() === 404 && publicHeaders(expiredPage.headers()) && publicHeaders(expiredFrame.headers()));
    await page.reload();
    await settingsRow.getByText(/^Expired /).waitFor(WAIT);
    step("Settings still shows Expired after a reload", true);
    await settingsRow.scrollIntoViewIfNeeded();
    await shot("settings-expired");
    await page.goto(`${origin}/c/${chatId}`);
    const renewal = await openShare(page, rev2);
    await renewal.dialog.getByRole("button", { name: "Renew link", exact: true }).waitFor(WAIT);
    step("the dialog says the link expired and offers Renew link", await linkStatusOf(renewal.dialog) === "expired");
    const renewed = await publishFrom(page, renewal.dialog, "Renew link", "Link updated. It now shows the preview.");
    const renewedLive = (await anon.request.get(url)).status();
    const renewedRow = rows(chatId)[0];
    step("an explicit Renew brings the expired link back at the same URL",
      renewed.status === 200 && renewed.body.share.url === url && renewedLive === 200 && renewedRow.token === tokenOf(url)
        && renewed.sent.expiry === "1d" && renewedRow.expires_at > Date.now(),
      redact(JSON.stringify({ status: renewed.status, sameUrl: renewed.body?.share?.url === url, live: renewedLive, sent: renewed.sent?.expiry, untilExpiry: renewedRow ? renewedRow.expires_at - Date.now() : null })));
    await closeDialog(page);

    // --- 6. Revoke from Settings, recreate, revoke from the chat, delete the chat ---------------------

    await page.goto(`${origin}/settings`);
    await page.locator("li[data-share-row]").getByRole("button", { name: "Stop sharing", exact: true }).click(WAIT);
    const confirm = page.getByRole("dialog", { name: `Stop sharing ${TITLES.final}?` });
    await confirm.waitFor(WAIT);
    const revokedFromSettings = page.waitForResponse((response) => response.request().method() === "DELETE" && response.url().endsWith("/share"), WAIT);
    await confirm.getByRole("button", { name: "Stop sharing", exact: true }).click();
    const settingsDelete = await revokedFromSettings;
    await page.getByText("No shared links", { exact: true }).waitFor(WAIT);
    step("Stop sharing in Settings sends DELETE, answers 204 and removes the row", settingsDelete.status() === 204 && rows(chatId).length === 0);
    const revoked = await readPublic(anon, url);
    await revoked.reader.getByText("Link not available").waitFor(WAIT);
    step("the revoked page answers 404 with no-store", revoked.response.status() === 404 && publicHeaders(revoked.response.headers()) && (await frameRequest(anon, url)).status() === 404);
    await shot("revoked", revoked.reader);
    await revoked.reader.close();

    await page.goto(`${origin}/c/${chatId}`);
    const recreate = await openShare(page, rev2);
    step("after revoke the dialog offers Create link again", await recreate.dialog.getByRole("button", { name: "Create link", exact: true }).isVisible());
    const remade = await publishFrom(page, recreate.dialog, "Create link", "Link created. Copy it to share.");
    const url2 = remade.body.share.url;
    step("recreating issues a different token, and the revoked one stays 404",
      url2 !== url && (await anon.request.get(url2)).status() === 200 && (await anon.request.get(url)).status() === 404);
    await pickExpiry(recreate.dialog, "1 day");
    const renamedBeforeStop = await secondTab.request.patch(`${origin}/api/chats/${chatId}`, { data: { title: "Share demo before stopping" } });
    if (!renamedBeforeStop.ok()) throw new Error(`rename before stopping answered ${renamedBeforeStop.status()}`);
    const conflictText = "The chat changed. Check the new preview, then try again.";
    const refusedBeforeStop = await publishFrom(page, recreate.dialog, "Update link", conflictText);
    step("an Update returns 409 and shows the retry line before Stop sharing",
      refusedBeforeStop.status === 409 && (await anon.request.get(url2)).status() === 200);
    await recreate.dialog.getByRole("button", { name: "Stop sharing", exact: true }).click();
    const stopGroup = recreate.dialog.getByRole("group", { name: "Stop sharing" });
    await stopGroup.waitFor(WAIT);
    step("Stop sharing in the chat asks first and moves focus to Cancel", await settle(() => focused(page), (name) => name === "Cancel", "focus on Cancel", 5_000).then(() => true, () => false));
    await stopGroup.getByRole("button", { name: "Cancel", exact: true }).click();
    step("Cancel keeps the link and gives focus back to Stop sharing",
      await stopGroup.count() === 0 && rows(chatId).length === 1
        && await settle(() => focused(page), (name) => name === "Stop sharing", "focus on Stop sharing", 5_000).then(() => true, () => false));
    await recreate.dialog.getByRole("button", { name: "Stop sharing", exact: true }).click();
    await stopGroup.waitFor(WAIT);
    const revokedFromChat = page.waitForResponse((response) => response.request().method() === "DELETE" && response.url().endsWith("/share"), WAIT);
    await stopGroup.getByRole("button", { name: "Stop sharing", exact: true }).click();
    const chatDelete = await revokedFromChat;
    await recreate.dialog.getByText("Not shared", { exact: true }).waitFor(WAIT);
    step("Stop sharing in the chat answers 204, and the page and frame answer 404",
      chatDelete.status() === 204 && rows(chatId).length === 0 && (await anon.request.get(url2)).status() === 404 && (await frameRequest(anon, url2)).status() === 404);
    const stopNotice = await recreate.dialog.getByRole("region", { name: "Link", exact: true }).locator("[aria-live]").innerText();
    step("Stop sharing replaces the retry line with confirmation that the old link no longer works",
      stopNotice === "Sharing stopped. The old link no longer works.", `notice read "${stopNotice}"`);
    await shot("stopped-after-conflict");
    const remadeAgain = await publishFrom(page, recreate.dialog, "Create link", "Link created. Copy it to share.");
    const url3 = remadeAgain.body.share.url;
    await closeDialog(page);
    const removedChat = await page.request.delete(`${origin}/api/chats/${chatId}`);
    step("deleting the chat removes its share, and the page and frame answer 404",
      removedChat.ok() && rows(chatId).length === 0 && (await anon.request.get(url3)).status() === 404 && (await frameRequest(anon, url3)).status() === 404,
      `delete answered ${removedChat.status()}`);

    // --- 7. Deleting the owner ------------------------------------------------------------------------

    const seeded = db(true);
    let memberChat;
    let memberId;
    try {
      memberId = seeded.prepare("SELECT id FROM user WHERE email = ?").get("member@orbit.local")?.id;
      memberChat = `share-member-${randomBytes(6).toString("hex")}`;
      const now = Date.now();
      seeded.prepare("INSERT INTO chats (id, user_id, head_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(memberChat, memberId, `${memberChat}-m`, "Member share", now, now);
      seeded.prepare("INSERT INTO messages (id, parent_id, chat_id, role, content, position, created_at, parts) VALUES (?, NULL, ?, 'user', ?, 0, ?, ?)")
        .run(`${memberChat}-m`, memberChat, "A synthetic member note.", now, JSON.stringify([{ type: "text", text: "A synthetic member note." }]));
    } finally {
      seeded.close();
    }
    const memberSharePath = `${origin}/api/chats/${memberChat}/share`;
    const memberState = await member.request.get(memberSharePath);
    const memberRevision = memberState.headers()["etag"];
    if (!memberState.ok() || !memberRevision) {
      throw new Error(`The member's share state must include an ETag (GET answered ${memberState.status()})`);
    }
    const memberLeaf = `${memberChat}-m`;
    const memberPreview = await json(await member.request.post(`${memberSharePath}/preview`, { data: { leafId: memberLeaf } }));
    const data = { leafId: memberLeaf, expiry: "never", previewHash: memberPreview.body?.previewHash };
    const withoutRevision = await member.request.put(memberSharePath, { data });
    step("the member's own publish without If-Match answers 428 and writes no row",
      memberPreview.status === 200 && withoutRevision.status() === 428 && rows(memberChat).length === 0,
      JSON.stringify({ state: memberState.status(), preview: memberPreview.status, publish: withoutRevision.status() }));
    const memberPublish = await json(await member.request.put(memberSharePath, { headers: { "If-Match": memberRevision }, data }));
    const memberUrl = memberPublish.body?.share?.url;
    const memberLive = memberUrl ? (await anon.request.get(memberUrl)).status() : null;
    const removedMember = await page.request.delete(`${origin}/api/admin/users/${memberId}`);
    const memberGone = memberUrl ? (await anon.request.get(memberUrl)).status() : null;
    const remainingShares = rows(memberChat).length;
    step("deleting the owning account makes its share answer 404",
      memberPublish.status === 200 && memberLive === 200 && removedMember.ok() && memberGone === 404 && remainingShares === 0,
      JSON.stringify({ publish: memberPublish.status, live: memberLive, remove: removedMember.status(), gone: memberGone, remainingShares }));
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup().catch(() => {});
    for (const context of contexts) await context.close().catch(() => {});
    await mock.close();
  }
}
