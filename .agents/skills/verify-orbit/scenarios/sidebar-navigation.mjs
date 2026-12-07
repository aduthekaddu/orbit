import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { eventually } from "../../../../src/lib/eventually.mjs";

// Issue 320: a tap on a sidebar link must show at once that its page is on its way, on the slow phone profile
// from that issue, and keep showing it until the page arrives.
//
// Issue 462: a fixed 100 ms from the first pointer event failed by 1 to 11 ms on a loaded runner with no product change.
// That clock also ran through the test tool's input dispatch and every wait behind another task or process. So each
// cue step checks two things apart:
// - Order. The page's navigation request for the tap is held until the cue has shown, and the cue must show in the
//   first frame after the click or key press. A cue that waits for the server, or comes a frame late, fails on any
//   machine. A step also fails when the expected request was not held, which would let a cue pass untested.
// - Speed. The main thread's own work from the start of processing the click or key press to the paint that shows the
//   cue, from the Event Timing entry of that event, must stay within CUE_MS on the reference machine. A synthetic
//   workload timed on the same page just before the tap, under the same throttle, scales the limit to the machine.

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
const SLOW_NETWORK = { offline: false, latency: 400, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (200 * 1024) / 8 };
const CPU_SLOWDOWN = 4;
const CUE_MS = 100;
// What the calibration workload takes on the reference machine under the CPU_SLOWDOWN throttle, in ms, for the phone and
// the desktop page. The reference is this repository's development host with a load average under 2. The limit of a tap
// is CUE_MS times the tap's own calibration over this, so a machine that is twice as slow gets twice the time.
const CALIBRATION_REF_MS = { phone: 28, desktop: 16 };
// The limit, in the same terms, of the two taps that close the drawer on a link to the open page, which is what they were held to before.
const CLOSE_MS = 400;
// Of the phone's drawer link rows, more than this share must meet the limit, so a slow patch passes and a cost on most rows does not.
const ROWS_WITHIN_LIMIT = 1 / 2;
// An action with one control takes the fastest of this many taps. Contention only adds time, so the fastest tap is the cost.
const TAPS = 3;
// How long the scenario holds a navigation request, and waits for the frame, the cue or the request itself. It is
// separate from how long the cue took: a cue that does not wait shows in milliseconds.
const HOLD_MS = 10_000;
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

const TIMED_OUT = Symbol("timed out");
// Resolves to TIMED_OUT when `ms` pass first.
const within = (ms, promise) => Promise.race([promise, new Promise((resolve) => AbortSignal.timeout(ms).addEventListener("abort", () => resolve(TIMED_OUT)))]);

const isNavigationUrl = (url) => url.searchParams.has("_rsc");

