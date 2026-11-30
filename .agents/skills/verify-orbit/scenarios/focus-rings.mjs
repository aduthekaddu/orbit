// Tab through the pages and the open dialogs and read the box-shadow a keyboard user sees on every stop. A focus ring
// takes its width from --ring-width-focus, so each stop must show a ring that wide, or be on the list of controls that
// mark focus another way. A page that lost the token, or had it dropped by cn(), shows a stop with a 0px ring.

const PAGES = ["/settings", "/tools", "/memory", "/files", "/artifacts", "/admin"];
const MAX_STOPS = 150;

// Controls that mark focus without the ring, each with why.
const OTHER_MARKS = [
  { test: (stop) => stop.tag === "textarea" && stop.composer, why: "the composer lifts to bg-popover on focus" },
  { test: (stop) => stop.tag === "iframe", why: "an artifact draws its own focus inside its frame" },
  { test: (stop) => stop.outline.startsWith("auto"), why: "a control with no ring class keeps the browser's own focus outline, which every Orbit ring class turns off with outline-none" },
];

// A ring fades in on a box-shadow transition, so the width is read once the stop's transitions have finished.
async function readStop() {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const host = el.closest("label") ?? el;
  await Promise.all([...el.getAnimations(), ...host.getAnimations()].map((animation) => animation.finished.catch(() => {})));
  const widthOf = (node) => Math.max(0, ...[...getComputedStyle(node).boxShadow.matchAll(/\)\s+0px 0px 0px ([\d.]+)px/g)].map((match) => Number(match[1])));
  const rect = el.getBoundingClientRect();
  const name = el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 40) ?? "";
  return {
    tag: el.tagName.toLowerCase(),
    name,
    composer: el.tagName === "TEXTAREA" && el.getAttribute("placeholder") === "Ask anything",
    width: Math.max(widthOf(el), widthOf(host)),
    outline: `${getComputedStyle(el).outlineStyle} ${getComputedStyle(el).outlineWidth}`,
    tabindex: el.getAttribute("tabindex"),
    cls: String(el.className).slice(0, 120),
    token: parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ring-width-focus")),
    id: `${el.tagName}|${name}|${Math.round(rect.x)},${Math.round(rect.y)}`,
  };
}

async function walk(page) {
  await page.evaluate(() => document.activeElement?.blur());
  const stops = [];
  const seen = new Set();
  for (let i = 0; i < MAX_STOPS; i += 1) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(readStop);
    if (!stop) continue;
    if (seen.has(stop.id)) break;
    seen.add(stop.id);
    stops.push(stop);
  }
  return stops;
}

export default async function focusRings({ page, origin, step, shot }) {
  const check = async (label, minimumStops = 3) => {
    const stops = await walk(page);
    const bare = stops.filter((stop) => stop.width !== stop.token && !OTHER_MARKS.some((mark) => mark.test(stop)));
    step(`${label}: Tab reaches controls`, stops.length >= minimumStops, `${stops.length} stops`);
    step(
      `${label}: every focus stop shows a ring as wide as --ring-width-focus`,
      bare.length === 0,
      bare.map((stop) => `${stop.tag} "${stop.name}" ring ${stop.width}px, token ${stop.token}px, outline ${stop.outline}, tabindex ${stop.tabindex}, class ${stop.cls}`).join("; "),
    );
  };
  const prompt = async (text) => {
    const replies = page.locator('[data-message-role="assistant"]');
    const before = await replies.count();
    const composer = page.getByPlaceholder("Ask anything");
    await composer.fill(text);
    await composer.press("Enter");
    await page.waitForFunction((count) => document.querySelectorAll('[data-message-role="assistant"]').length > count, before, { timeout: 30_000 });
    await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden", timeout: 30_000 });
  };

  const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
  await page.goto(`${origin}/c/${id}`);
  await prompt("[qa:plain] one");
  await prompt("[qa:wide-code] show the script");
  await prompt("[qa:think-slow] think");
  await prompt("[qa:artifact-form] build a signup form");
  await prompt("[qa:remember] I deploy to Fly.io");
  await page.reload();
  await page.getByPlaceholder("Ask anything").waitFor({ timeout: 15_000 });
  await check("chat with replies, a code block and an artifact card", 12);
  await shot("chat");

  await page.locator("[data-artifact-card]").last().getByRole("button", { name: /^Open / }).click();
  await page.getByRole("button", { name: "Close", exact: true }).first().waitFor({ timeout: 10_000 });
  await check("artifact panel", 3);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Share", exact: true }).first().click();
  await page.getByRole("dialog").waitFor({ timeout: 10_000 });
  await check("Share dialog", 3);
  await page.keyboard.press("Escape");

  await page.getByPlaceholder("Ask anything").click();
  await page.keyboard.press("Control+K");
  await page.getByRole("dialog", { name: "Command palette" }).waitFor({ timeout: 5_000 });
  await check("command palette", 1);
  await page.keyboard.press("Escape");

  for (const path of PAGES) {
    await page.goto(`${origin}${path}`);
    await page.waitForLoadState("networkidle").catch(() => {});
    await check(path, 5);
  }

  await page.goto(`${origin}/memory`);
  await page.getByRole("button", { name: "Edit" }).first().click();
  await page.getByRole("textbox", { name: "Memory" }).waitFor({ timeout: 10_000 });
  await check("memory editor", 3);

  await page.goto(`${origin}/settings`);
  await page.getByRole("button", { name: /^Edit / }).first().click();
  await page.getByRole("dialog").waitFor({ timeout: 10_000 });
  await check("connection dialog", 3);
  await shot("connection-dialog");
}
