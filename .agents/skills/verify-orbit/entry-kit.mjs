import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { eventually } from "../../../src/lib/eventually.mjs";

// The screens of the entry scenarios (design-entry, design-entry-sizes) and the data they need: a shared chat with a
// long thread, a code block, a figure and a file, made through the routes the app's own pages use, and the hosting
// mode each first-run screen needs. `cleanup` puts the instance back in Personal mode and removes the shared chat, also
// after a failure.

const DB_PATH = fileURLToPath(new URL("../../../.verify/sandbox/data/orbit.db", import.meta.url));

export const MODES = { personal: { hostingMode: "personal" }, community: { hostingMode: "community", signupMode: "open" }, team: { hostingMode: "team" } };

const MEMBER_EMAIL = "member@orbit.local";

export const LONG_ERROR = `The provider refused the request: ${"the key does not match any project on this server, ".repeat(3)}https://provider.example.com/v1/a-path-that-keeps-going-${"and-going-".repeat(6)}end`;
const FILE = { name: `trip-notes-with-a-name-that-keeps-going-${"and-going-".repeat(5)}end.txt`, type: "text/plain", bytes: Buffer.from("Tent, stove.\n") };

async function ok(response, what) {
  if (!response.ok()) throw new Error(`${what} answered ${response.status()}`);
  return response;
}

/** A failed answer for one route, so a failure line shows without changing any data. */
function refuse(target, path, body) {
  return target.route(`**${path}`, (route) => (route.request().method() === "POST" ? route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify(body) }) : route.continue()));
}

/**
 * Makes a chat and shares it, through the routes the app's own pages use. `long` adds the long thread the size sweep
 * reads: a file, a code block, a figure and long words. Each undo is pushed on `cleanups` as it becomes needed, so a
 * failure part way still removes what was made.
 */
async function publishChat({ api, origin, cleanups, title, long }) {
  const { id: chatId } = await (await ok(await api.post(`${origin}/api/chats`), "POST /api/chats")).json();
  cleanups.push([`delete chat ${chatId}`, () => api.delete(`${origin}/api/chats/${chatId}`)]);
  let history = [];
  const turn = async (parts) => {
    const message = { id: randomUUID(), role: "user", parts };
    await ok(await api.post(`${origin}/api/chat`, { data: { id: chatId, messages: [...history, message], trigger: "submit-message" } }), "POST /api/chat");
    history = (await (await api.get(`${origin}/api/chats/${chatId}`)).json()).messages.map(({ message: saved }) => saved);
  };
  if (long) {
    const uploadKey = randomUUID();
    const receipt = await (await ok(await api.post(`${origin}/api/files?${new URLSearchParams({ name: FILE.name, uploadKey })}`, { data: FILE.bytes, headers: { "content-type": "application/octet-stream" } }), "upload a file")).json();
    await turn([{ type: "text", text: "[qa:plain] Here are the notes for the trip." }, { type: "file", url: `/api/files/${receipt.id ?? uploadKey}`, mediaType: FILE.type, filename: FILE.name }]);
    await turn([{ type: "text", text: "[qa:markdown] Show the packing list with a code sample." }]);
    await turn([{ type: "text", text: "[qa:fig-line] Chart the distance per day." }]);
    for (let i = 0; i < 4; i += 1) await turn([{ type: "text", text: `[qa:plain] A question with a long word https://example.com/${"segment-".repeat(12)}${i}` }]);
  } else {
    await turn([{ type: "text", text: "[qa:plain] Here are the notes for the trip." }]);
  }
  await ok(await api.patch(`${origin}/api/chats/${chatId}`, { data: { title } }), "rename the chat");
  const leafId = history.at(-1).id;
  const preview = await (await ok(await api.post(`${origin}/api/chats/${chatId}/share/preview`, { data: { leafId } }), "share preview")).json();
  const { revision } = await (await api.get(`${origin}/api/chats/${chatId}/share`)).json();
  const shared = await (await ok(await api.put(`${origin}/api/chats/${chatId}/share`, { headers: { "If-Match": `"${revision}"` }, data: { leafId, expiry: "7d", previewHash: preview.previewHash } }), "publish the share")).json();
  const token = new URL(shared.share?.url ?? shared.url).pathname.split("/").at(-1);
  // Revoking is also a cleanup, so a link already revoked answers its own status and the undo reports that, not a leak.
  let revoked = false;
  const revoke = async () => {
    const response = await api.delete(`${origin}/api/chats/${chatId}/share`, { headers: { "If-Match": `"${shared.revision}"` } });
    revoked = response.ok();
    return response;
  };
  cleanups.push([`revoke the link of chat ${chatId}`, () => (revoked ? null : revoke())]);
  return { chatId, token, revoke };
}