// Holds the navigation request a tap asks for, from `during()` until it ends, so the page cannot hear from the server
// meanwhile. `expected` is { path } for one request by its pathname, { any: true } for every navigation request, or
// { none: true } for a tap that needs no request, which is held for nothing and fails if one is sent.
async function holdNavigations(page) {
  let expected = null;
  let held = [];
  let seen = [];
  let routeErrors = [];
  let onHeld = null;
  const handler = (route) => {
    const request = route.request();
    const headers = request.headers();
    const navigation = headers.rsc === "1" && !headers["next-router-prefetch"] && !headers["next-router-segment-prefetch"];
    const path = new URL(request.url()).pathname;
    if (expected !== null && navigation) seen.push(path);
    const wanted = expected !== null && navigation && (expected.any === true || expected.path === path);
    if (!wanted) {
      route.continue().catch((error) => routeErrors.push(`continue ${path}: ${String(error).split("\n")[0]}`));
      return;
    }
    held.push({ route, request, path });
    onHeld?.();
  };
  await page.route(isNavigationUrl, handler);

  async function release() {
    const routes = held;
    const outcome = { requests: routes.map((entry) => entry.request), seen, routeErrors };
    expected = null;
    held = [];
    seen = [];
    routeErrors = [];
    onHeld = null;
    await Promise.all(routes.map((entry) => entry.route.continue().catch((error) => outcome.routeErrors.push(`release ${entry.path}: ${String(error).split("\n")[0]}`))));
    return outcome;
  }

  return {
    async during(wanted, run) {
      expected = wanted;
      held = [];
      seen = [];
      routeErrors = [];
      try {
        return await run();
      } finally {
        await release();
      }
    },
    // True once a request was held, or false when HOLD_MS passes without one.
    async intercepted() {
      if (held.length > 0) return true;
      const request = new Promise((resolve) => {
        onHeld = () => resolve(true);
      });
      return (await within(HOLD_MS, request)) === true;
    },
    release,
    close: () => page.unroute(isNavigationUrl, handler),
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



// A fixed main-thread workload: a numeric loop and 300 rows built, styled and laid out. It runs on the tapped page, under
// the throttle, so how long it takes says how slow the machine is for that tap. The median of nine runs shrugs off one
// run that landed in a pause of the throttle.
function calibrate(page) {
  return page.evaluate(() => {
    const run = () => {
      const start = performance.now();
      let sum = 0;
      for (let index = 0; index < 300_000; index++) sum += Math.sqrt(index);
      const host = document.createElement("div");
      host.style.cssText = "position:fixed;left:-9999px;top:0;width:200px";
      for (let index = 0; index < 300; index++) {
        const row = document.createElement("a");
        row.className = "text-sm";
        row.textContent = `row ${index}`;
        host.append(row);
      }
      document.body.append(host);
      host.getBoundingClientRect();
      host.remove();
      return performance.now() - start + (sum < 0 ? 1 : 0);
    };
    const runs = Array.from({ length: 9 }, run).sort((a, b) => a - b);
    return Math.round(runs[4] * 10) / 10;
  });
}

// Starts a per-frame record and calibrates. The tap is the next `click` or `keydown`. `link` is the tapped link inside
// `scope`, which is "chats" for the phone's Chats drawer or a selector. The cue is, by `cue`:
// - "link": the link has `aria-busy` and a fill it did not have before the tap, and is on screen.
// - "mark": an orbit mark in `scope` is busy and on screen.
// - "closed": the drawer is off screen on the page `arrive` names.
// The page has arrived once the URL is `arrive.path` and `main` shows the `arrive.heading` h1 or an `arrive.selector`
// match, or, with `arrive.closed`, once the drawer is off screen. With `arrive.draft` the URL is a new draft's instead,
// whose id is not known before the tap.
async function arm(page, { scope, link, arrive, cue = "link" }) {
  const calibrationMs = await calibrate(page);
  const profile = page.viewportSize().width < 600 ? "phone" : "desktop";
  await page.evaluate(({ scope, link, arrive, cue, calibrationMs, profile }) => {
    const probe = {
      t0: null,
      activation: null,
      activationType: null,
      activationStamp: null,
      firstFrame: null,
      timings: [],
      frames: [],
      shifts: [],
      maxAnimationMs: 0,
      from: location.pathname + location.search,
      arrivedAt: null,
      calibrationMs,
      profile,
      idle: null,
    };
    const fromPath = location.pathname;
    window.__probe = probe;
    const ending = new AbortController();
    const chatsDrawer = () => [...document.querySelectorAll('[role="dialog"]')].find((dialog) => document.getElementById(dialog.getAttribute("aria-labelledby") ?? "")?.textContent.trim() === "Chats") ?? null;
    const root = () => (scope === "chats" ? chatsDrawer() : document.querySelector(scope));
    // On screen and drawn: a box inside the viewport is not enough, an element can be hidden or transparent with one.
    const visible = (node) => {
      if (!node?.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return false;
      const box = node.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight;
    };
    const drawerOpen = () => visible(chatsDrawer());
    const atDraft = () => /^\/c\/[0-9a-f-]{36}$/.test(location.pathname) && location.search === "?new" && location.pathname !== fromPath;
    const arrived = () => {
      if (arrive.draft ? !atDraft() : location.pathname !== arrive.path) return false;
      if (arrive.closed) return !drawerOpen();
      const main = document.querySelector("main");
      if (!main) return false;
      if (arrive.heading) return [...main.querySelectorAll("h1")].some((h1) => h1.textContent.trim() === arrive.heading);
      return main.querySelector(arrive.selector) !== null;
    };
    // A chat row draws its fill on the row around the link, so the link's parent counts too.
    const fills = (node) => (node ? [node, node.parentElement].map((part) => getComputedStyle(part).backgroundColor).join() : "");
    const idleFill = fills(root()?.querySelector(link));
    const mark = () => [...(root()?.querySelectorAll('[class*="animate-orbit-x"]') ?? [])].find(visible) ?? null;
    const busyNow = () => {
      if (cue === "mark") return mark() !== null;
      if (cue === "closed") return false;
      const tapped = root()?.querySelector(link);
      return tapped?.getAttribute("aria-busy") === "true" && fills(tapped) !== idleFill && visible(tapped);
    };
    const cueShown = () => busyNow() || arrived();
    // Before the tap the target must be there, and must not show the cue already.
    probe.idle = { found: cue === "mark" ? root() !== null : cue === "closed" ? drawerOpen() : visible(root()?.querySelector(link)), showing: cueShown() };

    const start = () => {
      probe.t0 ??= performance.now();
    };
    // The click, or the key press with no click, is what the page's handler answers. The pointer events before it come
    // from the input pipeline, which the page does not control.
    const activate = (event) => {
      if (probe.activation !== null) return;
      probe.activation = performance.now();
      probe.activationType = event.type;
      probe.activationStamp = event.timeStamp;
    };
    for (const type of ["pointerdown", "touchstart", "keydown"]) document.addEventListener(type, start, { capture: true, once: true, signal: ending.signal });
    for (const type of ["click", "keydown"]) document.addEventListener(type, activate, { capture: true, signal: ending.signal });
    const timing = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) probe.timings.push({ name: entry.name, startTime: entry.startTime, processingStart: entry.processingStart, processingEnd: entry.processingEnd, duration: entry.duration });
    });
    timing.observe({ type: "event", durationThreshold: 16 });
    const shifts = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (probe.t0 !== null) probe.shifts.push({ t: entry.startTime - probe.t0, value: entry.value });
    });
    shifts.observe({ type: "layout-shift" });
    let last = null;
    const tick = () => {
      const frameStart = performance.now();
      if (window.__probe !== probe) {
        shifts.disconnect();
        timing.disconnect();
        ending.abort();
        return;
      }
      const busy = busyNow();
      const done = arrived();
      // The first frame after the click. The message task runs once this frame's callbacks and rendering update are done.
      // This frame skips the animation scan below, so the probe adds little to the span it measures.
      const first = probe.activation !== null && probe.firstFrame === null;
      if (first) {
        probe.firstFrame = { cue: busy || done, at: frameStart - probe.activation };
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
          probe.firstFrame.renderMs = performance.now() - frameStart;
          channel.port1.close();
        };
        channel.port2.postMessage(null);
      }
      if (probe.t0 !== null) {
        const now = performance.now();
        const t = now - probe.t0;
        const frame = {
          t: Math.round(t),
          dt: last === null ? 0 : t - last,
          // A frame from before the click can never show the cue.
          afterClick: probe.activation !== null && now >= probe.activation,
          drawer: drawerOpen(),
          busy,
          moved: location.pathname + location.search !== probe.from,
          arrived: done,
        };
        last = t;
        if (probe.frames.length < 2000) probe.frames.push(frame);
        if (!first) {
          for (const animation of document.getAnimations()) {
            if (animation.playState !== "running") continue;
            const duration = animation.effect?.getComputedTiming().duration;
            if (typeof duration === "number") probe.maxAnimationMs = Math.max(probe.maxAnimationMs, duration);
          }
        }
        if (frame.arrived && probe.arrivedAt === null) probe.arrivedAt = frame.t;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, { scope, link, arrive, cue, calibrationMs, profile });
}

