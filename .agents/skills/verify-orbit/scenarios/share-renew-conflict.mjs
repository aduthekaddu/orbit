import { settled } from "../animation-kit.mjs";
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { eventually } from "../../../../src/lib/eventually.mjs";

// Issue #351: Renew link on an expired link answers 409 because the chat changed, and the reloaded preview matches the
// copy the expired link still stores. The dialog must not tell the owner that the link already shows that preview.

const WAIT = { timeout: 30_000 };
const DB_PATH = fileURLToPath(new URL("../../../../.verify/sandbox/data/orbit.db", import.meta.url));
const OWNER_EMAIL = "verify@orbit.local";
const TITLES = { shared: "Renew conflict demo", edited: "Renew conflict demo edited" };
const CHECK = "The chat changed. Check the new preview, then try again.";
const ALREADY = "The chat changed. The link already shows the new preview.";
const day = 86_400_000;

export default async function shareRenewConflict({ page, origin, step, shot }) {
  const chatId = `share-renew-${randomBytes(6).toString("hex")}`;
  const userText = "A synthetic note to share.";
  const replyText = "A synthetic reply to share.";
  const database = new Database(DB_PATH, { fileMustExist: true });
  try {
    const ownerId = database.prepare("SELECT id FROM user WHERE email = ?").get(OWNER_EMAIL)?.id;
    const now = Date.now();
    database.prepare("INSERT INTO chats (id, user_id, head_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(chatId, ownerId, `${chatId}-a`, TITLES.shared, now, now);
    const insert = database.prepare("INSERT INTO messages (id, parent_id, chat_id, role, content, position, created_at, parts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    insert.run(`${chatId}-u`, null, chatId, "user", userText, 0, now, JSON.stringify([{ type: "text", text: userText }]));
    insert.run(`${chatId}-a`, `${chatId}-u`, chatId, "assistant", replyText, 1, now + 1, JSON.stringify([{ type: "text", text: replyText }]));
  } finally {
    database.close();
  }

  try {
    const api = page.request;
    const leafId = `${chatId}-a`;
    const preview = await (await api.post(`${origin}/api/chats/${chatId}/share/preview`, { data: { leafId } })).json();
    const { revision } = await (await api.get(`${origin}/api/chats/${chatId}/share`)).json();
    const created = await api.put(`${origin}/api/chats/${chatId}/share`, { headers: { "If-Match": `"${revision}"` }, data: { leafId, expiry: "1d", previewHash: preview.previewHash } });
    const url = (await created.json()).share?.url;
    step("the owner publishes a one-day link", created.status() === 200 && typeof url === "string", `PUT answered ${created.status()}`);

    const writable = new Database(DB_PATH, { fileMustExist: true });
    try {
      const endedAt = Date.now() - 1_000;
      writable.prepare("UPDATE shares SET updated_at = ?, expires_at = ? WHERE chat_id = ?").run(endedAt - day, endedAt, chatId);
    } finally {
      writable.close();
    }
    const storedHash = () => {
      const read = new Database(DB_PATH, { readonly: true, fileMustExist: true });
      try {
        const row = read.prepare("SELECT snapshot FROM shares WHERE chat_id = ?").get(chatId);
        return row ? createHash("sha256").update(row.snapshot).digest("hex") : null;
      } finally {
        read.close();
      }
    };
    const anon = await page.context().browser().newContext();
    try {
      step("the link has expired and answers 404", (await anon.request.get(url)).status() === 404);
    } finally {
      await anon.close();
    }

    const renamed = await api.patch(`${origin}/api/chats/${chatId}`, { data: { title: TITLES.edited } });
    step("the owner renames the chat after the link expired", renamed.status() === 200);

    const answered = (method, suffix) => page.waitForResponse((response) => response.request().method() === method && response.url().endsWith(suffix), WAIT);
    await page.goto(`${origin}/c/${chatId}`);
    const shareButton = page.getByRole("toolbar", { name: "Chat actions" }).getByRole("button", { name: "Share", exact: true });
    await shareButton.waitFor(WAIT);
    await eventually(() => shareButton.evaluate((node) => Object.keys(node).some((key) => key.startsWith("__reactProps"))), Boolean, { timeoutMs: 15_000, what: "the Share button to hydrate" });
    const [previewed] = await Promise.all([answered("POST", "/share/preview"), shareButton.click()]);
    const opened = await previewed.json();
    const dialog = page.getByRole("dialog", { name: "Share chat" });
    await dialog.waitFor(WAIT);
    const renew = dialog.getByRole("button", { name: "Renew link", exact: true });
    await renew.waitFor(WAIT);
    const linkStatus = () => dialog.locator("[data-link-status]").getAttribute("data-link-status");
    step("the dialog reads Link expired and previews the renamed chat",
      await linkStatus() === "expired" && opened.snapshot?.title === TITLES.edited && opened.previewHash !== storedHash());

    const restored = await api.patch(`${origin}/api/chats/${chatId}`, { data: { title: TITLES.shared } });
    step("a second tab renames the chat back while the dialog is open", restored.status() === 200);

    const [stale, reloaded] = await Promise.all([answered("PUT", "/share"), answered("POST", "/share/preview"), renew.click()]);
    const fresh = await reloaded.json();
    step("Renew link answers 409, and the reloaded preview matches the copy the expired link stores",
      stale.status() === 409 && fresh.previewHash === storedHash(), `PUT answered ${stale.status()}`);

    const notice = dialog.getByRole("status").filter({ hasText: /^The chat changed\./ });
    await notice.waitFor(WAIT);
    const text = (await notice.innerText()).trim();
    step("the dialog asks the owner to check the preview and try again", text === CHECK, `notice read "${text}"`);
    step("the dialog never says the expired link shows the new preview", text !== ALREADY && (await dialog.getByText(ALREADY).count()) === 0);
    step("the link still reads Link expired and offers Renew link",
      await linkStatus() === "expired" && await dialog.getByText("Link expired", { exact: true }).isVisible()
        && await renew.isVisible() && (await renew.getAttribute("aria-disabled")) !== "true");
    const reader = await page.context().browser().newContext();
    try {
      step("after the 409 the link still answers 404", (await reader.request.get(url)).status() === 404);
    } finally {
      await reader.close();
    }
    await settled(dialog, { filter: "all", cancellation: "fail" });
    await shot("renew-conflict");
  } finally {
    const removed = await page.request.delete(`${origin}/api/chats/${chatId}`);
    step("the scenario deletes its chat and share", removed.ok(), `delete answered ${removed.status()}`);
  }
}
