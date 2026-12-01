// Run from the repository root after npm run build, as with mcp-turn1.test.mjs.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, type Browser, type BrowserContext, type Page, type Route } from "playwright";
import { renderToStaticMarkup } from "react-dom/server";
import { getDb } from "@/lib/db";
import { chats, messages } from "@/lib/db/schema";
import { eventually } from "@/lib/eventually.mjs";

const chatId = "share-ui-fixture-chat";
const leafId = "share-ui-fixture-leaf";
const title = "Packing list";
const userText = "**Check this list.**";
const firstReply = "Bring a coat.";
const refreshedReply = "Bring a raincoat.";
const token = "B".repeat(42) + "A";
const updatedAt = "2026-01-02T03:04:05.000Z";
const refreshError = "Preview changed";
const previewApi = `**/api/chats/${chatId}/share/preview`;
const publishApi = `**/api/chats/${chatId}/share`;
const create = (page: Page) => page.getByRole("dialog").getByRole("button", { name: /create|publish/i });

function candidate(reply: string) {
  const snapshot = {
    version: 1,
    title,
    messages: [
      { id: "m0", role: "user", parts: [{ type: "text", text: userText }, { type: "file" }] },
      { id: "m1", role: "assistant", parts: [{ type: "text", text: `## ${reply}\n\n[Unsafe destination](JaVaScRiPt:alert%281%29)` }] },
    ],
    artifacts: [],
  };
  return {
    snapshot,
    leftOut: { files: 1, reasoning: 0, toolDetails: 0 },
    previewHash: createHash("sha256").update(JSON.stringify(snapshot)).digest("hex"),
  };
}

const firstPreview = candidate(firstReply);
const refreshedPreview = candidate(refreshedReply);
const expiry = "never";
let summary: { chatId: string; title: string; url: string; updatedAt: string; expiresAt: null; expiry: typeof expiry; snapshotHash: string };
let origin: string;
let app: ChildProcess | undefined;
let appExited: Promise<unknown> | undefined;
let browser: Browser | undefined;
let ownerState: Awaited<ReturnType<BrowserContext["storageState"]>>;

async function freePort() {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  try {
    assert.ok(address && typeof address !== "string");
    return address.port;
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

before(async () => {
  assert.ok(process.env.ORBIT_DATA_DIR, "Use the test-data-dir.mjs preload");
  assert.ok(existsSync(".next/BUILD_ID"), "Run npm run build before the share UI tests");
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  summary = { chatId, title, url: `${origin}/s/${token}`, updatedAt, expiresAt: null, expiry, snapshotHash: firstPreview.previewHash };
  app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], {
    env: {
      PATH: process.env.PATH, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1",
      BETTER_AUTH_URL: origin, ORBIT_DATA_DIR: process.env.ORBIT_DATA_DIR, ORBIT_SANDBOX: "off",
    },
    stdio: "ignore",
  });
  appExited = once(app, "exit");
  await eventually(async () => {
    assert.equal(app?.exitCode, null, "Orbit exited before /api/setup became available");
    return (await fetch(origin + "/api/setup").catch(() => null))?.status;
  }, (status) => status === 200, { timeoutMs: 10_000, what: "Orbit /api/setup" });

  browser = await chromium.launch({ executablePath: process.env.ORBIT_QA_CHROMIUM || undefined });
  const context = await browser.newContext();
  try {
    const response = await context.request.post(origin + "/api/auth/sign-up/email", {
      headers: { origin },
      data: { name: "Share UI fixture", email: "share-ui@orbit.test", password: randomUUID() },
    });
    assert.equal(response.status(), 200, "create and sign in the fixture chat owner");
    const { user } = await response.json();
    assert.equal(typeof user.id, "string");
    ownerState = await context.storageState();
    const db = getDb();
    try {
      const now = new Date();
      db.insert(chats).values({ id: chatId, userId: user.id, headId: leafId, title, createdAt: now, updatedAt: now }).run();
      const text = "This reply exists only in the private chat.";
      db.insert(messages).values({
        id: leafId, parentId: null, chatId, role: "user", content: text, position: 0, createdAt: now,
        parts: JSON.stringify([{ type: "text", text }]),
      }).run();
    } finally {
      db.$client.close();
    }
  } finally {
    await context.close();
  }
}, { timeout: 20_000 });