// Frames keep recording this long after arrival, so the drawer's exit animation and late layout-shift reports count.
const AFTER_ARRIVAL_MS = 250;

// Keeps the tap's navigation request held until the first frame, the cue and the request have each been seen, or HOLD_MS
// has passed for one of them, then releases it, and says what it saw. `closed` taps wait for the drawer to close instead
// of for a cue.
async function observeHold(page, gate, { closed, expected }) {
  const seen = { frames: false, closedWhileHeld: null, held: null };
  try {
    seen.frames = await page.waitForFunction(() => window.__probe?.firstFrame != null, null, { timeout: HOLD_MS }).then(() => true, () => false);
    if (seen.frames && closed) {
      seen.closedWhileHeld = await page.waitForFunction(() => window.__probe.frames.some((frame) => frame.afterClick && frame.arrived), null, { timeout: HOLD_MS }).then(() => true, () => false);
    }
    seen.held = expected.none === true ? null : await gate.intercepted();
  } finally {
    seen.outcome = await gate.release();
  }
  return seen;
}

async function settle(page, gate = null, { closed = false, expected = null } = {}) {
  const hold = gate ? await observeHold(page, gate, { closed, expected }) : null;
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
    // Only a frame after the click can be the cue.
    const cue = before.find((frame) => frame.afterClick && (frame.busy || frame.arrived));
    const sum = (frames) => Math.round(frames.reduce((total, frame) => total + frame.dt, 0));
    const lastFrame = probe.frames.find((frame) => frame.t > probe.arrivedAt);
    const replaced = lastFrame ? lastFrame.t : probe.arrivedAt;
    const score = (shifts) => Math.round(shifts.reduce((total, entry) => total + entry.value, 0) * 10_000) / 10_000;
    // The tap's own Event Timing entry. Processing starts after the event waited its turn, and the presentation is the
    // paint after it, so the input pipeline and the queue before the handler are outside the span.
    const entry = probe.timings.find((item) => item.name === probe.activationType && Math.abs(item.startTime - probe.activationStamp) < 1);
    return {
      cueMs: cue ? cue.t : null,
      workMs: entry && probe.firstFrame?.renderMs !== undefined ? Math.round(entry.processingEnd - entry.processingStart + probe.firstFrame.renderMs) : null,
      calibrationMs: probe.calibrationMs,
      profile: probe.profile,
      processingMs: entry ? Math.round(entry.processingEnd - entry.processingStart) : null,
      renderMs: probe.firstFrame?.renderMs === undefined ? null : Math.round(probe.firstFrame.renderMs),
      idle: probe.idle,
      firstFrame: probe.firstFrame,
      clicked: probe.activation !== null,
      arrivedMs: probe.arrivedAt,
      // After the first cue, frames where nothing showed the wait.
      dropMs: sum(before.filter((frame) => cue && frame.t > cue.t && !frame.busy && !frame.arrived)),
      // Frames that showed the old page alone: drawer gone, URL unchanged.
      staleMs: sum(before.filter((frame) => !frame.drawer && !frame.moved && !frame.arrived)),
      // Up to the frame after the page replaced the cue. Later shifts belong to the arrived page.
      shift: score(probe.shifts.filter((item) => item.t <= replaced)),
      laterShift: score(probe.shifts.filter((item) => item.t > replaced)),
      maxAnimationMs: Math.round(probe.maxAnimationMs * 100) / 100,
      closedEarly,
    };
  });
  const status = hold ? await requestStatus(hold.outcome.requests) : null;
  return { ...result, hold, status };
}

