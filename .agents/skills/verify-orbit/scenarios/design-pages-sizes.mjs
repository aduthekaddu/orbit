import { eventually } from "../../../../src/lib/eventually.mjs";
import { seedPages } from "../pages-kit.mjs";

// Slice 31 size sweep: Settings, Memory, Tools, Files and Admin at widths 320 to 2560, heights 375 and 812, and the
// text sizes md and xl, with the longest data (a 100-character connection label, a 3-line memory, a long file name), a
// failing tool, a running Test and an open tool panel. At every size no page scrolls sideways, no text is cut or lies
// on other text, every control has a 44px hit area on touch, the frame stays under the header, and the focus outline
// of each control stays inside every box that clips it.

const BASE = { theme: "dark", accent: "pear", chatWidth: "normal", replyFont: "sans" };
const WIDTHS = [320, 375, 390, 480, 768, 1024, 1440, 1920, 2560];
const HEIGHTS = [812, 375];
const SIZES = ["md", "xl"];
const PAGES = [
  { name: "Settings", path: "/settings" },
  { name: "Memory", path: "/memory" },
  { name: "Tools", path: "/tools" },
  { name: "Files", path: "/files" },
  { name: "Admin", path: "/admin" },
];

// Runs in the page: what is wrong with the layout at this size, as short sentences.
function inspect({ touch }) {
  const problems = [];
  const column = document.querySelector("[data-page-column]");
  const frame = document.querySelector("[data-page-frame]");
  if (!column || !frame) return ["no page frame"];
  if (document.documentElement.scrollWidth > window.innerWidth) problems.push(`the window scrolls sideways (${document.documentElement.scrollWidth} > ${window.innerWidth})`);
  if (frame.scrollWidth > frame.clientWidth + 1) problems.push(`the frame scrolls sideways (${frame.scrollWidth} > ${frame.clientWidth})`);
  const header = document.querySelector("header");
  const headerBottom = header && header.getBoundingClientRect().height > 0 ? header.getBoundingClientRect().bottom : 0;
  if (frame.getBoundingClientRect().top < headerBottom - 0.5) problems.push("the frame overlaps the header");
  const frameBox = frame.getBoundingClientRect();
  const name = (el) => `${el.tagName.toLowerCase()} "${(el.textContent ?? "").trim().slice(0, 24)}"`;
  // Text that a box cuts: an overflow clip with more content than room, or text running out of the column.
  for (const el of column.querySelectorAll("*")) {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const clips = ["hidden", "clip"].includes(style.overflowX) && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0;
    if (clips && !el.matches("[data-page-title], [class*='sr-only'], svg, [aria-hidden='true']") && (el.textContent ?? "").trim() !== "" && !el.closest("pre, [data-slot='scroll-fade'], [role='region'] [class*='overflow-x']")) {
      problems.push(`${name(el)} is cut (${el.scrollWidth} > ${el.clientWidth})`);
    }
    const box = el.getBoundingClientRect();
    if (box.width > 0 && !el.closest("pre, [data-slot='scroll-fade'], [class*='overflow-x-auto']") && box.right > frameBox.right + 1 && (el.textContent ?? "").trim() !== "") problems.push(`${name(el)} runs past the frame (${Math.round(box.right)} > ${Math.round(frameBox.right)})`);
  }
  // A row's parts never overlap each other.
  for (const row of document.querySelectorAll("[data-set-row]")) {
    const parts = [...row.children].filter((child) => child.getBoundingClientRect().width > 0 && child.getBoundingClientRect().height > 0);
    for (let i = 0; i < parts.length; i += 1) {
      for (let j = i + 1; j < parts.length; j += 1) {
        const a = parts[i].getBoundingClientRect();
        const b = parts[j].getBoundingClientRect();
        const overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
        if (overlap) problems.push(`two parts of a row overlap: ${name(parts[i])} and ${name(parts[j])}`);
      }
    }
  }
  if (touch) {
    for (const el of column.querySelectorAll("button, a[href], [role='combobox'], [role='radio'], [role='switch'], input:not([type='hidden']), textarea")) {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      // A link in a line of text is as tall as the line; only a button-like link needs the area.
      if (el.matches("a:not([data-slot='button'])") && !el.matches("[download]")) continue;
      // The hit area is what answers a touch: the control itself, or the ::after the base layer adds around it.
      el.scrollIntoView({ block: "center", inline: "center" });
      const rect = el.getBoundingClientRect();
      const reach = (size) => Math.max(0, (44 - size) / 2);
      const [dx, dy] = [reach(rect.width), reach(rect.height)];
      const hits = (x, y) => {
        const found = document.elementFromPoint(x, y);
        return found !== null && (el === found || el.contains(found));
      };
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const short = (dy > 0 && !(hits(cx, rect.top - dy + 0.5) && hits(cx, rect.bottom + dy - 0.5))) || (dx > 0 && !(hits(rect.left - dx + 0.5, cy) && hits(rect.right + dx - 0.5, cy)));
      if (short) problems.push(`${name(el)} is ${Math.round(rect.width)} by ${Math.round(rect.height)} on touch, with no 44px hit area`);
    }
  }
  return [...new Set(problems)];
}

