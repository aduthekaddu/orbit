import { settled } from "../animation-kit.mjs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { eventually } from "../../../../src/lib/eventually.mjs";

// Issue 320: a tap on a sidebar link must show at once that its page is on its way, on the slow phone profile
// from that issue, and keep showing it until the page arrives.

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
const SLOW_NETWORK = { offline: false, latency: 400, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (200 * 1024) / 8 };
const CPU_SLOWDOWN = 4;
const CUE_MS = 100;
// No network round trip fits in this, so a drawer that closes this fast did not wait for the server.
const NO_ROUND_TRIP_MS = SLOW_NETWORK.latency;
const ARRIVAL_TIMEOUT_MS = 30_000;
// A tap re-renders the sidebar, so a cost per chat row shows up only with a long list. The CI account already holds
// many chats when this runs, so a short list here would pass locally and fail there.
const OLDER_CHATS = 300;
const DB_PATH = fileURLToPath(new URL("../../../../.verify/sandbox/data/orbit.db", import.meta.url));
const DESTINATIONS = [
  { name: "Settings", path: "/settings" },
  { name: "Tools", path: "/tools" },
  { name: "Artifacts", path: "/artifacts" },
  { name: "Files", path: "/files" },
  { name: "Memory", path: "/memory" },
  { name: "Admin", path: "/admin" },
];

async function slow(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", SLOW_NETWORK);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_SLOWDOWN });
  return async () => {
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await cdp.detach();
  };
}

async function seedChat(page, origin, marker) {
  // A router refresh still in flight when the page leaves ends in a hard reload of the page it was on, which aborts the goto.
  await eventually(
    () => page.goto(`${origin}/new`).then(() => true, (error) => {
      if (!/ERR_ABORTED/.test(String(error))) throw error;
      return false;
    }),
    Boolean,
    { timeoutMs: 15_000, what: `${origin}/new to load` },
  );
  const composer = page.getByPlaceholder("Ask anything");
  await composer.waitFor({ timeout: 15_000 });
  await composer.fill(`[qa:plain] ${marker}`);
  await composer.press("Enter");
  await page.locator('[data-message-role="assistant"]').getByText("pong", { exact: true }).waitFor({ timeout: 30_000 });
  await page.waitForURL(/\/c\/[0-9a-f-]{36}$/, { timeout: 15_000 });
  return { path: new URL(page.url()).pathname, marker };
}

// Older than the seeded chats, so the newest chat and the home link's redirect stay the same. Returns the cleanup.
function seedOlderChats(owner) {
  const db = new Database(DB_PATH, { fileMustExist: true, timeout: 5_000 });
  const ids = Array.from({ length: OLDER_CHATS }, () => `sidebar-older-${randomUUID()}`);
  try {
    const userId = db.prepare("SELECT user_id FROM chats WHERE id = ?").get(owner.path.split("/").pop()).user_id;
    const insert = db.prepare("INSERT INTO chats (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)");
    const start = Date.now() - 400 * 86_400_000;
    db.transaction(() => ids.forEach((id, index) => insert.run(id, userId, `Older chat ${index + 1}`, start + index * 3_600_000, start + index * 3_600_000)))();
  } finally {
    db.close();
  }
  return () => {
    const cleanup = new Database(DB_PATH, { fileMustExist: true, timeout: 5_000 });
    try {
      const remove = cleanup.prepare("DELETE FROM chats WHERE id = ?");
      cleanup.transaction(() => ids.forEach((id) => remove.run(id)))();
    } finally {
      cleanup.close();
    }
  };
}