// The held requests' answers, once released. A request with no response, or an error status, is a failed request.
async function requestStatus(requests) {
  const answers = await Promise.all(requests.map(async (request) => {
    const response = await within(HOLD_MS, request.response());
    return response === TIMED_OUT ? "no answer" : response === null ? `failed: ${request.failure()?.errorText ?? "no response"}` : response.status() >= 400 ? `status ${response.status()}` : "ok";
  }));
  return answers.filter((answer) => answer !== "ok");
}

function limitOf(result, base = CUE_MS) {
  return Math.round((base * result.calibrationMs) / CALIBRATION_REF_MS[result.profile]);
}

function describe(result) {
  const held = result.hold === null ? "not held" : `held ${result.hold.held}, saw [${result.hold.outcome.seen.join(", ")}]`;
  return `work ${result.workMs ?? "under 16"}ms (processing ${result.processingMs}, render ${result.renderMs}) of ${limitOf(result)}ms (calibration ${result.calibrationMs}ms, ${result.profile}), first frame ${result.firstFrame ? (result.firstFrame.cue ? "cue" : "no cue") : "none"}, ${held}, cue ${result.cueMs ?? "none"}ms from the pointer, arrived ${result.arrivedMs}ms, drop ${result.dropMs}ms, stale ${result.staleMs}ms, shift ${result.shift}, later shift ${result.laterShift}`;
}

// Why the cue did not show before the server answered, or null when it did. `expected` is what the gate was told to hold.
function orderProblem(result, expected, { closed = false } = {}) {
  if (!result.idle.found) return "the cue's target was not on screen before the tap";
  if (result.idle.showing) return "the cue was already showing before the tap";
  if (!result.clicked || result.firstFrame === null || !result.hold?.frames) return "no frames were produced after the tap";
  const { seen, routeErrors } = result.hold.outcome;
  if (expected.path !== undefined && !result.hold.held) return `no request was held: expected a navigation request to ${expected.path}, saw ${seen.join(", ") || "none"}`;
  if (expected.none === true && seen.length > 0) return `no request was expected, but ${seen.join(", ")} was sent`;
  if (routeErrors.length > 0) return `a held request could not be released: ${routeErrors.join("; ")}`;
  if (result.status.length > 0) return `the request failed: ${result.status.join(", ")}`;
  if (closed) return result.hold.closedWhileHeld ? null : "the drawer was not closed before the server answered";
  return result.firstFrame.cue ? null : "no cue in the first frame after the tap";
}

// The step's time limit: the tap's work against the limit the calibration allows.
function workProblem(result, base = CUE_MS) {
  if (!result.clicked || result.firstFrame === null) return "no frames were produced after the tap";
  return result.workMs === null || result.workMs <= limitOf(result, base) ? null : `${result.workMs}ms of work, limit ${limitOf(result, base)}ms`;
}

async function openDrawer(page) {
  await page.getByRole("button", { name: "Open sidebar" }).tap();
  const drawer = page.getByRole("dialog", { name: "Chats" });
  await drawer.waitFor({ timeout: 15_000 });
  await page.waitForFunction(() => document.querySelector('[role="dialog"]')?.getAnimations().length === 0, null, { timeout: 15_000 });
  return drawer;
}