// Runs in the page: the focus outline of the focused control against every box that clips it.
function ringProblem() {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const style = getComputedStyle(el);
  if (style.outlineStyle === "none" || parseFloat(style.outlineWidth) === 0) return null;
  // An outline drawn inside (a negative offset, as in a scroller) reaches less far.
  const reach = Math.max(0, parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset));
  const box = el.getBoundingClientRect();
  const ring = { left: box.left - reach, right: box.right + reach, top: box.top - reach, bottom: box.bottom + reach };
  for (let parent = el.parentElement; parent; parent = parent.parentElement) {
    const parentStyle = getComputedStyle(parent);
    const clipsX = ["hidden", "clip", "auto", "scroll"].includes(parentStyle.overflowX);
    if (!clipsX) continue;
    const bounds = parent.getBoundingClientRect();
    if (ring.left < bounds.left - 0.5 || ring.right > bounds.right + 0.5) return `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 20)}" ring is cut by ${parent.tagName.toLowerCase()}${parent.hasAttribute("data-page-frame") ? "[data-page-frame]" : ""}`;
  }
  return null;
}

export default async function designPagesSizes({ page, origin, mockUrl, useProvider, step }) {
  const browser = page.context().browser();
  const saved = await (await page.request.get(`${origin}/api/preferences`)).json();
  const prefs = (data) => page.request.patch(`${origin}/api/preferences`, { data });
  const contexts = [];
  let seed = null;
  try {
    await useProvider();
    seed = await seedPages({ page, origin, mockUrl });
    const storageState = await page.context().storageState();
    for (const textSize of SIZES) {
      await prefs({ ...BASE, textSize });
      for (const height of HEIGHTS) {
        for (const width of WIDTHS) {
          const touch = width <= 768;
          const context = await browser.newContext({ storageState, viewport: { width, height }, hasTouch: touch, isMobile: touch });
          contexts.push(context);
          const target = await context.newPage();
          const found = [];
          for (const entry of PAGES) {
            await target.goto(`${origin}${entry.path}`);
            await target.locator("[data-page-title]").first().waitFor({ state: "attached", timeout: 15_000 });
            await target.evaluate(() => document.fonts.ready.then(() => true));
            if (entry.name === "Tools") {
              // An open tool panel, a running Test and a failing tool in one pass.
              const memoryRow = target.locator("[data-tool-row='memory']");
              await memoryRow.locator("button[aria-expanded]").click();
              await memoryRow.locator("[role='region']").waitFor({ timeout: 15_000 });
              await target.route("**/api/tools/memory/test", () => {});
              await memoryRow.getByRole("button", { name: /^Test(ing)?$/ }).click();
              await eventually(() => memoryRow.getByRole("button", { name: "Testing" }).count(), (count) => count === 1, { timeoutMs: 5_000, what: "Test to be running" });
              await target.locator("[data-mcp-server] button[aria-expanded]").first().click();
            }
            const problems = await target.evaluate(inspect, { touch });
            // Focus: Tab through the page and check each outline.
            if (width === 320 || width === 1440) {
              await target.locator("body").click({ position: { x: 1, y: 1 } }).catch(() => {});
              for (let press = 0; press < 40; press += 1) {
                await target.keyboard.press("Tab");
                const ring = await target.evaluate(ringProblem);
                if (ring) problems.push(ring);
              }
            }
            for (const problem of new Set(problems)) found.push(`${entry.name}: ${problem}`);
          }
          step(`${textSize} ${width}x${height}${touch ? " touch" : ""}: five pages with the longest data, no sideways scroll, no cut text, no overlap, 44px targets on touch, a clear frame and clear focus rings`, found.length === 0, found.slice(0, 6).join("; "));
          await context.close();
        }
      }
    }
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
    if (seed) await seed.cleanup();
    await prefs({ theme: saved.theme, accent: saved.accent, textSize: saved.textSize, chatWidth: saved.chatWidth, replyFont: saved.replyFont });
  }
}