after(async () => {
  try {
    await browser?.close();
  } finally {
    app?.kill("SIGTERM");
    await appExited;
  }
});

async function newPage(t: TestContext, signedIn = true) {
  assert.ok(browser);
  const context = await browser.newContext(signedIn ? { storageState: ownerState } : {});
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  return page;
}

async function savedChat(page: Page, query = "") {
  const response = await page.goto(`${origin}/c/${chatId}${query}`);
  assert.equal(response?.status(), 200, "the saved chat opens");
  await page.getByText("This reply exists only in the private chat.").waitFor();
  const toolbar = page.getByRole("toolbar", { name: /chat actions/i });
  await toolbar.getByRole("button", { name: /files/i }).waitFor();
  return toolbar.getByRole("button", { name: /share/i });
}

async function openShare(page: Page, query?: string) {
  const share = await savedChat(page, query);
  assert.ok(await share.isVisible(), "the saved chat toolbar with Files also offers Share");
  await share.click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  return dialog;
}

test("a saved chat with no files offers Share", async (t) => {
  const page = await newPage(t);
  const share = await savedChat(page);
  t.diagnostic("Saved chat and Files control are visible");
  assert.ok(await share.isVisible(), "the saved chat toolbar with Files also offers Share");
});

test("Share shows the selected leaf preview and publishes only after confirmation", async (t) => {
  const page = await newPage(t);
  const previews: unknown[] = [];
  const publications: unknown[] = [];
  await page.route(previewApi, async (route) => {
    previews.push(route.request().postDataJSON());
    await route.fulfill({ json: firstPreview });
  });
  await page.route(publishApi, async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { share: null, revision: 0 } });
    publications.push({ method: route.request().method(), body: route.request().postDataJSON(), ifMatch: route.request().headers()["if-match"] });
    await route.fulfill({ json: { share: summary, revision: 1 } });
  });

  const dialog = await openShare(page);
  await dialog.getByRole("heading", { name: firstReply }).waitFor();
  assert.ok(await dialog.getByText(userText).isVisible());
  assert.ok(await dialog.getByText(/file.*(?:not shared|private|excluded)/i).first().isVisible(), "the preview explains the omitted file");
  assert.deepEqual(previews, [{ leafId }]);
  assert.deepEqual(publications, []);
  assert.equal(await dialog.getByRole("button", { name: /copy/i }).count(), 0, "there is no link to copy before publishing");

  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(publications, [], "closing the preview publishes nothing");
  await openShare(page);
  await page.getByRole("dialog").getByRole("heading", { name: firstReply }).waitFor();
  await create(page).click();
  await page.getByRole("dialog").getByRole("button", { name: /copy/i }).waitFor();
  assert.deepEqual(publications, [{ method: "PUT", body: { leafId, expiry, previewHash: firstPreview.previewHash }, ifMatch: '"0"' }]);
});