// `results` is one tap, or the TAPS taps of an action that takes the best of them. `samples` takes the work check of a
// drawer link row, which is judged with the other rows. A step of its own otherwise.
function check(results, { label, step, expected, closed = false, samples = null, redirects = false, removesRow = false }) {
  const taps = [].concat(results);
  taps.forEach((result, index) => console.log(`measure ${label}${taps.length > 1 ? ` (tap ${index + 1})` : ""}: ${describe(result)}`));
  const order = taps.map((result) => orderProblem(result, expected, { closed })).find((problem) => problem !== null) ?? null;
  step(`${label}: a cue shows before the server answers`, order === null, order ?? describe(taps[0]));
  const best = taps.reduce((fast, result) => ((result.workMs ?? 0) < (fast.workMs ?? 0) ? result : fast));
  const work = workProblem(best);
  const detail = work === null ? describe(best) : `${work}${taps.length > 1 ? `; work of the ${taps.length} taps: ${taps.map((result) => result.workMs).join(", ")}ms` : ""}`;
  if (samples) samples.push({ label, ok: work === null, detail });
  else step(`${label}: the cue's main-thread work is within the limit`, work === null, detail);
  if (!redirects) step(`${label}: the cue stays until the page arrives`, taps.every((result) => result.dropMs === 0), taps.map(describe).join(" | "));
  step(`${label}: the old page never shows alone`, taps.every((result) => result.staleMs === 0), taps.map(describe).join(" | "));
  if (!removesRow) step(`${label}: nothing shifts`, taps.every((result) => result.shift === 0), taps.map(describe).join(" | "));
  return best;
}

// The share of rows that must meet the limit.
function checkRows(samples, step) {
  const ok = samples.filter((sample) => sample.ok).length;
  const needed = Math.floor(samples.length * ROWS_WITHIN_LIMIT) + 1;
  step(`phone drawer links: most of the ${samples.length} taps have main-thread work within the limit`, samples.length > 0 && ok >= needed, `${ok} of ${samples.length} within, ${needed} needed: ${samples.filter((sample) => !sample.ok).map((sample) => `${sample.label} ${sample.detail}`).join("; ") || "all"}`);
}

async function tapDrawer(page, { linkSelector, arrive, gate, expected, shot }) {
  const drawer = await openDrawer(page);
  await arm(page, { scope: "chats", link: linkSelector, arrive });
  return gate.during(expected, async () => {
    await drawer.locator(linkSelector).tap();
    if (shot) {
      await page.waitForFunction(() => window.__probe?.frames.some((frame) => frame.afterClick && (frame.busy || (!frame.drawer && !frame.moved))), null, { timeout: 5_000 }).catch(() => {});
      await shot();
    }
    return settle(page, gate, { expected });
  });
}

const drawerTap = async (page, options) => check(await tapDrawer(page, options), options);

const settled = (locator) => locator.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => null))));

// Issue 334. The palette opens over the drawer from its Search button. A pick closes the palette, and the drawer under
// it shows the wait on `linkSelector`.
async function tapPalette(page, { item, linkSelector, arrive, gate, expected }) {
  const drawer = await openDrawer(page);
  await drawer.getByRole("button", { name: /^Search/ }).tap();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.waitFor({ timeout: 15_000 });
  await settled(palette);
  await arm(page, { scope: "chats", link: linkSelector, arrive });
  return gate.during(expected, async () => {
    await palette.locator(item).tap();
    return settle(page, gate, { expected });
  });
}

// Issue 334. Delete in the open chat's row menu opens a draft. The row leaves at once, so the drawer's orbit mark is
// the cue, and the rows under it move up.
async function tapDelete(page, { chat, gate, expected }) {
  const drawer = await openDrawer(page);
  await drawer.locator(footerLink(chat.path)).locator("..").getByRole("button", { name: /^Actions for / }).tap();
  const remove = page.getByRole("menuitem", { name: "Delete" });
  await remove.waitFor({ timeout: 15_000 });
  await settled(page.locator('[data-slot="sheet-content"]'));
  await arm(page, { scope: "chats", link: "a[data-home-link]", arrive: draftArrival, cue: "mark" });
  return gate.during(expected, async () => {
    await remove.tap();
    return settle(page, gate, { expected });
  });
}