// Starts a per-frame record at the next pointerdown or keydown. `link` is the tapped link inside `scope`. It shows the wait
// while it has `aria-busy` and a fill it did not have before the tap, or, with `cue: "mark"`, while the home link in
// `scope` is busy and the wordmark looks different from at rest (the shimmer, or its static busy color under reduced
// motion). The page has arrived once the
// URL is `arrive.path` and `main` shows the `arrive.heading` h1 or an `arrive.selector` match, or, with `arrive.closed`, once the drawer is off screen. With `arrive.draft` the URL is a
// new draft's instead, whose id is not known before the tap.
function arm(page, { scope, link, arrive, cue = "link" }) {
  return page.evaluate(({ scope, link, arrive, cue }) => {
    const probe = { t0: null, frames: [], shifts: [], maxAnimationMs: 0, moving: [], from: location.pathname + location.search, arrivedAt: null };
    const fromPath = location.pathname;
    window.__probe = probe;
    const start = () => {
      probe.t0 ??= performance.now();
    };
    document.addEventListener("pointerdown", start, { capture: true, once: true });
    document.addEventListener("touchstart", start, { capture: true, once: true });
    document.addEventListener("keydown", start, { capture: true, once: true });
    const shifts = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (probe.t0 !== null) probe.shifts.push({ t: entry.startTime - probe.t0, value: entry.value });
    });
    shifts.observe({ type: "layout-shift" });
    const onScreen = (node) => {
      if (!node) return false;
      const box = node.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight;
    };
    const atDraft = () => /^\/c\/[0-9a-f-]{36}$/.test(location.pathname) && location.search === "?new" && location.pathname !== fromPath;
    const arrived = () => {
      if (arrive.draft ? !atDraft() : location.pathname !== arrive.path) return false;
      if (arrive.closed) return !onScreen(document.querySelector('[role="dialog"]'));
      const main = document.querySelector("main");
      if (!main) return false;
      if (arrive.heading) return [...main.querySelectorAll("h1")].some((h1) => h1.textContent.trim() === arrive.heading);
      return main.querySelector(arrive.selector) !== null;
    };
    // A row may draw its fill on the row around the link, or on a layer under its text (`::before`), so the link's
    // parent and both layers count.
    const fills = (node) => (node ? [node, node.parentElement].flatMap((part) => [getComputedStyle(part).backgroundColor, getComputedStyle(part, "::before").backgroundColor]).join() : "");
    const idleFill = fills(document.querySelector(scope)?.querySelector(link));
    // The wordmark's own look at rest, to tell a visible busy mark from the home link's `aria-busy` alone.
    const wordmark = () => document.querySelector(scope)?.querySelector('a[data-home-link] [data-slot="sidebar-wordmark"]');
    const idleWordmark = wordmark() ? getComputedStyle(wordmark()).color : null;
    const marked = (node) => {
      const word = wordmark();
      return onScreen(node) && (!word || getComputedStyle(word).color !== idleWordmark || word.getAnimations().length > 0);
    };
    let last = null;
    const tick = () => {
      if (window.__probe !== probe) {
        shifts.disconnect();
        return;
      }
      if (probe.t0 !== null) {
        const t = performance.now() - probe.t0;
        const tapped = document.querySelector(scope)?.querySelector(link);
        const mark = document.querySelector(scope)?.querySelector('a[data-home-link][aria-busy="true"]');
        const frame = {
          t: Math.round(t),
          dt: last === null ? 0 : t - last,
          drawer: onScreen(document.querySelector('[role="dialog"]')),
          busy: cue === "mark" ? marked(mark) : tapped?.getAttribute("aria-busy") === "true" && fills(tapped) !== idleFill && onScreen(tapped),
          moved: location.pathname + location.search !== probe.from,
          arrived: arrived(),
        };
        last = t;
        if (probe.frames.length < 2000) probe.frames.push(frame);
        for (const animation of document.getAnimations()) {
          if (animation.playState !== "running") continue;
          const duration = animation.effect?.getComputedTiming().duration;
          if (typeof duration === "number") probe.maxAnimationMs = Math.max(probe.maxAnimationMs, duration);
          // Under reduced motion a fade may run; travel, scale and loops may not (docs/slices/24.md, Reduced motion).
          const target = animation.effect?.target;
          const name = animation.transitionProperty ?? animation.animationName;
          const loops = animation.effect?.getComputedTiming().activeDuration === Infinity;
          let moves = ["transform", "translate", "scale", "rotate"].includes(animation.transitionProperty);
          if ((name === "enter" || name === "exit") && target) {
            const style = getComputedStyle(target);
            const read = (part) => style.getPropertyValue(`--tw-${name}-${part}`).trim();
            const is = (value, rest) => value === "" || parseFloat(value) === rest;
            moves = !(is(read("translate-x"), 0) && is(read("translate-y"), 0) && is(read("scale"), 1) && is(read("rotate"), 0));
          }
          if ((moves || loops) && probe.moving.length < 20) probe.moving.push(`${name} ${duration}ms${loops ? " looping" : ""}`);
        }
        if (frame.arrived && probe.arrivedAt === null) probe.arrivedAt = frame.t;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, { scope, link, arrive, cue });
}

// Frames keep recording this long after arrival, so the drawer's exit animation and late layout-shift reports count.
const AFTER_ARRIVAL_MS = 250;

async function settle(page) {
  await page.waitForFunction(
    (after) => Boolean(window.__probe) && window.__probe.arrivedAt !== null && window.__probe.frames.some((frame) => frame.t > window.__probe.arrivedAt + after),
    AFTER_ARRIVAL_MS,
    { timeout: ARRIVAL_TIMEOUT_MS },
  );
  return page.evaluate(() => {
    const probe = window.__probe;
    window.__probe = null;
    const before = probe.frames.filter((frame) => frame.t <= probe.arrivedAt);
    const closedEarly = before.some((frame) => !frame.drawer && !frame.arrived);
    const cue = before.find((frame) => frame.busy || frame.arrived);
    const sum = (frames) => Math.round(frames.reduce((total, frame) => total + frame.dt, 0));
    const lastFrame = probe.frames.find((frame) => frame.t > probe.arrivedAt);
    const replaced = lastFrame ? lastFrame.t : probe.arrivedAt;
    const score = (shifts) => Math.round(shifts.reduce((total, entry) => total + entry.value, 0) * 10_000) / 10_000;
    return {
      cueMs: cue ? cue.t : null,
      arrivedMs: probe.arrivedAt,
      // After the first cue, frames where nothing showed the wait.
      dropMs: sum(before.filter((frame) => cue && frame.t > cue.t && !frame.busy && !frame.arrived)),
      // Frames that showed the old page alone: drawer gone, URL unchanged.
      staleMs: sum(before.filter((frame) => !frame.drawer && !frame.moved && !frame.arrived)),
      // Up to the frame after the page replaced the cue. Later shifts belong to the arrived page.
      shift: score(probe.shifts.filter((entry) => entry.t <= replaced)),
      laterShift: score(probe.shifts.filter((entry) => entry.t > replaced)),
      maxAnimationMs: Math.round(probe.maxAnimationMs * 100) / 100,
      moving: [...new Set(probe.moving)],
      closedEarly,
    };
  });
}

function describe(result) {
  return `cue ${result.cueMs ?? "none"}ms, arrived ${result.arrivedMs}ms, drop ${result.dropMs}ms, stale ${result.staleMs}ms, shift ${result.shift}, later shift ${result.laterShift}`;
}

async function openDrawer(page) {
  await page.getByRole("button", { name: "Open sidebar" }).tap();
  const drawer = page.getByRole("dialog", { name: "Chats" });
  await drawer.waitFor({ timeout: 15_000 });
  await page.waitForFunction(() => document.querySelector('[role="dialog"]')?.getAnimations().length === 0, null, { timeout: 15_000 });
  return drawer;
}

async function drawerTap(page, { linkSelector, arrive, label, step, shot, redirects = false }) {
  const drawer = await openDrawer(page);
  await arm(page, { scope: '[role="dialog"]', link: linkSelector, arrive });
  await drawer.locator(linkSelector).tap();
  if (shot) {
    await page.waitForFunction(() => window.__probe?.frames.some((frame) => frame.busy || (!frame.drawer && !frame.moved)), null, { timeout: 5_000 }).catch(() => {});
    await shot();
  }
  return check(await settle(page), { label, step, redirects });
}

async function headerNewChat(page, label, step) {
  const link = 'button[aria-label="New chat"]';
  const button = page.locator("header").locator(link);
  await arm(page, { scope: "header", link, arrive: draftArrival });
  await button.tap();
  const result = await settle(page);
  // The drawer stays closed. Arrival alone cannot count as feedback on the button.
  const cue = result.cueMs < result.arrivedMs ? result.cueMs : null;
  const detail = `busy with fill ${cue === null ? "never" : cue + "ms"}, arrived ${result.arrivedMs}ms, drop ${result.dropMs}ms`;
  console.log(`measure ${label}: ${detail}`);
  step(`${label}: busy with a visible fill within ${CUE_MS} ms`, cue !== null && cue <= CUE_MS, detail);
  step(`${label}: the cue stays until the draft arrives`, cue !== null && result.dropMs === 0, detail);
  step(`${label}: the wait ends on the draft`, (await button.getAttribute("aria-busy")) !== "true", detail);
}

function check(result, { label, step, redirects = false, removesRow = false }) {
  console.log(`measure ${label}: ${describe(result)}`);
  step(`${label}: a cue shows within ${CUE_MS} ms of the tap`, result.cueMs !== null && result.cueMs <= CUE_MS, describe(result));
  if (!redirects) step(`${label}: the cue stays until the page arrives`, result.dropMs === 0, describe(result));
  step(`${label}: the old page never shows alone`, result.staleMs === 0, describe(result));
  if (!removesRow) step(`${label}: nothing shifts`, result.shift === 0, describe(result));
  return result;
}


// Issue 334. The palette opens over the drawer from its Search button. A pick closes the palette, and the drawer under
// it shows the wait on `linkSelector`.
async function paletteTap(page, { item, linkSelector, arrive, label, step }) {
  const drawer = await openDrawer(page);
  await drawer.getByRole("button", { name: /^Search/ }).tap();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.waitFor({ timeout: 15_000 });
  await settled(palette, { subtree: true, filter: "all" });
  await arm(page, { scope: '[role="dialog"]', link: linkSelector, arrive });
  await palette.locator(item).tap();
  return check(await settle(page), { label, step });
}

// Issue 334. Delete in the open chat's row menu opens a draft. The row leaves at once, so the drawer's busy home link is
// the cue, and the rows under it move up.
async function deleteOpenChat(page, { chat, label, step }) {
  const drawer = await openDrawer(page);
  await drawer.locator(footerLink(chat.path)).locator("..").getByRole("button", { name: /^Actions for / }).tap();
  const remove = page.getByRole("menuitem", { name: "Delete" });
  await remove.waitFor({ timeout: 15_000 });
  await settled(page.locator('[data-slot="sheet-content"]'), { subtree: true, filter: "all" });
  await arm(page, { scope: '[role="dialog"]', link: 'a[data-home-link]', arrive: draftArrival, cue: "mark" });
  await remove.tap();
  return check(await settle(page), { label, step, removesRow: true });
}

// Undo inside the drawer while the draft is still on its way. The chat comes back and the wait ends.
async function undoWhileWaiting(page, { chat, label, step }) {
  const drawer = await openDrawer(page);
  await drawer.locator(footerLink(chat.path)).locator("..").getByRole("button", { name: /^Actions for / }).tap();
  const remove = page.getByRole("menuitem", { name: "Delete" });
  await remove.waitFor({ timeout: 15_000 });
  await settled(page.locator('[data-slot="sheet-content"]'), { subtree: true, filter: "all" });
  await remove.tap();
  const undone = await drawer.getByRole("status").filter({ hasText: "Chat deleted" }).getByRole("button", { name: "Undo" }).tap({ timeout: 2_000 }).then(() => true, () => false);
  const read = () => page.evaluate((path) => ({
    at: location.pathname + location.search,
    busy: document.querySelector('[role="dialog"] [aria-busy="true"], aside [aria-busy="true"]') !== null,
    drawer: document.querySelector('[role="dialog"]') !== null,
    composer: document.querySelector("main textarea[data-chat-composer]") !== null,
  }), chat.path);
  const end = await eventually(read, (state) => !state.busy && state.composer && !state.drawer, { timeoutMs: ARRIVAL_TIMEOUT_MS, what: "the wait to end after Undo" }).catch(read);
  step(`${label}: Undo while the draft is on its way ends the wait`, undone && !end.busy && !end.drawer, `Undo tapped ${undone}, ${JSON.stringify(end)}`);
  step(`${label}: Undo while the draft is on its way stays on the chat`, end.at === chat.path, JSON.stringify(end));
}

const footerLink = (path) => `a[href="${path}"]`;
// The thread's messages render just after the chat page mounts, so the route and its composer mark the arrival.
const chatArrival = (chat) => ({ path: chat.path, selector: "textarea[data-chat-composer]" });
const backTo = (chat) => ({ linkSelector: footerLink(chat.path), arrive: chatArrival(chat) });
const draftArrival = { draft: true, selector: "textarea[data-chat-composer]" };

async function phoneRun({ page, origin, step, shot }, { a, b, doomed, reducedChat }) {
  const phone = await page.context().browser().newContext(PHONE);
  await phone.addCookies(await page.context().cookies());
  const target = await phone.newPage();
  const errors = [];
  target.on("pageerror", (error) => errors.push(error.message));
  target.on("console", (message) => {
    if (message.type() !== "error") return;
    const where = message.location().url ? new URL(message.location().url).pathname : "";
    // A navigation through /new drops the icon link, so Chrome asks for /favicon.ico. https://github.com/aduthekaddu/orbit/issues/384
    if (where === "/favicon.ico") return;
    errors.push(`${message.text()} ${where}`.trim());
  });
  // A failed load's console text names no URL, so its location and the failing responses are kept beside it.
  const failed = [];
  target.on("response", (response) => {
    if (response.status() >= 400) failed.push(`${response.status()} ${response.request().method()} ${new URL(response.url()).pathname}${response.request().headers().rsc ? " rsc" : ""}`);
  });
  const navigations = [];
  const inFlight = new Set();
  target.on("request", (request) => {
    const headers = request.headers();
    if (headers.rsc !== "1" || headers["next-router-prefetch"] || headers["next-router-segment-prefetch"]) return;
    navigations.push(new URL(request.url()).pathname);
    inFlight.add(request);
  });
  for (const done of ["requestfinished", "requestfailed"]) target.on(done, (request) => inFlight.delete(request));
  const idle = (what) => eventually(() => inFlight.size, (size) => size === 0, { timeoutMs: ARRIVAL_TIMEOUT_MS, what });
  try {
    // A file's message link opens a chat at one message with `?m=`.
    await target.goto(`${origin}${a.path}?m=missing`);
    await target.getByText(a.marker).waitFor({ timeout: 15_000 });
    const fast = await slow(target);
    try {
      const sameChat = await openDrawer(target);
      await arm(target, { scope: '[role="dialog"]', link: footerLink(a.path), arrive: { path: a.path, closed: true } });
      await sameChat.locator(footerLink(a.path)).tap();
      const sameChatClosed = await settle(target);
      step("phone row of the chat on screen at one message closes the drawer at once", sameChatClosed.arrivedMs < NO_ROUND_TRIP_MS, `closed after ${sameChatClosed.arrivedMs}ms`);
      await idle("the open chat's link navigation to finish");

      await headerNewChat(target, "phone header New chat", step);
      await idle("the header draft to open");

      for (const [index, { name, path }] of DESTINATIONS.entries()) {
        await drawerTap(target, {
          linkSelector: footerLink(path),
          arrive: { path, heading: name },
          label: `phone ${name}`,
          step,
          shot: index === 0 ? () => shot("phone-settings-waiting", target) : null,
        });
        if (index === 0) await shot("phone-settings-arrived", target);
        await drawerTap(target, { ...backTo(a), label: `phone chat row from ${name}`, step });
      }

      // The home link names the newest chat once the page has hydrated, so it goes there without the `/` redirect.
      await drawerTap(target, { linkSelector: 'a[data-home-link]', arrive: chatArrival(b), label: "phone home link", step, redirects: true });
      const homeAgain = await openDrawer(target);
      await homeAgain.locator('a[data-home-link]').tap();
      await target.waitForFunction((path) => location.pathname === path && document.querySelector("textarea[data-chat-composer]") !== null, b.path, { timeout: ARRIVAL_TIMEOUT_MS }).catch(() => {});
      await homeAgain.waitFor({ state: "detached", timeout: ARRIVAL_TIMEOUT_MS }).catch(() => {});
      await idle("the home link navigation to finish");
      step("phone home link on the newest chat closes the drawer there", !(await homeAgain.isVisible()) && new URL(target.url()).pathname === b.path, `at ${new URL(target.url()).pathname}`);

      await drawerTap(target, { linkSelector: footerLink("/settings"), arrive: { path: "/settings", heading: "Settings" }, label: "phone Settings again", step });
      const current = await openDrawer(target);
      await arm(target, { scope: '[role="dialog"]', link: footerLink("/settings"), arrive: { path: "/settings", closed: true } });
      await current.locator(footerLink("/settings")).tap();
      const closed = await settle(target);
      step("phone link to the open page closes the drawer at once", closed.arrivedMs < NO_ROUND_TRIP_MS, `closed after ${closed.arrivedMs}ms`);
      await idle("the open page's link navigation to finish");

      const twice = await openDrawer(target);
      navigations.length = 0;
      await arm(target, { scope: '[role="dialog"]', link: footerLink(a.path), arrive: chatArrival(a) });
      await twice.locator(footerLink(a.path)).tap();
      const secondTap = await twice.locator(footerLink(a.path)).tap({ timeout: 2_000 }).then(() => true, () => false);
      const twiceResult = await settle(target);
      await idle("the double tap navigations to finish");
      const toChat = navigations.filter((path) => path === a.path).length;
      step("phone second tap on a waiting row sends no second navigation", secondTap && toChat === 1, `second tap landed ${secondTap}, ${toChat} navigation requests to the chat, ${describe(twiceResult)}`);

      const switching = await openDrawer(target);
      await arm(target, { scope: '[role="dialog"]', link: footerLink("/files"), arrive: { path: "/files", heading: "Files" } });
      await switching.locator(footerLink("/tools")).tap();
      const switchedTap = await switching.locator(footerLink("/files")).tap({ timeout: 2_000 }).then(() => true, () => false);
      if (switchedTap) {
        const switched = await settle(target);
        step("phone tap on another row while waiting opens that page", new URL(target.url()).pathname === "/files", `at ${new URL(target.url()).pathname}`);
        step("phone tap on another row while waiting keeps the wait on screen", switched.staleMs === 0, describe(switched));
      } else {
        step("phone tap on another row while waiting opens that page", false, "Files was not on screen for a second tap");
      }
      await idle("the switched navigations to finish");

      const dismissed = await openDrawer(target);
      await arm(target, { scope: '[role="dialog"]', link: footerLink(a.path), arrive: chatArrival(a) });
      await dismissed.locator(footerLink(a.path)).tap();
      await target.touchscreen.tap(PHONE.viewport.width - 20, PHONE.viewport.height / 2);
      const dismissedResult = await settle(target);
      step("phone tap outside a waiting drawer closes it before the page arrives", dismissedResult.closedEarly && !(await dismissed.isVisible()), describe(dismissedResult));
      await idle("the dismissed drawer's navigation to finish");


      await target.emulateMedia({ reducedMotion: "reduce" });
      const reduced = await drawerTap(target, { linkSelector: footerLink("/settings"), arrive: { path: "/settings", heading: "Settings" }, label: "phone reduced motion Settings", step });
      step("phone reduced motion only fades: nothing travels, scales or loops", reduced.moving.length === 0, `moving: ${reduced.moving.join(", ") || "none"}; longest running animation ${reduced.maxAnimationMs}ms`);
      await headerNewChat(target, "phone reduced motion header New chat", step);
      await idle("the reduced motion header draft to open");
      await target.emulateMedia({ reducedMotion: null });

      await drawerTap(target, { linkSelector: 'button[aria-label="New chat"]', arrive: draftArrival, label: "phone New chat", step });
      await idle("the New chat navigation to finish");
      await paletteTap(target, { item: '[cmdk-item][data-value="Settings"]', linkSelector: footerLink("/settings"), arrive: { path: "/settings", heading: "Settings" }, label: "phone palette Settings", step });
      await idle("the palette Settings navigation to finish");
      await paletteTap(target, { item: `[cmdk-item][data-value="${b.path.split("/").pop()}"]`, linkSelector: footerLink(b.path), arrive: chatArrival(b), label: "phone palette chat", step });
      await idle("the palette chat navigation to finish");
      await drawerTap(target, { ...backTo(doomed), label: "phone chat row to the chat to delete", step });
      await undoWhileWaiting(target, { chat: doomed, label: "phone delete the open chat", step });
      await idle("the Undo navigations to finish");
      await deleteOpenChat(target, { chat: doomed, label: "phone delete the open chat", step });
      await idle("the delete's navigation to finish");
      // Under reduced motion the wordmark does not shimmer, so the wait shows as its static busy color.
      await target.emulateMedia({ reducedMotion: "reduce" });
      await drawerTap(target, { ...backTo(reducedChat), label: "phone reduced motion chat row", step });
      await idle("the reduced motion chat to open");
      await deleteOpenChat(target, { chat: reducedChat, label: "phone reduced motion delete the open chat", step });
      await idle("the reduced motion delete's navigation to finish");
      await target.emulateMedia({ reducedMotion: null });
    } finally {
      await fast();
    }
    step("phone run logs no errors", errors.length === 0, `${errors.slice(0, 3).join(" | ")} | responses: ${failed.slice(0, 5).join(", ")}`);
  } finally {
    await phone.close();
  }
}

async function desktopRun({ page, origin, step }, { a }) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(origin + a.path);
  await page.getByText(a.marker).waitFor({ timeout: 15_000 });
  const fast = await slow(page);
  try {
    const desktopCheck = (result, label, input) => {
      console.log(`measure ${label}: ${describe(result)}`);
      step(`${label}: a cue shows within ${CUE_MS} ms of the ${input}`, result.cueMs !== null && result.cueMs <= CUE_MS, describe(result));
      step(`${label}: the cue stays until the page arrives`, result.dropMs === 0, describe(result));
      step(`${label}: nothing shifts`, result.shift === 0, describe(result));
    };
    await arm(page, { scope: "aside", link: footerLink("/settings"), arrive: { path: "/settings", heading: "Settings" } });
    await page.locator("aside").locator(footerLink("/settings")).click();
    desktopCheck(await settle(page), "desktop Settings", "click");

    await arm(page, { scope: "aside", link: 'button[aria-label="New chat"]', arrive: draftArrival });
    await page.locator("aside").getByRole("button", { name: "New chat" }).click();
    desktopCheck(await settle(page), "desktop New chat", "click");

    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.waitFor({ timeout: 15_000 });
    await settled(palette, { subtree: true, filter: "all" });
    await palette.getByPlaceholder("Search").fill("Files");
    await arm(page, { scope: "aside", link: footerLink("/files"), arrive: { path: "/files", heading: "Files" } });
    await page.keyboard.press("Enter");
    desktopCheck(await settle(page), "desktop palette Files", "key press");
    step("desktop palette Files: the palette closes", !(await palette.isVisible()), "palette still open");
  } finally {
    await fast();
  }
}

export default async function sidebarNavigation(context) {
  const { page, origin } = context;
  await context.useProvider();
  const stamp = Date.now().toString(36);
  const a = await seedChat(page, origin, `drawer-older-${stamp}`);
  // Deleted on the phone, so it is older than `b`, the chat the home link opens.
  const doomed = await seedChat(page, origin, `drawer-deleted-${stamp}`);
  // Deleted on the phone under reduced motion.
  const reducedChat = await seedChat(page, origin, `drawer-reduced-${stamp}`);
  const b = await seedChat(page, origin, `drawer-newer-${stamp}`);
  const removeOlderChats = seedOlderChats(a);
  try {
    await phoneRun(context, { a, b, doomed, reducedChat });
    await desktopRun(context, { a });
  } finally {
    removeOlderChats();
  }
}
