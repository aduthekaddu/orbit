import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { eventually } from "../../../../src/lib/eventually.mjs";

const DB_PATH = fileURLToPath(new URL("../../../../.verify/sandbox/data/orbit.db", import.meta.url));
const DAY_MS = 86_400_000;
// The server runs in UTC here. A browser 14 hours ahead and without DST shows whether the server groups in the reader's zone.
const BROWSER_ZONE = "Pacific/Kiritimati";
const TIME_ZONE_COOKIE = "orbit-time-zone";
const GROUPS = ["Today", "Yesterday", "Previous 7 days", "Previous 30 days", "Older"];

function readSidebar({ title, hold, pointer }) {
  const link = [...document.querySelectorAll("a")].find((node) => node.textContent === title) ?? null;
  if (hold) window.__heldRowLink = link;
  const row = link?.parentElement ?? null;
  const actions = row?.querySelector(`button[aria-label="Actions for ${title}"]`) ?? null;
  const under = pointer ? document.elementFromPoint(pointer.x, pointer.y)?.closest("[data-chat-row]") : null;
  return {
    headings: [...document.querySelectorAll("nav h2")].map((heading) => heading.textContent),
    top: row ? Math.round(row.getBoundingClientRect().top) : null,
    underPointer: under?.querySelector("a")?.textContent ?? null,
    sameElement: link !== null && link === window.__heldRowLink,
    hydrated: link !== null && Object.keys(link).some((key) => key.startsWith("__reactProps")),
    hovered: row?.matches(":hover") ?? false,
    // The button is always in the tab order and waits at no strength until the row is hovered (slice 26).
    actionsShown: actions !== null && getComputedStyle(actions).display !== "none" && Number(getComputedStyle(actions).opacity) > 0.5,
  };
}

// Chromium moves hover to whatever is under a still pointer on the frame after the layout changes, so ten frames
// after hydration show whether the row kept it.
const afterFrames = (page, count) =>
  page.evaluate(
    (total) =>
      new Promise((resolve) => {
        let seen = 0;
        const next = () => (++seen >= total ? resolve() : requestAnimationFrame(next));
        requestAnimationFrame(next);
      }),
    count,
  );

async function heldLoad(page, origin, url, whileHeld) {
  const scripts = Promise.withResolvers();
  await page.route(`${origin}/_next/static/chunks/**`, async (route) => {
    if (route.request().resourceType() !== "script") return route.fallback();
    await scripts.promise;
    await route.continue();
  });
  try {
    await page.goto(url, { waitUntil: "commit" });
    return await whileHeld();
  } finally {
    scripts.resolve();
  }
}

async function hydrated(page, args) {
  await eventually(() => page.evaluate(readSidebar, args), (state) => state.hydrated, { timeoutMs: 15_000, what: "the sidebar to hydrate" });
  await page.unrouteAll({ behavior: "wait" });
  await afterFrames(page, 10);
  return page.evaluate(readSidebar, args);
}

export default async function sidebarHydration({ page, origin, step, shot }) {
  const create = async () => (await (await page.request.post(`${origin}/api/chats`)).json()).id;
  const openId = await create();
  const title = `Hover target ${Date.now()}`;
  const now = Date.now();
  const hoverId = await create();
  const ages = [[await create(), 1], [await create(), 3], [hoverId, 10], [await create(), 40]];
  const renamed = await page.request.patch(`${origin}/api/chats/${hoverId}`, { data: { title } });
  step("the hover target chat is renamed", renamed.ok(), `status ${renamed.status()}`);
  const db = new Database(DB_PATH, { fileMustExist: true });
  try {
    const age = db.prepare("UPDATE chats SET updated_at = ? WHERE id = ?");
    for (const [id, days] of ages) age.run(now - days * DAY_MS, id);
  } finally {
    db.close();
  }

  const context = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 }, timezoneId: BROWSER_ZONE });
  try {
    await context.addCookies(await page.context().cookies());
    const reader = await context.newPage();
    const errors = [];
    reader.on("console", (message) => message.type() === "error" && errors.push(message.text()));
    reader.on("pageerror", (error) => errors.push(error.message));
    const url = `${origin}/c/${openId}`;

    await reader.goto(url);
    const saved = await eventually(
      async () => (await context.cookies()).find((cookie) => cookie.name === TIME_ZONE_COOKIE)?.value ?? null,
      (value) => value === BROWSER_ZONE,
      { timeoutMs: 15_000, what: `the ${TIME_ZONE_COOKIE} cookie` },
    ).catch((error) => error.message);
    step("the browser saves its time zone for the server", saved === BROWSER_ZONE, saved);

    let pointer;
    const held = await heldLoad(reader, origin, url, async () => {
      const link = reader.getByRole("link", { name: title, exact: true });
      await link.scrollIntoViewIfNeeded();
      const box = await link.boundingBox();
      pointer = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await reader.mouse.move(pointer.x, pointer.y);
      const state = await eventually(() => reader.evaluate(readSidebar, { title, hold: true, pointer }), (read) => read.hovered, {
        timeoutMs: 5_000,
        what: "the server-rendered row to show hover",
      });
      await shot("held", reader);
      return state;
    });
    step("before hydration the pointer's row shows hover and its actions button", held.hovered && held.actionsShown, JSON.stringify(held));
    step("the server HTML already holds the recency headings", JSON.stringify(held.headings) === JSON.stringify(GROUPS), JSON.stringify(held.headings));

    errors.length = 0;
    const after = await hydrated(reader, { title, hold: false, pointer });
    await shot("hydrated", reader);
    step("hydration keeps the same headings", JSON.stringify(after.headings) === JSON.stringify(held.headings), JSON.stringify(after.headings));
    step("hydration leaves the row in place", after.top === held.top, `top ${held.top} -> ${after.top}`);
    step("hydration keeps the row's element", after.sameElement, JSON.stringify(after));
    step(
      "after hydration the row still shows hover and its actions button with no pointer move",
      after.hovered && after.actionsShown && after.underPointer === title,
      JSON.stringify(after),
    );
    const hydrationErrors = errors.filter((text) => /hydrat|react\.dev\/errors\/(418|423|425)/i.test(text));
    step("the console reports no hydration error", hydrationErrors.length === 0, hydrationErrors.join(" | "));

    await context.clearCookies({ name: TIME_ZONE_COOKIE });
    const fallback = await heldLoad(reader, origin, url, async () => {
      await reader.getByRole("link", { name: title, exact: true }).waitFor({ state: "visible" });
      return reader.evaluate(readSidebar, { title, hold: true });
    });
    const regrouped = await hydrated(reader, { title, hold: false });
    step("with no saved zone, the server HTML has no headings", fallback.headings.length === 0, JSON.stringify(fallback.headings));
    step("with no saved zone, the browser adds the headings", JSON.stringify(regrouped.headings) === JSON.stringify(GROUPS), JSON.stringify(regrouped.headings));
    step("with no saved zone, hydration still keeps the row's element", regrouped.sameElement, JSON.stringify(regrouped));
    console.log(`held ${JSON.stringify(held)} after ${JSON.stringify(after)} fallback top ${fallback.top} -> ${regrouped.top}`);
  } finally {
    await context.close();
  }
}
