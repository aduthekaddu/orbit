import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { eventually } from "../../../../src/lib/eventually.mjs";

// Issue 320: a tap on a sidebar link must show at once that its page is on its way, on the slow phone profile
// from that issue, and keep showing it until the page arrives.
//
// "At once" is checked by order, not by a clock, because a fixed number of milliseconds on a shared runner fails on a
// slow patch (issue 462, 101 to 111 ms against 100). The cue must be on screen in the first task after the tap's click
// or key press, which only the tap's own handler can do, and it must show while the page's navigation request is held
// back, which a cue that waits for the server never does. The milliseconds are reported, and the fastest of the phone's
// drawer link taps must still land within CUE_MS, so a cost that grows with the 300 chats shows up in every tap.

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
const SLOW_NETWORK = { offline: false, latency: 400, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (200 * 1024) / 8 };
const CPU_SLOWDOWN = 4;
const CUE_MS = 100;
// A cue that waits for the server never shows while the request is held. A cue that does not wait shows in milliseconds,
// so this long only separates the two on a runner that is very slow.
const HOLD_MS = 5_000;
const REDUCED_MOTION_MAX_MS = 20;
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

// Holds the page's navigation requests from `hold()` to `release()`, so the page cannot hear from the server meanwhile.
async function holdNavigations(page) {
  let holding = false;
  let held = [];
  await page.route((url) => url.searchParams.has("_rsc"), (route) => {
    const headers = route.request().headers();
    if (holding && headers.rsc === "1" && !headers["next-router-prefetch"] && !headers["next-router-segment-prefetch"]) held.push(route);
    else route.continue().catch(() => {});
  });
  return {
    hold() {
      holding = true;
    },
    async release() {
      holding = false;
      const routes = held;
      held = [];
      await Promise.all(routes.map((route) => route.continue().catch(() => {})));
    },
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
// while it has `aria-busy` and a fill it did not have before the tap, or, with `cue: "mark"`, while an orbit mark in
// `scope` is busy. The page has arrived once the URL is `arrive.path` and `main` shows the `arrive.heading` h1 or an
// `arrive.selector` match, or, with `arrive.closed`, once the drawer is off screen. With `arrive.draft` the URL is a
// new draft's instead, whose id is not known before the tap.
function arm(page, { scope, link, arrive, cue = "link" }) {
  return page.evaluate(({ scope, link, arrive, cue }) => {
    const probe = { t0: null, activation: null, atNextTask: null, frames: [], shifts: [], maxAnimationMs: 0, from: location.pathname + location.search, arrivedAt: null };
    const fromPath = location.pathname;
    window.__probe = probe;
    const start = () => {
      probe.t0 ??= performance.now();
    };
    // The click, or the key press with no click, is what the page's handler answers. The tap's pointer events before it
    // come from the input pipeline, which the page does not control.
    const activate = () => {
      probe.activation ??= performance.now();
      setTimeout(() => {
        probe.atNextTask ??= cueShown();
      }, 0);
    };
    document.addEventListener("click", activate, { capture: true, once: true });
    document.addEventListener("keydown", activate, { capture: true, once: true });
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
    // A chat row draws its fill on the row around the link, so the link's parent counts too.
    const fills = (node) => (node ? [node, node.parentElement].map((part) => getComputedStyle(part).backgroundColor).join() : "");
    const idleFill = fills(document.querySelector(scope)?.querySelector(link));
    const busyNow = () => {
      const tapped = document.querySelector(scope)?.querySelector(link);
      const mark = document.querySelector(scope)?.querySelector('[class*="animate-orbit-x"]');
      return cue === "mark" ? onScreen(mark) : tapped?.getAttribute("aria-busy") === "true" && fills(tapped) !== idleFill && onScreen(tapped);
    };
    const cueShown = () => busyNow() || arrived();
    let last = null;
    const tick = () => {
      if (window.__probe !== probe) {
        shifts.disconnect();
        return;
      }
      if (probe.t0 !== null) {
        const t = performance.now() - probe.t0;
        const frame = {
          t: Math.round(t),
          dt: last === null ? 0 : t - last,
          drawer: onScreen(document.querySelector('[role="dialog"]')),
          busy: busyNow(),
          moved: location.pathname + location.search !== probe.from,
          arrived: arrived(),
        };
        last = t;
        if (probe.frames.length < 2000) probe.frames.push(frame);
        for (const animation of document.getAnimations()) {
          if (animation.playState !== "running") continue;
          const duration = animation.effect?.getComputedTiming().duration;
          if (typeof duration === "number") probe.maxAnimationMs = Math.max(probe.maxAnimationMs, duration);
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

// With `gate`, the navigation request stays held until the cue shows, or for HOLD_MS. Returns whether the cue showed while
// the request was held.
async function showsWhileHeld(page, gate) {
  if (!gate) return null;
  try {
    return await page.waitForFunction(() => window.__probe?.frames.some((frame) => frame.busy || frame.arrived), null, { timeout: HOLD_MS }).then(() => true, () => false);
  } finally {
    await gate.release();
  }
}

async function settle(page, gate = null) {
  const heldCue = await showsWhileHeld(page, gate);
  await page.waitForFunction(
    (after) => Boolean(window.__probe) && window.__probe.arrivedAt !== null && window.__probe.frames.some((frame) => frame.t > window.__probe.arrivedAt + after),
    AFTER_ARRIVAL_MS,
    { timeout: ARRIVAL_TIMEOUT_MS },
  );
  const result = await page.evaluate(() => {
    const probe = window.__probe;
    window.__probe = null;
    const before = probe.frames.filter((frame) => frame.t <= probe.arrivedAt);
    const closedEarly = before.some((frame) => !frame.drawer && !frame.arrived);
    const cue = before.find((frame) => frame.busy || frame.arrived);
    const clickAt = probe.activation === null ? null : probe.activation - probe.t0;
    const sum = (frames) => Math.round(frames.reduce((total, frame) => total + frame.dt, 0));
    const lastFrame = probe.frames.find((frame) => frame.t > probe.arrivedAt);
    const replaced = lastFrame ? lastFrame.t : probe.arrivedAt;
    const score = (shifts) => Math.round(shifts.reduce((total, entry) => total + entry.value, 0) * 10_000) / 10_000;
    return {
      cueMs: cue ? cue.t : null,
      // The same cue timed from the click, so the input pipeline's share of the tap is not in it.
      cueFromClickMs: cue && clickAt !== null ? Math.max(0, cue.t - Math.round(clickAt)) : null,
      atNextTask: probe.atNextTask,
      arrivedMs: probe.arrivedAt,
      // After the first cue, frames where nothing showed the wait.
      dropMs: sum(before.filter((frame) => cue && frame.t > cue.t && !frame.busy && !frame.arrived)),
      // Frames that showed the old page alone: drawer gone, URL unchanged.
      staleMs: sum(before.filter((frame) => !frame.drawer && !frame.moved && !frame.arrived)),
      // Up to the frame after the page replaced the cue. Later shifts belong to the arrived page.
      shift: score(probe.shifts.filter((entry) => entry.t <= replaced)),
      laterShift: score(probe.shifts.filter((entry) => entry.t > replaced)),
      maxAnimationMs: Math.round(probe.maxAnimationMs * 100) / 100,
      closedEarly,
    };
  });
  return { ...result, heldCue };
}

function describe(result) {
  return `cue ${result.cueMs ?? "none"}ms (${result.cueFromClickMs ?? "none"}ms from the click), next task ${result.atNextTask}, held ${result.heldCue}, arrived ${result.arrivedMs}ms, drop ${result.dropMs}ms, stale ${result.staleMs}ms, shift ${result.shift}, later shift ${result.laterShift}`;
}

async function openDrawer(page) {
  await page.getByRole("button", { name: "Open sidebar" }).tap();
  const drawer = page.getByRole("dialog", { name: "Chats" });
  await drawer.waitFor({ timeout: 15_000 });
  await page.waitForFunction(() => document.querySelector('[role="dialog"]')?.getAnimations().length === 0, null, { timeout: 15_000 });
  return drawer;
}

async function drawerTap(page, { linkSelector, arrive, label, step, gate, rowCues, shot, redirects = false }) {
  const drawer = await openDrawer(page);
  await arm(page, { scope: '[role="dialog"]', link: linkSelector, arrive });
  gate.hold();
  await drawer.locator(linkSelector).tap();
  if (shot) {
    await page.waitForFunction(() => window.__probe?.frames.some((frame) => frame.busy || (!frame.drawer && !frame.moved)), null, { timeout: 5_000 }).catch(() => {});
    await shot();
  }
  const result = check(await settle(page, gate), { label, step, redirects });
  // New chat is a button, not a link row, so it stays out of the time budget below.
  if (rowCues && linkSelector !== 'button[aria-label="New chat"]') rowCues.push(result.cueFromClickMs);
  return result;
}

// The cue shows in the first task after the click, before the page hears from the server. How long that took is reported.
function showsAtOnce(result) {
  return result.cueMs !== null && result.atNextTask === true && result.heldCue === true;
}

function check(result, { label, step, redirects = false, removesRow = false }) {
  console.log(`measure ${label}: ${describe(result)}`);
  step(`${label}: a cue shows at once, before the server answers`, showsAtOnce(result), describe(result));
  if (!redirects) step(`${label}: the cue stays until the page arrives`, result.dropMs === 0, describe(result));
  step(`${label}: the old page never shows alone`, result.staleMs === 0, describe(result));
  if (!removesRow) step(`${label}: nothing shifts`, result.shift === 0, describe(result));
  return result;
}

const settled = (locator) => locator.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => null))));

// Issue 334. The palette opens over the drawer from its Search button. A pick closes the palette, and the drawer under
// it shows the wait on `linkSelector`.
async function paletteTap(page, { item, linkSelector, arrive, label, step, gate }) {
  const drawer = await openDrawer(page);
  await drawer.getByRole("button", { name: /^Search/ }).tap();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.waitFor({ timeout: 15_000 });
  await settled(palette);
  await arm(page, { scope: '[role="dialog"]', link: linkSelector, arrive });
  gate.hold();
  await palette.locator(item).tap();
  return check(await settle(page, gate), { label, step });
}

// Issue 334. Delete in the open chat's row menu opens a draft. The row leaves at once, so the drawer's orbit mark is
// the cue, and the rows under it move up.
async function deleteOpenChat(page, { chat, label, step, gate }) {
  const drawer = await openDrawer(page);
  await drawer.locator(footerLink(chat.path)).locator("..").getByRole("button", { name: /^Actions for / }).tap();
  const remove = page.getByRole("menuitem", { name: "Delete" });
  await remove.waitFor({ timeout: 15_000 });
  await settled(page.locator('[data-slot="sheet-content"]'));
  await arm(page, { scope: '[role="dialog"]', link: 'a[data-home-link]', arrive: draftArrival, cue: "mark" });
  gate.hold();
  await remove.tap();
  return check(await settle(page, gate), { label, step, removesRow: true });
}

// Undo inside the drawer while the draft is still on its way. The chat comes back and the wait ends.
async function undoWhileWaiting(page, { chat, label, step, gate }) {
  const drawer = await openDrawer(page);
  await drawer.locator(footerLink(chat.path)).locator("..").getByRole("button", { name: /^Actions for / }).tap();
  const remove = page.getByRole("menuitem", { name: "Delete" });
  await remove.waitFor({ timeout: 15_000 });
  await settled(page.locator('[data-slot="sheet-content"]'));
  // The draft's request is held until Undo has been tapped, so the draft cannot arrive first on a slow runner.
  gate.hold();
  await remove.tap();
  const undone = await drawer.getByRole("status").filter({ hasText: "Chat deleted" }).getByRole("button", { name: "Undo" }).tap({ timeout: ARRIVAL_TIMEOUT_MS }).then(() => true, () => false);
  await gate.release();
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

async function phoneRun({ page, origin, step, shot }, { a, b, doomed }) {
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
  const gate = await holdNavigations(target);
  // The cue of each tap on a drawer link row, from the click. The rows share one code path and one 300-chat sidebar, so a
  // slow patch lifts some of them and a cost that grows with the chats lifts all of them.
  const rowCues = [];
  try {
    // A file's message link opens a chat at one message with `?m=`.
    await target.goto(`${origin}${a.path}?m=missing`);
    await target.getByText(a.marker).waitFor({ timeout: 15_000 });
    const fast = await slow(target);
    try {
      const sameChat = await openDrawer(target);
      await arm(target, { scope: '[role="dialog"]', link: footerLink(a.path), arrive: { path: a.path, closed: true } });
      gate.hold();
      await sameChat.locator(footerLink(a.path)).tap();
      const sameChatClosed = await settle(target, gate);
      step("phone row of the chat on screen at one message closes the drawer before the server answers", sameChatClosed.heldCue === true, `closed after ${sameChatClosed.arrivedMs}ms, held ${sameChatClosed.heldCue}`);
      await idle("the open chat's link navigation to finish");

      for (const [index, { name, path }] of DESTINATIONS.entries()) {
        await drawerTap(target, {
          linkSelector: footerLink(path),
          arrive: { path, heading: name },
          label: `phone ${name}`,
          step,
          gate,
          rowCues,
          shot: index === 0 ? () => shot("phone-settings-waiting", target) : null,
        });
        if (index === 0) await shot("phone-settings-arrived", target);
        await drawerTap(target, { ...backTo(a), label: `phone chat row from ${name}`, step, gate, rowCues });
      }

      // The home link names the newest chat once the page has hydrated, so it goes there without the `/` redirect.
      await drawerTap(target, { linkSelector: 'a[data-home-link]', arrive: chatArrival(b), label: "phone home link", step, gate, rowCues, redirects: true });
      const homeAgain = await openDrawer(target);
      await homeAgain.locator('a[data-home-link]').tap();
      await target.waitForFunction((path) => location.pathname === path && document.querySelector("textarea[data-chat-composer]") !== null, b.path, { timeout: ARRIVAL_TIMEOUT_MS }).catch(() => {});
      await homeAgain.waitFor({ state: "detached", timeout: ARRIVAL_TIMEOUT_MS }).catch(() => {});
      await idle("the home link navigation to finish");
      step("phone home link on the newest chat closes the drawer there", !(await homeAgain.isVisible()) && new URL(target.url()).pathname === b.path, `at ${new URL(target.url()).pathname}`);

      await drawerTap(target, { linkSelector: footerLink("/settings"), arrive: { path: "/settings", heading: "Settings" }, label: "phone Settings again", step, gate, rowCues });
      const current = await openDrawer(target);
      await arm(target, { scope: '[role="dialog"]', link: footerLink("/settings"), arrive: { path: "/settings", closed: true } });
      gate.hold();
      await current.locator(footerLink("/settings")).tap();
      const closed = await settle(target, gate);
      step("phone link to the open page closes the drawer before the server answers", closed.heldCue === true, `closed after ${closed.arrivedMs}ms, held ${closed.heldCue}`);
      await idle("the open page's link navigation to finish");

      const twice = await openDrawer(target);
      navigations.length = 0;
      await arm(target, { scope: '[role="dialog"]', link: footerLink(a.path), arrive: chatArrival(a) });
      // The request is held until the second tap has landed, so the page cannot arrive first on a slow runner.
      gate.hold();
      await twice.locator(footerLink(a.path)).tap();
      const secondTap = await twice.locator(footerLink(a.path)).tap({ timeout: ARRIVAL_TIMEOUT_MS }).then(() => true, () => false);
      await gate.release();
      const twiceResult = await settle(target);
      await idle("the double tap navigations to finish");
      const toChat = navigations.filter((path) => path === a.path).length;
      step("phone second tap on a waiting row sends no second navigation", secondTap && toChat === 1, `second tap landed ${secondTap}, ${toChat} navigation requests to the chat, ${describe(twiceResult)}`);

      const switching = await openDrawer(target);
      await arm(target, { scope: '[role="dialog"]', link: footerLink("/files"), arrive: { path: "/files", heading: "Files" } });
      gate.hold();
      await switching.locator(footerLink("/tools")).tap();
      const switchedTap = await switching.locator(footerLink("/files")).tap({ timeout: ARRIVAL_TIMEOUT_MS }).then(() => true, () => false);
      await gate.release();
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
      gate.hold();
      await dismissed.locator(footerLink(a.path)).tap();
      await target.touchscreen.tap(PHONE.viewport.width - 20, PHONE.viewport.height / 2);
      await gate.release();
      const dismissedResult = await settle(target);
      step("phone tap outside a waiting drawer closes it before the page arrives", dismissedResult.closedEarly && !(await dismissed.isVisible()), describe(dismissedResult));
      await idle("the dismissed drawer's navigation to finish");


      await target.emulateMedia({ reducedMotion: "reduce" });
      const reduced = await drawerTap(target, { linkSelector: footerLink("/settings"), arrive: { path: "/settings", heading: "Settings" }, label: "phone reduced motion Settings", step, gate, rowCues });
      step(`phone reduced motion runs no animation of ${REDUCED_MOTION_MAX_MS} ms or more`, reduced.maxAnimationMs < REDUCED_MOTION_MAX_MS, `longest running animation ${reduced.maxAnimationMs}ms`);
      await target.emulateMedia({ reducedMotion: null });

      await drawerTap(target, { linkSelector: 'button[aria-label="New chat"]', arrive: draftArrival, label: "phone New chat", step, gate });
      await idle("the New chat navigation to finish");
      await paletteTap(target, { item: '[cmdk-item][data-value="Settings"]', linkSelector: footerLink("/settings"), arrive: { path: "/settings", heading: "Settings" }, label: "phone palette Settings", step, gate });
      await idle("the palette Settings navigation to finish");
      await paletteTap(target, { item: `[cmdk-item][data-value="${b.path.split("/").pop()}"]`, linkSelector: footerLink(b.path), arrive: chatArrival(b), label: "phone palette chat", step, gate });
      await idle("the palette chat navigation to finish");
      await drawerTap(target, { ...backTo(doomed), label: "phone chat row to the chat to delete", step, gate, rowCues });
      await undoWhileWaiting(target, { chat: doomed, label: "phone delete the open chat", step, gate });
      await idle("the Undo navigations to finish");
      await deleteOpenChat(target, { chat: doomed, label: "phone delete the open chat", step, gate });
      await idle("the delete's navigation to finish");
      const cues = rowCues.filter((ms) => ms !== null).sort((x, y) => x - y);
      step(`phone drawer links: the fastest of ${rowCues.length} cues shows within ${CUE_MS} ms of the click`, cues.length > 0 && cues[0] <= CUE_MS, `${cues.length} cues, from the click in ms: ${cues.join(", ")}`);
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
  const gate = await holdNavigations(page);
  const fast = await slow(page);
  try {
    const desktopCheck = (result, label) => {
      console.log(`measure ${label}: ${describe(result)}`);
      step(`${label}: a cue shows at once, before the server answers`, showsAtOnce(result), describe(result));
      step(`${label}: the cue stays until the page arrives`, result.dropMs === 0, describe(result));
      step(`${label}: nothing shifts`, result.shift === 0, describe(result));
    };
    await arm(page, { scope: "aside", link: footerLink("/settings"), arrive: { path: "/settings", heading: "Settings" } });
    gate.hold();
    await page.locator("aside").locator(footerLink("/settings")).click();
    desktopCheck(await settle(page, gate), "desktop Settings");

    await arm(page, { scope: "aside", link: 'button[aria-label="New chat"]', arrive: draftArrival });
    gate.hold();
    await page.locator("aside").getByRole("button", { name: "New chat" }).click();
    desktopCheck(await settle(page, gate), "desktop New chat");

    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.waitFor({ timeout: 15_000 });
    await settled(palette);
    await palette.getByPlaceholder("Search").fill("Files");
    await arm(page, { scope: "aside", link: footerLink("/files"), arrive: { path: "/files", heading: "Files" } });
    gate.hold();
    await page.keyboard.press("Enter");
    desktopCheck(await settle(page, gate), "desktop palette Files");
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
  const b = await seedChat(page, origin, `drawer-newer-${stamp}`);
  const removeOlderChats = seedOlderChats(a);
  try {
    await phoneRun(context, { a, b, doomed });
    await desktopRun(context, { a });
  } finally {
    removeOlderChats();
  }
}
