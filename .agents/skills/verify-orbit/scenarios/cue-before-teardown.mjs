import { settled } from "../animation-kit.mjs";
import { eventually } from "../../../../src/lib/eventually.mjs";

// Issue 466: a tap that starts a navigation must show its wait in the first frame. The palette that was tapped, or
// the menu of the chat that was deleted, closes after that frame, so its teardown is not part of what the tap must show.
// The navigation is held by the scenario, so the wait has something to show however fast the server is.

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
const DESKTOP = { viewport: { width: 1280, height: 800 } };
const UUID = "[0-9a-f-]{36}";

// Lets a step hold the frames that code asks for with requestAnimationFrame, so the frame after a tap is as long as
// the step needs. `__frames.hold(true)` queues them, `__frames.release()` runs them.
function installFrameHold() {
  const raf = window.requestAnimationFrame.bind(window);
  const held = [];
  let on = false;
  window.requestAnimationFrame = (callback) => {
    if (!on) return raf(callback);
    held.push(callback);
    return 0;
  };
  window.__frames = {
    hold: (value) => {
      on = value;
    },
    release: () => {
      on = false;
      for (const callback of held.splice(0)) raf(callback);
    },
  };
}

// Holds every navigation request (an RSC fetch that is not a prefetch) until `release`.
async function holdNavigation(page) {
  const isNavigation = (url) => url.searchParams.has("_rsc");
  let on = false;
  let held = [];
  const handler = (route) => {
    const headers = route.request().headers();
    if (on && headers.rsc === "1" && !headers["next-router-prefetch"] && !headers["next-router-segment-prefetch"]) held.push({ route, path: new URL(route.request().url()).pathname });
    else route.continue().catch(() => {});
  };
  await page.route(isNavigation, handler);
  return {
    start: () => {
      on = true;
    },
    paths: () => held.map((entry) => entry.path),
    async release() {
      on = false;
      const routes = held;
      held = [];
      await Promise.all(routes.map((entry) => entry.route.continue().catch(() => {})));
    },
    close: () => page.unroute(isNavigation, handler),
  };
}