test("a changed preview requires another confirmation with the refreshed hash", async (t) => {
  const page = await newPage(t);
  const publications: unknown[] = [];
  let previews = 0;
  await page.route(previewApi, async (route) => {
    await route.fulfill({ json: ++previews === 1 ? firstPreview : refreshedPreview });
  });
  await page.route(publishApi, async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { share: null, revision: 0 } });
    publications.push(route.request().postDataJSON());
    if (publications.length === 1) {
      await route.fulfill({ status: 409, json: { error: refreshError, ...refreshedPreview } });
    } else {
      await route.fulfill({ json: { share: summary, revision: 1 } });
    }
  });

  const dialog = await openShare(page);
  await dialog.getByRole("heading", { name: firstReply }).waitFor();
  await create(page).click();
  await dialog.getByRole("heading", { name: refreshedReply }).waitFor();
  await dialog.getByText(/the chat changed/i).waitFor();
  assert.equal(await dialog.getByRole("heading", { name: firstReply }).count(), 0);
  assert.equal(previews, 2, "the conflict triggers a new preview request");
  assert.deepEqual(publications, [{ leafId, expiry, previewHash: firstPreview.previewHash }]);

  await create(page).click();
  await dialog.getByRole("button", { name: /copy/i }).waitFor();
  assert.deepEqual(publications[1], { leafId, expiry, previewHash: refreshedPreview.previewHash });
  assert.equal(publications.length, 2);
});

test("a failed refresh leaves publishing disabled until a new preview loads", async (t) => {
  const page = await newPage(t);
  let previews = 0;
  let publications = 0;
  await page.route(previewApi, async (route) => {
    const attempt = ++previews;
    if (attempt === 2) {
      await route.fulfill({ status: 503, json: { error: "Fixture preview unavailable" } });
    } else {
      await route.fulfill({ json: attempt === 1 ? firstPreview : refreshedPreview });
    }
  });
  await page.route(publishApi, async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { share: null, revision: 0 } });
    publications++;
    await route.fulfill({ status: 409, json: { error: refreshError, ...refreshedPreview } });
  });

  const dialog = await openShare(page);
  await dialog.getByRole("heading", { name: firstReply }).waitFor();
  await create(page).click();
  await dialog.getByText(/could not load the preview/i).waitFor();
  assert.equal(await create(page).getAttribute("aria-disabled"), "true", "publishing is unavailable after a failed refresh");
  assert.equal(publications, 1);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await openShare(page);
  await dialog.getByRole("heading", { name: refreshedReply }).waitFor();
  assert.equal(await create(page).getAttribute("aria-disabled"), null);
  assert.equal(publications, 1, "recovery does not publish automatically");
});

