import { randomUUID } from "node:crypto";
import { eventually } from "../../../src/lib/eventually.mjs";

// The screens of the entry scenarios (design-entry, design-entry-sizes) and the data they need: a shared chat with a
// long thread, a code block, a figure and a file, made through the routes the app's own pages use, and the hosting
// mode each first-run screen needs. `cleanup` puts the instance back in Personal mode and removes the shared chat, also
// after a failure.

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
  const made = { token: null, chatId: null, enter };
  const cleanup = async () => {
    for (const undo of cleanups.reverse()) await Promise.resolve(undo()).catch(() => {});
  };
  cleanups.push(() => enter("personal"));
  try {
    await useProvider();
    const { id: chatId } = await (await ok(await api.post(`${origin}/api/chats`), "POST /api/chats")).json();
    made.chatId = chatId;
    cleanups.push(() => api.delete(`${origin}/api/chats/${chatId}`));
    const uploadKey = randomUUID();
    const receipt = await (await ok(await api.post(`${origin}/api/files?${new URLSearchParams({ name: FILE.name, uploadKey })}`, { data: FILE.bytes, headers: { "content-type": "application/octet-stream" } }), "upload a file")).json();
    let history = [];
    const turn = async (parts) => {
      const message = { id: randomUUID(), role: "user", parts };
      await ok(await api.post(`${origin}/api/chat`, { data: { id: chatId, messages: [...history, message], trigger: "submit-message" } }), "POST /api/chat");
      history = (await (await api.get(`${origin}/api/chats/${chatId}`)).json()).messages.map(({ message: saved }) => saved);
    };
    await turn([{ type: "text", text: "[qa:plain] Here are the notes for the trip." }, { type: "file", url: `/api/files/${receipt.id ?? uploadKey}`, mediaType: FILE.type, filename: FILE.name }]);
    await turn([{ type: "text", text: "[qa:markdown] Show the packing list with a code sample." }]);
    await turn([{ type: "text", text: "[qa:fig-line] Chart the distance per day." }]);
    for (let i = 0; i < 4; i += 1) await turn([{ type: "text", text: `[qa:plain] A question with a long word https://example.com/${"segment-".repeat(12)}${i}` }]);
    await ok(await api.patch(`${origin}/api/chats/${chatId}`, { data: { title: `Trip planning notes for the long weekend along the coast ${"and further ".repeat(4)}` } }), "rename the chat");
    const leafId = history.at(-1).id;
    const preview = await (await ok(await api.post(`${origin}/api/chats/${chatId}/share/preview`, { data: { leafId } }), "share preview")).json();
    const { revision } = await (await api.get(`${origin}/api/chats/${chatId}/share`)).json();
    const shared = await (await ok(await api.put(`${origin}/api/chats/${chatId}/share`, { headers: { "If-Match": `"${revision}"` }, data: { leafId, expiry: "7d", previewHash: preview.previewHash } }), "publish the share")).json();
    made.token = new URL(shared.share?.url ?? shared.url).pathname.split("/").at(-1);
    cleanups.push(() => api.delete(`${origin}/api/chats/${chatId}/share`, { headers: { "If-Match": `"${shared.revision}"` } }));
  } catch (error) {
    await cleanup();
    throw error;
  }
  return { ...made, cleanup };
}

const heading = (target, name) => target.getByRole("heading", { name, exact: true }).first().waitFor({ timeout: 15_000 });

/**
 * Each screen: who opens it (`out` signed out, `member`, `admin`), the hosting mode it needs, and how to reach it.
 * `before` runs before the page loads and `ready` resolves once the screen is at rest. Only Provider unavailable needs
 * Personal mode, which removes the member, so it comes first and the mode changes twice.
 */
export function entryScreens(token) {
  return [
    { name: "provider-unavailable", who: "member", mode: "personal", path: () => `/c/${randomUUID()}?new`, ready: (t) => heading(t, "Provider unavailable") },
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
    { name: "first-run", who: "member", mode: "community", path: () => `/c/${randomUUID()}?new`, ready: async (t) => { await heading(t, "Connect a provider"); await t.locator("[data-connection-kind]").first().waitFor({ timeout: 15_000 }); } },
    ...["openai-compatible", "anthropic"].map((kind) => ({
      name: `first-run-${kind}-error`, who: "member", mode: "community", path: () => `/c/${randomUUID()}?new`,
      ready: async (t) => {
        await heading(t, "Connect a provider");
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
      name: "choose-a-model", who: "member", mode: "team", path: () => `/c/${randomUUID()}?new`,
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