export async function seedEntry({ page, origin, useProvider }) {
  const api = page.request;
  const cleanups = [];
  const mode = async (data) => ok(await api.put(`${origin}/api/admin/settings`, { data }), `hosting mode ${JSON.stringify(data)}`);
  // Personal mode takes one account, so the member verify.mjs seeds (member@orbit.local) leaves first. A scenario that
  // needs the member again signs it in again, which seeds it again.
  const dropMember = async () => {
    const { users } = await (await ok(await api.get(`${origin}/api/admin/users`), "GET /api/admin/users")).json();
    for (const user of users) if (user.email === MEMBER_EMAIL) await ok(await api.delete(`${origin}/api/admin/users/${user.id}`), "remove the member");
  };
  let current = null;
  const enter = async (name) => {
    if (name === current) return;
    if (name === "personal") await dropMember();
    await mode(MODES[name]);
    current = name;
  };
  const made = { token: null, chatId: null, enter, unavailable: null };
  // Every undo runs, also after one fails. A refused request (a non-2xx answer) counts as a failure, so what is left
  // behind is reported and not hidden: the caller reports the list and the next run does not start from a dirty state.
  const cleanup = async () => {
    const left = [];
    for (const [what, undo] of cleanups.splice(0).reverse()) {
      try {
        const result = await undo();
        if (result && typeof result.ok === "function" && !result.ok()) left.push(`${what} answered ${result.status()}`);
      } catch (error) {
        left.push(`${what} failed: ${String(error.message).split("\n")[0]}`);
      }
    }
    return left;
  };
  cleanups.push(["restore Personal mode", () => enter("personal")]);
  try {
    await useProvider();
    const shared = await publishChat({ api, origin, cleanups, title: `Trip planning notes for the long weekend along the coast ${"and further ".repeat(4)}`, long: true });
    made.chatId = shared.chatId;
    made.token = shared.token;
    // Links that are not available for the two reasons a reader can meet besides a made-up token: a link its owner
    // stopped sharing and a link that ran out. Each is a small chat of its own, so the long one stays shared.
    made.unavailable = async () => {
      const revokedLink = await publishChat({ api, origin, cleanups, title: "Revoked link", long: false });
      await ok(await revokedLink.revoke(), "revoke a link");
      const expiredLink = await publishChat({ api, origin, cleanups, title: "Expired link", long: false });
      const writable = new Database(DB_PATH, { fileMustExist: true });
      try {
        writable.prepare("UPDATE shares SET expires_at = ? WHERE token = ?").run(Date.now() - 1_000, expiredLink.token);
      } finally {
        writable.close();
      }
      return { missing: "not-a-real-token", revoked: revokedLink.token, expired: expiredLink.token };
    };
  } catch (error) {
    const left = await cleanup();
    throw new Error(`${error.message}${left.length ? ` (cleanup left: ${left.join("; ")})` : ""}`, { cause: error });
  }
  return { ...made, cleanup };
}

const heading = (target, name) => target.getByRole("heading", { name, exact: true }).first().waitFor({ timeout: 15_000 });

/**
 * What a screen shows of the add form, as short sentences: the kind choices, the form, and the headings that name it. A
 * member who cannot add a connection (Personal mode's second account, a Team's members) shows none of them.
 */
export const addFormShown = (target) =>
  target.evaluate(() => [
    ...[...document.querySelectorAll("[data-connection-kind], [data-connection-form]")].map((el) => `${el.tagName.toLowerCase()} ${el.getAttribute("data-connection-kind") ?? el.getAttribute("data-connection-form")}`),
    ...[...document.querySelectorAll("h1, h2")].filter((heading) => /Connect a provider|Add connection/.test(heading.textContent ?? "")).map((heading) => `heading "${heading.textContent.trim()}"`),
  ]);

/**
 * Each screen: who opens it (`out` signed out, `member`, `admin`), the hosting mode it needs, and how to reach it.
 * `before` runs before the page loads and `ready` resolves once the screen is at rest. Only Provider unavailable needs
 * Personal mode, which removes the member, so it comes first and the mode changes twice. `noAddForm` marks the screens of
 * a member who cannot add a connection: Personal's second account and a Team member, whose admin's connection is shared.
 * A Community member adds their own connection (policy.ts, README), so the first run shows that member the form.
 */