test("Settings refreshes a changed link and asks again before revoking it", async (t) => {
  const page = await newPage(t);
  let revision = 1;
  const { snapshotHash: _published, ...listed } = summary;
  const sent: (string | null)[] = [];
  await page.route("**/api/shares", (route) => route.fulfill({ json: { shares: revision === 3 ? [] : [{ ...listed, revision }] } }));
  await page.route(publishApi, async (route) => {
    if (route.request().method() !== "DELETE") return route.fulfill({ status: 405 });
    sent.push(await route.request().headerValue("if-match"));
    if (revision++ === 1) return route.fulfill({ status: 412 });
    return route.fulfill({ status: 204 });
  });

  const response = await page.goto(origin + "/settings");
  assert.equal(response?.status(), 200, "personal Settings opens");
  const revoke = page.locator("#shared-links").getByRole("button", { name: /stop sharing/i });
  await revoke.waitFor({ timeout: 2500 }).catch((cause: unknown) => {
    throw new Error("Settings has no revoke action for the mocked shared link", { cause });
  });
  assert.ok(await page.getByText(title, { exact: true }).last().isVisible());
  await revoke.click();
  const dialog = page.getByRole("dialog").or(page.getByRole("alertdialog"));
  const confirm = dialog.getByRole("button", { name: /stop sharing/i });
  const refreshed = page.waitForResponse((response) => response.url().endsWith("/api/shares"));
  await confirm.click();
  await dialog.getByRole("alert").getByText("The link changed. Check it and try again.").waitFor();
  assert.equal(await confirm.getAttribute("aria-disabled"), "true");
  await refreshed;
  assert.deepEqual(sent, ['"1"'], "refreshing Settings does not retry the stale action");
  await dialog.screenshot({ path: ".verify/evidence/share-race/settings-conflict.png" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await revoke.click();
  await confirm.click();
  await revoke.waitFor({ state: "hidden" });
  assert.deepEqual(sent, ['"1"', '"2"'], "the second confirmation revokes the refreshed link");
});

test("a revoke abandoned on navigation cannot remove a recreated link", async (t) => {
  const page = await newPage(t);
  const reader = await newPage(t, false);
  const path = `${origin}/api/chats/${chatId}/share`;
  const dialog = await openShare(page);
  const publish = async () => {
    const response = page.waitForResponse((response) => response.url() === path && response.request().method() === "PUT");
    await create(page).click();
    const saved = await response;
    assert.equal(saved.status(), 200);
    await dialog.getByText("Link created. Copy it to share.").waitFor();
    return (await saved.json()).share.url;
  };
  const original = await publish();
  const release = Promise.withResolvers<void>();
  const hold = async (route: Route) => {
    if (route.request().method() !== "DELETE") return route.continue();
    await release.promise;
    await route.abort().catch(() => {});
  };
  await page.route(publishApi, hold);
  let headers: Record<string, string>;
  try {
    await dialog.getByRole("button", { name: "Stop sharing", exact: true }).click();
    const sent = page.waitForRequest((request) => request.url() === path && request.method() === "DELETE");
    const confirm = dialog.getByRole("group", { name: "Stop sharing" });
    await confirm.getByRole("button", { name: "Stop sharing", exact: true }).click();
    const request = await sent;
    const revision = await request.headerValue("if-match");
    assert.ok(revision, "the abandoned browser request carries the revision it saw");
    headers = { "if-match": revision };
    assert.equal((await page.request.delete(path, { headers })).status(), 204);
    await openShare(page, `?m=${leafId}`);
  } finally {
    release.resolve();
    await page.unroute(publishApi, hold);
  }

  const recreated = await publish();
  assert.notEqual(recreated, original);
  const stale = await page.request.delete(path, { headers });
  assert.equal(stale.status(), 412);
  assert.equal((await reader.request.get(recreated)).status(), 200);
  assert.equal((await reader.request.get(original)).status(), 404);
  assert.ok(await dialog.getByText("Link created. Copy it to share.").isVisible());
  await dialog.screenshot({ path: ".verify/evidence/share-race/recreated-link.png", mask: [dialog.locator("[data-evidence-redact]")] });
  t.diagnostic("newer revoke 204, recreated link 200, abandoned revoke 412, recreated public link 200, original link 404");
});

test("the public route renders the mocked publication without a signed-in app shell", async (t) => {
  const page = await newPage(t, false);
  const source = new URL("../../src/app/s/[token]/page.tsx", import.meta.url);
  assert.ok(existsSync(source), "the signed-out public route must render a published snapshot");
  const directory = mkdtempSync(join(tmpdir(), "orbit-public-share-mock-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const stub = pathToFileURL(join(directory, "store.cjs"));
  const publication = { snapshot: firstPreview.snapshot, updatedAt };
  writeFileSync(stub, `exports.shareByToken = (token) => token === ${JSON.stringify(token)} ? ${JSON.stringify(publication)} : null;`);
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "@/lib/share/store" || specifier.endsWith("/lib/share/store")) {
        return { url: stub.href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
  t.after(() => hooks.deregister());
  const { default: PublicPage } = createRequire(import.meta.url)(fileURLToPath(source));
  await page.setContent(renderToStaticMarkup(await PublicPage({ params: Promise.resolve({ token }) })));

  assert.ok(await page.getByRole("heading", { name: title }).isVisible());
  assert.ok(await page.getByRole("heading", { name: firstReply }).isVisible());
  assert.ok(await page.getByText(userText).isVisible(), "user text is shown literally");
  assert.equal(await page.getByRole("textbox").count(), 0);
  assert.equal(await page.getByRole("button", { name: /regenerate|edit|allow once|revoke|share/i }).count(), 0);
  assert.equal(await page.getByRole("link", { name: /settings|sign in/i }).count(), 0);
  assert.equal(await page.locator('a[href^="javascript:" i]').count(), 0);
});