// Undo inside the drawer while the draft is still on its way. The chat comes back and the wait ends. The draft's request
// is held until Undo has been tapped, so the draft cannot arrive first on a slow runner.
async function undoWhileWaiting(page, { chat, label, step, gate }) {
  const drawer = await openDrawer(page);
  await drawer.locator(footerLink(chat.path)).locator("..").getByRole("button", { name: /^Actions for / }).tap();
  const remove = page.getByRole("menuitem", { name: "Delete" });
  await remove.waitFor({ timeout: 15_000 });
  await settled(page.locator('[data-slot="sheet-content"]'));
  const undone = await gate.during({ path: "/new" }, async () => {
    await remove.tap();
    return drawer.getByRole("status").filter({ hasText: "Chat deleted" }).getByRole("button", { name: "Undo" }).tap({ timeout: HOLD_MS }).then(() => true, () => false);
  });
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
const draftArrival = { draft: true, selector: "textarea[data-chat-composer]" };
// The row to a chat is a link to it, and the page it opens is the chat's.
const backTo = (chat) => ({ linkSelector: footerLink(chat.path), arrive: chatArrival(chat), expected: { path: chat.path } });

// The two taps on a link to the page already on screen. The drawer closes at once and the page navigates as before, so the
// drawer must be off screen while that request is held, not just show a busy fill on the row.
function checkClosing(result, label, expected, step) {
  console.log(`measure ${label}: ${describe(result)}`);
  const order = orderProblem(result, expected, { closed: true });
  step(`${label}: the drawer closes before the server answers`, order === null, order ?? describe(result));
  const work = workProblem(result, CLOSE_MS);
  step(`${label}: the tap's main-thread work is within the limit`, work === null, work ?? describe(result));
}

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
  // The work check of each tap on a drawer link row. The rows share one code path and one 300-chat sidebar, so a slow
  // patch lifts a few of them and a cost that grows with the chats lifts all of them.
  const rows = [];
  try {
    // A file's message link opens a chat at one message with `?m=`.
    await target.goto(`${origin}${a.path}?m=missing`);
    await target.getByText(a.marker).waitFor({ timeout: 15_000 });
    const fast = await slow(target);
    try {
      const sameChat = await openDrawer(target);
      await arm(target, { scope: "chats", link: footerLink(a.path), arrive: { path: a.path, closed: true }, cue: "closed" });
      const sameChatExpected = { path: a.path };
      const sameChatClosed = await gate.during(sameChatExpected, async () => {
        await sameChat.locator(footerLink(a.path)).tap();
        return settle(target, gate, { closed: true, expected: sameChatExpected });
      });
      checkClosing(sameChatClosed, "phone row of the chat on screen at one message", sameChatExpected, step);
      await idle("the open chat's link navigation to finish");

      for (const [index, { name, path }] of DESTINATIONS.entries()) {
        await drawerTap(target, {
          linkSelector: footerLink(path),
          arrive: { path, heading: name },
          label: `phone ${name}`,
          step,
          gate,
          expected: { path },
          samples: rows,
          shot: index === 0 ? () => shot("phone-settings-waiting", target) : null,
        });
        if (index === 0) await shot("phone-settings-arrived", target);
        await drawerTap(target, { ...backTo(a), label: `phone chat row from ${name}`, step, gate, samples: rows });
      }

      // The home link names the newest chat once the page has hydrated, so it goes there without the `/` redirect.
      await drawerTap(target, { linkSelector: 'a[data-home-link]', arrive: chatArrival(b), label: "phone home link", step, gate, expected: { path: b.path }, samples: rows, redirects: true });
      const homeAgain = await openDrawer(target);
      await homeAgain.locator('a[data-home-link]').tap();
      await target.waitForFunction((path) => location.pathname === path && document.querySelector("textarea[data-chat-composer]") !== null, b.path, { timeout: ARRIVAL_TIMEOUT_MS }).catch(() => {});
      await homeAgain.waitFor({ state: "detached", timeout: ARRIVAL_TIMEOUT_MS }).catch(() => {});
      await idle("the home link navigation to finish");
      step("phone home link on the newest chat closes the drawer there", !(await homeAgain.isVisible()) && new URL(target.url()).pathname === b.path, `at ${new URL(target.url()).pathname}`);

      await drawerTap(target, { linkSelector: footerLink("/settings"), arrive: { path: "/settings", heading: "Settings" }, label: "phone Settings again", step, gate, expected: { path: "/settings" }, samples: rows });
      const current = await openDrawer(target);
      await arm(target, { scope: "chats", link: footerLink("/settings"), arrive: { path: "/settings", closed: true }, cue: "closed" });
      const openPageExpected = { path: "/settings" };
      const closed = await gate.during(openPageExpected, async () => {
        await current.locator(footerLink("/settings")).tap();
        return settle(target, gate, { closed: true, expected: openPageExpected });
      });
      checkClosing(closed, "phone link to the open page", openPageExpected, step);
      await idle("the open page's link navigation to finish");

      const twice = await openDrawer(target);
      navigations.length = 0;
      await arm(target, { scope: "chats", link: footerLink(a.path), arrive: chatArrival(a) });
      // The request is held until the second tap has landed, so the page cannot arrive first on a slow runner.
      const secondTap = await gate.during({ path: a.path }, async () => {
        await twice.locator(footerLink(a.path)).tap();
        return twice.locator(footerLink(a.path)).tap({ timeout: HOLD_MS }).then(() => true, () => false);
      });
      const twiceResult = await settle(target);
      await idle("the double tap navigations to finish");
      const toChat = navigations.filter((path) => path === a.path).length;
      step("phone second tap on a waiting row sends no second navigation", secondTap && toChat === 1, `second tap landed ${secondTap}, ${toChat} navigation requests to the chat, ${describe(twiceResult)}`);

      const switching = await openDrawer(target);
      await arm(target, { scope: "chats", link: footerLink("/files"), arrive: { path: "/files", heading: "Files" } });
      const switchedTap = await gate.during({ any: true }, async () => {
        await switching.locator(footerLink("/tools")).tap();
        return switching.locator(footerLink("/files")).tap({ timeout: HOLD_MS }).then(() => true, () => false);
      });
      if (switchedTap) {
        const switched = await settle(target);
        step("phone tap on another row while waiting opens that page", new URL(target.url()).pathname === "/files", `at ${new URL(target.url()).pathname}`);
        step("phone tap on another row while waiting keeps the wait on screen", switched.staleMs === 0, describe(switched));
      } else {
        step("phone tap on another row while waiting opens that page", false, "Files was not on screen for a second tap");
      }
      await idle("the switched navigations to finish");

      const dismissed = await openDrawer(target);
      await arm(target, { scope: "chats", link: footerLink(a.path), arrive: chatArrival(a) });
      await gate.during({ path: a.path }, async () => {
        await dismissed.locator(footerLink(a.path)).tap();
        await target.touchscreen.tap(PHONE.viewport.width - 20, PHONE.viewport.height / 2);
      });
      const dismissedResult = await settle(target);
      step("phone tap outside a waiting drawer closes it before the page arrives", dismissedResult.closedEarly && !(await dismissed.isVisible()), describe(dismissedResult));
      await idle("the dismissed drawer's navigation to finish");


      await target.emulateMedia({ reducedMotion: "reduce" });
      const reduced = await drawerTap(target, { linkSelector: footerLink("/settings"), arrive: { path: "/settings", heading: "Settings" }, label: "phone reduced motion Settings", step, gate, expected: { path: "/settings" }, samples: rows });
      step(`phone reduced motion runs no animation of ${REDUCED_MOTION_MAX_MS} ms or more`, reduced.maxAnimationMs < REDUCED_MOTION_MAX_MS, `longest running animation ${reduced.maxAnimationMs}ms`);
      await target.emulateMedia({ reducedMotion: null });

      const newChat = { linkSelector: 'button[aria-label="New chat"]', arrive: draftArrival, expected: { path: "/new" }, gate };
      const newChatTaps = [];
      for (let tap = 0; tap < TAPS; tap++) {
        newChatTaps.push(await tapDrawer(target, newChat));
        await idle("the New chat navigation to finish");
      }
      check(newChatTaps, { label: "phone New chat", step, expected: newChat.expected });

      // The picks alternate, so each one leaves the page the other opened.
      const settingsPick = { item: '[cmdk-item][data-value="Settings"]', linkSelector: footerLink("/settings"), arrive: { path: "/settings", heading: "Settings" }, expected: { path: "/settings" }, gate };
      const chatPick = { item: `[cmdk-item][data-value="${b.path.split("/").pop()}"]`, linkSelector: footerLink(b.path), arrive: chatArrival(b), expected: { path: b.path }, gate };
      const settingsTaps = [];
      const chatTaps = [];
      for (let tap = 0; tap < TAPS; tap++) {
        settingsTaps.push(await tapPalette(target, settingsPick));
        await idle("the palette Settings navigation to finish");
        chatTaps.push(await tapPalette(target, chatPick));
        await idle("the palette chat navigation to finish");
      }
      check(settingsTaps, { label: "phone palette Settings", step, expected: settingsPick.expected });
      check(chatTaps, { label: "phone palette chat", step, expected: chatPick.expected });

      // Each delete needs its own chat, open when its menu is used.
      const deleteTaps = [];
      for (const [index, chat] of doomed.entries()) {
        await drawerTap(target, { ...backTo(chat), label: `phone chat row to the chat to delete${doomed.length > 1 ? ` ${index + 1}` : ""}`, step, gate, samples: rows });
        if (index === 0) {
          await undoWhileWaiting(target, { chat, label: "phone delete the open chat", step, gate });
          await idle("the Undo navigations to finish");
        }
        deleteTaps.push(await tapDelete(target, { chat, gate, expected: { path: "/new" } }));
        await idle("the delete's navigation to finish");
      }
      check(deleteTaps, { label: "phone delete the open chat", step, expected: { path: "/new" }, removesRow: true });
      checkRows(rows, step);
    } finally {
      await fast();
    }
    step("phone run logs no errors", errors.length === 0, `${errors.slice(0, 3).join(" | ")} | responses: ${failed.slice(0, 5).join(", ")}`);
  } finally {
    try {
      await gate.close();
    } finally {
      await phone.close();
    }
  }
}