// Records, for each frame after the next click or key press, whether a visible wait shows and what state the palette,
// the chat menu sheet and the desktop menu are in. The wait is `aria-busy` on a visible `cue`, a selector inside
// `scope`, or, with `cue` null, a visible busy mark inside `scope` (the shimmering wordmark).
function arm(page, { scope, cue }) {
  return page.evaluate(({ scope, cue }) => {
    const probe = { clicked: false, frames: [] };
    window.__order = probe;
    const click = () => {
      probe.clicked = true;
    };
    document.addEventListener("click", click, { capture: true, once: true });
    document.addEventListener("keydown", click, { capture: true, once: true });
    const visible = (node) => {
      if (!node?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
      const box = node.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight;
    };
    const stateOf = (node) => (node ? node.getAttribute("data-state") : "gone");
    const tick = () => {
      if (window.__order !== probe) return;
      if (probe.clicked && probe.frames.length < 60) {
        const root = document.querySelector(scope);
        const nodes = cue === null ? [...(root?.querySelectorAll('a[data-home-link][aria-busy="true"] [data-slot="sidebar-wordmark"]') ?? [])] : [...(root?.querySelectorAll(cue) ?? [])].filter((node) => node.getAttribute("aria-busy") === "true");
        probe.frames.push({
          waiting: nodes.some(visible),
          palette: stateOf(document.querySelector("[cmdk-root]")?.closest('[role="dialog"]')),
          sheet: stateOf(document.querySelector('[data-slot="sheet-content"]')),
          menu: stateOf(document.querySelector("[data-radix-menu-content]")),
        });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, { scope, cue });
}

// The frames up to the one where `overlay` (`palette`, `sheet` or `menu`) is no longer open.
async function frames(page, overlay) {
  await eventually(
    () => page.evaluate((key) => window.__order.frames.map((frame) => frame[key]), overlay),
    (states) => states.length > 0 && states.at(-1) !== "open",
    { timeoutMs: 15_000, what: `the ${overlay} to close` },
  );
  return page.evaluate(() => {
    const probe = window.__order;
    window.__order = null;
    return probe.frames;
  });
}

function check(step, label, frameList, overlay, heldPaths) {
  const first = frameList[0];
  const closedAt = frameList.findIndex((frame) => frame[overlay] !== "open");
  step(`${label}: a visible wait shows in the first frame, while the ${overlay} is still open`, first?.waiting === true && first?.[overlay] === "open", JSON.stringify(frameList.slice(0, 3)));
  step(`${label}: the ${overlay} closes in a later frame`, closedAt > 0, JSON.stringify(frameList.slice(0, 4)));
  step(`${label}: the page was still on its way`, heldPaths.length > 0, `held navigation requests: ${heldPaths.join(", ") || "none"}`);
}

const row = (scope, id) => scope.locator(`[data-chat-link="${id}"]`);
const toast = (page) => page.getByRole("status").filter({ hasText: "Chat deleted" });

async function chat(page, origin) {
  return (await (await page.request.post(`${origin}/api/chats`)).json()).id;
}

async function openDrawer(page) {
  await page.getByRole("button", { name: "Open sidebar" }).tap();
  const drawer = page.getByRole("dialog", { name: "Chats" });
  await drawer.waitFor({ timeout: 15_000 });
  await eventually(() => page.evaluate(() => document.querySelector('[role="dialog"]')?.getAnimations().length), (count) => count === 0, { timeoutMs: 15_000, what: "the drawer to finish opening" });
  return drawer;
}

async function openRowSheet(page, drawer, id) {
  await row(drawer, id).locator("..").getByRole("button", { name: /^Actions for / }).tap();
  const remove = page.getByRole("menuitem", { name: "Delete" });
  await remove.waitFor({ timeout: 15_000 });
  await settled(page.locator('[data-slot="sheet-content"]'), { subtree: true, filter: "all" });
  return remove;
}

async function phoneSteps({ page, origin, step }) {
  const id = await chat(page, origin);
  const phone = await page.context().browser().newContext(PHONE);
  await phone.addCookies(await page.context().cookies());
  await phone.addInitScript(installFrameHold);
  const target = await phone.newPage();
  const nav = await holdNavigation(target);
  const sent = [];
  target.on("request", (request) => {
    const match = request.method() === "DELETE" && new URL(request.url()).pathname.match(new RegExp(`^/api/chats/(${UUID})$`));
    if (match) sent.push(match[1]);
  });
  try {
    await target.goto(`${origin}/c/${id}`);
    let drawer = await openDrawer(target);
    await drawer.getByRole("button", { name: /^Search/ }).tap();
    const palette = target.getByRole("dialog", { name: "Command palette" });
    await palette.waitFor({ timeout: 15_000 });
    await palette.locator('[cmdk-item][data-value="Settings"]').waitFor({ timeout: 15_000 });
    await settled(palette, { subtree: true, filter: "all" });
    await arm(target, { scope: '[role="dialog"]', cue: 'a[href="/settings"]' });
    nav.start();
    await palette.locator('[cmdk-item][data-value="Settings"]').tap();
    check(step, "phone palette Settings", await frames(target, "palette"), "palette", nav.paths());
    await nav.release();
    await target.waitForURL(/\/settings$/, { timeout: 15_000 });

    // A pick, then another pick before the palette has closed, must start one navigation. Escape and a reopen before the
    // deferred close must leave the new palette open.
    drawer = await openDrawer(target);
    await drawer.getByRole("button", { name: /^Search/ }).tap();
    await palette.waitFor({ timeout: 15_000 });
    await palette.locator('[cmdk-item][data-value="Files"]').waitFor({ timeout: 15_000 });
    await settled(palette, { subtree: true, filter: "all" });
    nav.start();
    await target.evaluate(() => window.__frames.hold(true));
    await palette.locator('[cmdk-item][data-value="Files"]').tap();
    await palette.locator('[cmdk-item][data-value="Tools"]').tap();
    await eventually(() => nav.paths(), (paths) => paths.length > 0, { timeoutMs: 15_000, what: "the pick's navigation request" });
    const starts = nav.paths();
    step("phone palette: a second pick before the palette closes starts no second navigation", starts.length === 1 && starts[0] === "/files", `navigation requests: ${starts.join(", ")}`);
    await target.keyboard.press("Escape");
    await palette.waitFor({ state: "hidden", timeout: 15_000 });
    await drawer.getByRole("button", { name: /^Search/ }).tap();
    await palette.waitFor({ timeout: 15_000 });
    await target.evaluate(() => window.__frames.release());
    await settled(palette, { subtree: true, filter: "all" });
    const reopened = await eventually(() => palette.getAttribute("data-state"), (state) => state === "open", { timeoutMs: 5_000, what: "the reopened palette to stay open" }).then(() => true, () => false);
    step("phone palette: the deferred close of an earlier pick does not close a palette opened since", reopened, `palette is ${await palette.getAttribute("data-state").catch(() => "gone")}`);
    await target.keyboard.press("Escape");
    await nav.release();
    await target.goto(`${origin}/c/${id}`);

    // A tap focuses the button after the finger lifts. That must not open its tooltip, whose work would delay the click.
    drawer = await openDrawer(target);
    await target.evaluate(() => {
      const seen = (window.__tooltips = { mounted: 0, clicked: false });
      new MutationObserver((records) => {
        for (const record of records) for (const node of record.addedNodes) if (node instanceof Element && (node.matches("[data-slot=tooltip-content]") || node.querySelector("[data-slot=tooltip-content]"))) seen.mounted++;
      }).observe(document.body, { childList: true, subtree: true });
      document.addEventListener("click", () => (seen.clicked = true), { capture: true, once: true });
    });
    nav.start();
    await drawer.getByRole("button", { name: "New chat" }).tap();
    await target.waitForFunction(() => window.__tooltips.clicked, null, { timeout: 15_000 });
    const tooltips = await target.evaluate(() => window.__tooltips);
    step("phone New chat: a tap opens no tooltip before the click", tooltips.mounted === 0, `${tooltips.mounted} tooltips mounted before the click`);
    await nav.release();
    await target.waitForURL(new RegExp(`/c/${UUID}\\?new$`), { timeout: 30_000 });

    // Delete in the open chat's row menu opens a draft. The drawer's orbit mark is the wait.
    const doomed = await chat(page, origin);
    await target.goto(`${origin}/c/${doomed}`);
    drawer = await openDrawer(target);
    let remove = await openRowSheet(target, drawer, doomed);
    await arm(target, { scope: '[role="dialog"]', cue: null });
    nav.start();
    await remove.tap();
    check(step, "phone delete the open chat", await frames(target, "sheet"), "sheet", nav.paths());
    await eventually(() => row(drawer, doomed).count(), (count) => count === 0, { timeoutMs: 15_000, what: "the deleted row to leave the drawer" });
    step("phone delete the open chat: the Undo toast shows once the row has left", await toast(target).isVisible(), "no Undo toast");
    await nav.release();
    await target.waitForURL(new RegExp(`/c/${UUID}\\?new$`), { timeout: 30_000 });
    step("phone delete the open chat: no request was sent while Undo can still bring the chat back", !sent.includes(doomed), `DELETE sent for: ${sent.join(", ") || "none"}`);
    await toast(target).getByRole("button", { name: "Undo" }).tap();
    await eventually(() => new URL(target.url()).pathname, (path) => path === `/c/${doomed}`, { timeoutMs: 15_000, what: "Undo to go back to the deleted chat" });

    // Delete chat A, then the open chat B while A's Undo toast is on screen. The frame after B's tap is held, and A's
    // request is answered inside it. The toast on screen is A's, and its Undo must not act on B. B's row must stay until
    // B's own frame has run.
    const a = await chat(page, origin);
    const b = await chat(page, origin);
    await target.goto(`${origin}/c/${b}`);
    drawer = await openDrawer(target);
    remove = await openRowSheet(target, drawer, a);
    await remove.tap();
    await toast(target).waitFor({ timeout: 15_000 });
    await row(drawer, a).waitFor({ state: "detached", timeout: 15_000 });
    remove = await openRowSheet(target, drawer, b);
    nav.start();
    await target.evaluate(() => window.__frames.hold(true));
    const answered = target.waitForResponse((response) => response.request().method() === "DELETE" && response.url().endsWith(`/api/chats/${a}`), { timeout: 15_000 });
    await remove.tap();
    await answered;
    await eventually(() => nav.paths(), (paths) => paths.includes("/new"), { timeoutMs: 15_000, what: "the draft's navigation request" });
    const held = await target.evaluate((idB) => ({
      rowB: document.querySelector(`[role="dialog"] [data-chat-link="${idB}"]`) !== null,
      toasts: document.querySelectorAll("[data-undo-toast]").length,
    }), b);
    step("phone overlapping deletes: B's row stays until B's own frame, even after A's request is answered", held.rowB, JSON.stringify(held));
    // The open menu sheet covers the drawer and hides it from the accessibility tree, so a pointer cannot reach A's toast
    // in that frame. The click is sent to it directly, as a key press or a late tap would.
    await target.locator("[data-undo-toast] button").dispatchEvent("click");
    await target.evaluate(() => window.__frames.release());
    const left = await eventually(() => row(drawer, b).count(), (count) => count === 0, { timeoutMs: 5_000, what: "B's row to leave in its own frame" }).then(() => true, () => false);
    // B's toast mounts in B's own frame, and the drawer is hidden from the accessibility tree until the closing sheet's
    // cleanup has run, so the toast is waited for, not read once.
    const shown = await eventually(() => toast(target).isVisible(), Boolean, { timeoutMs: 10_000, what: "B's Undo toast to show" }).then(() => true, () => false);
    step("phone overlapping deletes: the Undo of A's toast, pressed in B's cue frame, does not bring B back", left && shown, `row B left ${left}, toast ${shown}`);
    step("phone overlapping deletes: A's request was sent and B's was not", sent.includes(a) && !sent.includes(b), `DELETE sent for: ${sent.join(", ")}`);
    await nav.release();
    await target.waitForURL(new RegExp(`/c/${UUID}\\?new$`), { timeout: 30_000 });
    await toast(target).getByRole("button", { name: "Undo" }).tap();
    await eventually(() => new URL(target.url()).pathname, (path) => path === `/c/${b}`, { timeoutMs: 15_000, what: "the Undo of B's toast to go back to B" });
    step("phone overlapping deletes: the Undo of B's own toast brings B back", true);

    // A chat that is not open: Undo at once sends nothing, a delete that fails brings the row back with a message, and a
    // delete that is left alone sends one request after the row has left.
    const undone = await chat(page, origin);
    const failing = await chat(page, origin);
    const gone = await chat(page, origin);
    await target.route(new RegExp(`/api/chats/${failing}$`), (route) => (route.request().method() === "DELETE" ? route.fulfill({ status: 500, body: "{}", contentType: "application/json" }) : route.continue()));
    await target.goto(`${origin}/c/${b}`);
    drawer = await openDrawer(target);
    remove = await openRowSheet(target, drawer, undone);
    await remove.tap();
    await row(drawer, undone).waitFor({ state: "detached", timeout: 15_000 });
    await toast(target).getByRole("button", { name: "Undo" }).tap();
    await row(drawer, undone).waitFor({ timeout: 15_000 });
    step("phone delete of a chat that is not open: Undo at once brings the row back", true);
    remove = await openRowSheet(target, drawer, gone);
    await remove.tap();
    await row(drawer, gone).waitFor({ state: "detached", timeout: 15_000 });
    remove = await openRowSheet(target, drawer, failing);
    await remove.tap();
    await eventually(() => sent.includes(gone), Boolean, { timeoutMs: 15_000, what: "the request for the first delete, sent when the second began" });
    await eventually(() => sent.includes(failing), Boolean, { timeoutMs: 20_000, what: "the request for the failing delete" });
    await target.getByRole("alert").filter({ hasText: "Could not delete" }).waitFor({ timeout: 15_000 });
    await row(drawer, failing).waitFor({ timeout: 15_000 });
    step("phone delete of a chat that is not open: a failing request brings the row back with a message", true);
    step("phone delete of a chat that is not open: every row that left had a request, and the undone row had none", sent.includes(gone) && sent.includes(failing) && !sent.includes(undone) && !sent.includes(b) && !sent.includes(doomed), `DELETE sent for: ${sent.join(", ")}`);
  } finally {
    await phone.close();
  }
}

async function desktopSteps({ page, origin, step, shot }) {
  const id = await chat(page, origin);
  const context = await page.context().browser().newContext(DESKTOP);
  await context.addCookies(await page.context().cookies());
  await context.addInitScript(installFrameHold);
  const desktop = await context.newPage();
  const nav = await holdNavigation(desktop);
  try {
    await desktop.goto(`${origin}/c/${id}`);
    await desktop.getByRole("button", { name: "New chat" }).first().waitFor({ timeout: 15_000 });
    await desktop.keyboard.press("Control+k");
    const dialog = desktop.getByRole("dialog", { name: "Command palette" });
    await dialog.waitFor({ timeout: 15_000 });
    await settled(dialog, { subtree: true, filter: "all" });
    await dialog.getByPlaceholder("Search").fill("Files");
    // The list has loaded and has chosen Files when its row is selected. Before that, Enter would reach the plain field.
    await dialog.locator('[cmdk-item][data-value="Files"][aria-selected="true"]').waitFor({ timeout: 15_000 });
    await arm(desktop, { scope: "aside", cue: 'a[href="/files"]' });
    nav.start();
    await desktop.keyboard.press("Enter");
    check(step, "desktop palette Files", await frames(desktop, "palette"), "palette", nav.paths());
    await nav.release();
    await desktop.waitForURL(/\/files$/, { timeout: 15_000 });

    // Delete in the open chat's row menu on desktop: Radix closes the menu on select unless told not to.
    const doomed = await chat(page, origin);
    await desktop.goto(`${origin}/c/${doomed}`);
    const aside = desktop.locator("aside");
    const link = row(aside, doomed);
    await link.waitFor({ timeout: 15_000 });
    await link.hover();
    await link.locator("..").getByRole("button", { name: /^Actions for / }).click();
    const remove = desktop.getByRole("menuitem", { name: "Delete" });
    await remove.waitFor({ timeout: 15_000 });
    await settled(desktop.locator("[data-radix-menu-content]"), { subtree: true, filter: "all" });
    await arm(desktop, { scope: "aside", cue: null });
    nav.start();
    await remove.click();
    check(step, "desktop delete the open chat", await frames(desktop, "menu"), "menu", nav.paths());
    await eventually(() => link.count(), (count) => count === 0, { timeoutMs: 15_000, what: "the deleted row to leave the sidebar" });
    step("desktop delete the open chat: the Undo toast shows once the row has left", await toast(desktop).isVisible(), "no Undo toast");
    await nav.release();
    await desktop.waitForURL(new RegExp(`/c/${UUID}\\?new$`), { timeout: 30_000 });

    // On the rail both the chat list and the wordmark are hidden. Search opens the palette.
    const target = await chat(page, origin);
    const title = `Rail chat ${target.slice(0, 8)}`;
    await page.request.patch(`${origin}/api/chats/${target}`, { data: { title } });
    await desktop.goto(`${origin}/c/${id}`);
    await aside.getByRole("button", { name: "Close sidebar" }).click();
    await desktop.locator('[data-pane="rail"]').waitFor({ timeout: 15_000 });
    const composer = desktop.locator("main textarea[data-chat-composer]");
    await composer.click();
    const search = aside.getByRole("button", { name: /^Search/ });
    const fill = () => search.evaluate((button) => getComputedStyle(button, "::before").backgroundColor);
    const idle = await fill();
    await desktop.keyboard.press("Control+k");
    await dialog.getByPlaceholder("Search").fill(title);
    await dialog.locator(`[cmdk-item][data-value="${target}"][aria-selected="true"]`).waitFor({ timeout: 15_000 });
    await settled(dialog, { subtree: true, filter: "all" });
    await arm(desktop, { scope: "aside", cue: '[data-row="search"]' });
    nav.start();
    await desktop.keyboard.press("Enter");
    const recorded = await frames(desktop, "palette");
    await dialog.waitFor({ state: "hidden", timeout: 15_000 });
    await eventually(() => nav.paths(), (paths) => paths.includes(`/c/${target}`), { timeoutMs: 15_000, what: "the selected chat request" });
    check(step, "collapsed palette chat", recorded, "palette", nav.paths());
    await shot("collapsed-chat-waiting", desktop);
    const busy = await fill();
    const highlighted = recorded.every((frame) => frame.waiting) && (await search.getAttribute("aria-busy")) === "true" && busy !== idle;
    step("collapsed palette chat: Search stays highlighted after the palette closes", highlighted, `fill ${idle} to ${busy}`);
    step("collapsed palette chat: New chat stays idle", (await aside.getByRole("button", { name: "New chat" }).getAttribute("aria-busy")) !== "true");
    await nav.release();
    await desktop.waitForURL(`${origin}/c/${target}`, { timeout: 15_000 });
    await composer.waitFor({ timeout: 15_000 });
    step("collapsed palette chat: the wait ends when the chat arrives", (await search.getAttribute("aria-busy")) !== "true");
  } finally {
    await context.close();
  }
}

export default async function cueBeforeTeardown(context) {
  await context.useProvider();
  // A phone step that cannot finish is a failed step, and the desktop steps still run.
  await phoneSteps(context).catch((error) => context.step("phone steps ran to the end", false, String(error).split("\n").slice(0, 8).join(" | ").slice(0, 900)));
  await desktopSteps(context);
}