export function entryScreens(token) {
  return [
    { name: "provider-unavailable", who: "member", mode: "personal", noAddForm: true, path: () => `/c/${randomUUID()}?new`, ready: (t) => heading(t, "Provider unavailable") },
    { name: "sign-in", who: "out", mode: "community", path: "/login", ready: async (t) => { await heading(t, "Sign in"); await t.locator("[data-ink]:not([disabled])").waitFor({ timeout: 30_000 }); } },
    { name: "share", who: "out", mode: "community", path: `/s/${token}`, ready: async (t) => { await t.locator("[data-message-role]").first().waitFor({ timeout: 15_000 }); await t.locator('[data-message-role="assistant"] svg[role="img"], [data-message-role="assistant"] figure').first().waitFor({ timeout: 15_000 }).catch(() => {}); } },
    { name: "link-not-available", who: "out", mode: "community", path: "/s/not-a-real-token", ready: (t) => heading(t, "Link not available") },
    { name: "not-found", who: "admin", mode: "community", path: "/a-page-that-does-not-exist", ready: (t) => heading(t, "Not found") },
    {
      name: "sign-up-error", who: "out", mode: "community", path: "/signup",
      ready: async (t) => {
        await heading(t, "Create account");
        await refuse(t, "/api/auth/sign-up/email", { message: LONG_ERROR, code: "REFUSED" });
        await t.getByLabel("Name", { exact: true }).fill(`A name that keeps going ${"and going ".repeat(8)}`);
        await t.getByLabel("Email", { exact: true }).fill(`someone-with-a-long-address-${"x".repeat(40)}@orbit.local`);
        await t.getByLabel("Password", { exact: true }).fill("a-password-long-enough");
        const button = t.getByRole("button", { name: "Create account", exact: true });
        await button.and(t.locator(":not([disabled])")).waitFor({ timeout: 15_000 });
        await button.click();
        await t.locator("main [role='alert']").first().waitFor({ timeout: 15_000 });
      },
    },
    {
      name: "invite-not-valid", who: "out", mode: "community", path: "/invite/not-a-real-token",
      ready: async (t) => { await heading(t, "Invite not valid"); await t.getByRole("link", { name: "Create account", exact: true }).waitFor({ timeout: 15_000 }); },
    },
    { name: "first-run", who: "member", mode: "community", path: () => `/c/${randomUUID()}?new`, ready: async (t) => { await heading(t, "Connect a provider"); await kindRowsSettled(t); } },
    ...["openai-compatible", "anthropic"].map((kind) => ({
      name: `first-run-${kind}-error`, who: "member", mode: "community", path: () => `/c/${randomUUID()}?new`,
      ready: async (t) => {
        await heading(t, "Connect a provider");
        await kindRowsSettled(t);
        await refuse(t, "/api/connections", { error: LONG_ERROR });
        const form = t.locator(`[data-connection-form="${kind}"]`);
        await clickUntil(t.locator(`[data-connection-kind="${kind}"]`), form);
        if (kind === "openai-compatible") await form.locator('input[type="url"]').fill(`https://provider.example.com/v1/${"long-path-".repeat(8)}`);
        await form.locator('input[type="password"]').fill("test-key-not-real");
        await form.locator('button[type="submit"]').click();
        await t.locator("main [role='alert']").first().waitFor({ timeout: 15_000 });
      },
    })),
    {
      name: "choose-a-model", who: "member", mode: "team", noAddForm: true, path: () => `/c/${randomUUID()}?new`,
      // The model list is asked for as the page loads, so the route is in place before it.
      before: (t) =>
        t.route("**/api/connections/*/models", async (route) => {
          const response = await route.fetch();
          const body = await response.json();
          const caps = body.models[0]?.caps;
          const models = Array.from({ length: 40 }, (_, i) => ({ id: `mock-model-with-a-long-name-${String(i).padStart(2, "0")}-${"x".repeat(i % 3 ? 4 : 40)}`, label: `Mock model ${i}`, caps }));
          await route.fulfill({ response, json: { ...body, models: [...body.models, ...models] } });
        }),
      ready: async (t) => {
        await heading(t, "Choose a model");
        await t.getByRole("combobox", { name: "Model", exact: true }).waitFor({ timeout: 15_000 });
      },
    },
  ];
}

/**
 * Waits until the first run's two kinds are in the page once. The form's code loads on its own, and while it takes over
 * from the server's HTML the page holds the list twice for a moment (CI read 4 rows once), the old one hidden.
 */
export const kindRowsSettled = (target) =>
  eventually(
    () => target.evaluate(() => { const all = [...document.querySelectorAll("[data-connection-kind]")]; return `${all.length}/${all.filter((el) => el.checkVisibility()).length}`; }),
    (rows) => rows === "2/2",
    { timeoutMs: 20_000, intervalMs: 100, what: "the two kind rows to be in the page once, both visible" },
  );

/**
 * Clicks until what the click shows is there. The first run's form loads on its own, and on a slow CPU a click can land
 * before React has hydrated the button, when it does nothing.
 */
export async function clickUntil(button, shown, timeoutMs = 30_000) {
  await eventually(async () => {
    if ((await shown.count()) === 0) await button.click({ timeout: 5_000 }).catch(() => {});
    return shown.count();
  }, (count) => count > 0, { timeoutMs, intervalMs: 500, what: "the click to show its result" });
}

/** Waits until no finite animation runs, by polling with a bound (issue 507: never await an animation's `finished`). */
export const settled = (target) =>
  eventually(
    // A scroll-driven animation (the share bar's hairline) runs as long as the page does, so only time counts.
    () => target.evaluate(() => document.getAnimations().filter((animation) => animation.timeline === document.timeline && animation.playState === "running" && animation.effect?.getComputedTiming().activeDuration !== Infinity).length),
    (running) => running === 0,
    { timeoutMs: 5_000, what: "the page's animations to end" },
  );

export async function openScreen(target, origin, screen) {
  if (screen.before) await screen.before(target);
  await target.goto(`${origin}${typeof screen.path === "function" ? screen.path() : screen.path}`);
  await target.evaluate(() => document.fonts.ready.then(() => true));
  await screen.ready(target);
  await settled(target);
}