async function desktopRun({ page, origin, step }, { a }) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(origin + a.path);
  await page.getByText(a.marker).waitFor({ timeout: 15_000 });
  const gate = await holdNavigations(page);
  const fast = await slow(page);
  try {
    // One tap, measured with the sidebar as the scope.
    const tapOnce = async ({ link, arrive, expected, act }) => {
      // A pointer left over the control from the last tap would draw its hover fill before the tap, and the cue would
      // not change it.
      await page.mouse.move(0, 0);
      await settled(page.locator("aside"));
      await arm(page, { scope: "aside", link, arrive });
      return gate.during(expected, async () => {
        await act();
        return settle(page, gate, { expected });
      });
    };
    // The chat's row in the sidebar, to leave the page a tap opened. The next tap measures from there.
    const backToChat = async () => {
      await page.locator("aside").locator(footerLink(a.path)).click();
      await page.waitForFunction((path) => location.pathname === path && document.querySelector("textarea[data-chat-composer]") !== null, a.path, { timeout: ARRIVAL_TIMEOUT_MS });
    };
    const cue = async (label, tap, { before = async () => {}, after = async () => {} } = {}) => {
      const taps = [];
      for (let index = 0; index < TAPS; index++) {
        await before();
        taps.push(await tapOnce(tap));
        await after();
      }
      const expected = tap.expected;
      taps.forEach((result, index) => console.log(`measure ${label} (tap ${index + 1}): ${describe(result)}`));
      const order = taps.map((result) => orderProblem(result, expected)).find((problem) => problem !== null) ?? null;
      step(`${label}: a cue shows before the server answers`, order === null, order ?? describe(taps[0]));
      const best = taps.reduce((fast, result) => ((result.workMs ?? 0) < (fast.workMs ?? 0) ? result : fast));
      const work = workProblem(best);
      step(`${label}: the cue's main-thread work is within the limit`, work === null, work === null ? describe(best) : `${work}; work of the ${taps.length} taps: ${taps.map((result) => result.workMs).join(", ")}ms`);
      step(`${label}: the cue stays until the page arrives`, taps.every((result) => result.dropMs === 0), taps.map(describe).join(" | "));
      step(`${label}: nothing shifts`, taps.every((result) => result.shift === 0), taps.map(describe).join(" | "));
    };
    await cue("desktop Settings", {
      link: footerLink("/settings"),
      arrive: { path: "/settings", heading: "Settings" },
      expected: { path: "/settings" },
      act: () => page.locator("aside").locator(footerLink("/settings")).click(),
    }, { after: backToChat });
    await cue("desktop New chat", {
      link: 'button[aria-label="New chat"]',
      arrive: draftArrival,
      expected: { path: "/new" },
      act: () => page.locator("aside").getByRole("button", { name: "New chat" }).click(),
    });
    let palette;
    await cue("desktop palette Files", {
      link: footerLink("/files"),
      arrive: { path: "/files", heading: "Files" },
      expected: { path: "/files" },
      act: () => page.keyboard.press("Enter"),
    }, {
      before: async () => {
        await page.keyboard.press("Control+k");
        palette = page.getByRole("dialog", { name: "Command palette" });
        await palette.waitFor({ timeout: 15_000 });
        await settled(palette);
        await palette.getByPlaceholder("Search").fill("Files");
      },
      after: async () => {
        step("desktop palette Files: the palette closes", !(await palette.isVisible()), "palette still open");
        await backToChat();
      },
    });
  } finally {
    try {
      await fast();
    } finally {
      await gate.close();
    }
  }
}

export default async function sidebarNavigation(context) {
  const { page, origin } = context;
  await context.useProvider();
  const stamp = Date.now().toString(36);
  const a = await seedChat(page, origin, `drawer-older-${stamp}`);
  // Deleted on the phone, so it is older than `b`, the chat the home link opens.
  const doomed = [];
  for (let index = 0; index < TAPS; index++) doomed.push(await seedChat(page, origin, `drawer-deleted-${index}-${stamp}`));
  const b = await seedChat(page, origin, `drawer-newer-${stamp}`);
  const removeOlderChats = seedOlderChats(a);
  try {
    await phoneRun(context, { a, b, doomed });
    await desktopRun(context, { a });
  } finally {
    removeOlderChats();
  }
}
