import { eventually } from "../../../../src/lib/eventually.mjs";
import { addFormShown, entryScreens, openScreen, seedEntry } from "../entry-kit.mjs";

// Slice 32 size sweep: the entry screens (sign in, sign up with an error, invite not valid, first run step one, step
// two of each kind with an error, Choose a model with 40 more models, Provider unavailable, a share page with a long
// chat, a code block, a figure and a file, and both not-found pages) at widths 320 to 2560, heights 812 and 375, and
// the text sizes md and xl. Each screen loads once per pointer (touch up to 768, a mouse above) and is resized in
// place. At every size: no sideways scroll, no cut text, the column at its width and never at the edge, a 44px hit
// area for every control on touch, and for each control a keyboard reaches: a visible focus outline, inside every box that clips
// it on either axis, on screen and not under another element (the share bar). At 375 high, the height left with a soft
// keyboard open, Tab also reaches Submit and activates it.

const WIDTHS = [320, 375, 390, 480, 768, 1024, 1440, 1920, 2560];
const HEIGHTS = [812, 375];
const SIZES = ["md", "xl"];
// The widest each screen's column may be at the md text size: the entry column, the first run's and the share page's
// (the chat column).
const COLUMN = { "first-run": 480, "first-run-openai-compatible-error": 480, "first-run-anthropic-error": 480, "choose-a-model": 480, "provider-unavailable": 480, share: 736 };

// The submit a keyboard can reach: not a disabled Save that waits for a change.
const SUBMIT = "[data-ink], form button[type='submit']:not([disabled])";

// Runs in the page: what is wrong with the layout at this size, as short sentences.
function inspect({ touch, widest }) {
  const problems = [];
  const name = (el) => `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 24)}"`;
  if (document.documentElement.scrollWidth > innerWidth) problems.push(`the window scrolls sideways (${document.documentElement.scrollWidth} > ${innerWidth})`);
  const column = document.querySelector("[data-first-run], article, [data-entry-column]");
  if (!column) return ["no column ([data-entry-column], [data-first-run] or article)"];
  const box = column.getBoundingClientRect();
  // The columns are in rem, so the text size scales them.
  widest *= parseFloat(getComputedStyle(document.documentElement).fontSize) / 16;
  if (box.width > widest + 0.5) problems.push(`the column is ${Math.round(box.width)} wide, more than ${widest}`);
  const pane = document.querySelector("[data-pane-frame]")?.getBoundingClientRect() ?? { left: 0, right: innerWidth };
  if (box.left < Math.max(0, pane.left) + 15.5 || box.right > Math.min(innerWidth, pane.right) - 15.5) problems.push(`the column is under 16px from the edge (${Math.round(box.left)} to ${Math.round(box.right)} in ${innerWidth})`);
  const main = document.querySelector("main") ?? document.body;
  for (const el of main.querySelectorAll("*")) {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || el.closest("[aria-hidden='true'], .sr-only, pre, [data-slot='scroll-fade'], [class*='overflow-x-auto']")) continue;
    const text = (el.textContent ?? "").trim();
    const clips = ["hidden", "clip"].includes(style.overflowX) && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0;
    if (clips && text && style.textOverflow !== "ellipsis") problems.push(`${name(el)} is cut (${el.scrollWidth} > ${el.clientWidth})`);
    // A box that hides its overflow below cuts its text there too, unless it is a line clamp (an ellipsis on purpose).
    const clipsDown = ["hidden", "clip"].includes(style.overflowY) && el.scrollHeight > el.clientHeight + 1 && el.clientHeight > 0 && style.webkitLineClamp === "none";
    if (clipsDown && text) problems.push(`${name(el)} is cut at the bottom (${el.scrollHeight} > ${el.clientHeight})`);
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && text && rect.right > innerWidth + 1) problems.push(`${name(el)} runs past the window (${Math.round(rect.right)} > ${innerWidth})`);
  }
  if (touch) {
    for (const el of main.querySelectorAll("button, a[href], [role='combobox'], [role='radio'], input:not([type='hidden'])")) {
      const rect0 = el.getBoundingClientRect();
      if (rect0.width === 0 || rect0.height === 0 || el.closest("[data-message-role] .reply-prose p, [data-message-role] li")) continue;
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
    window.scrollTo(0, 0);
  }
  return [...new Set(problems)];
}

// Runs in the page: what is wrong with the focused control. It has a visible outline, it is on screen and nothing sits over
// it, and the outline is inside every box that clips it, on both axes.
function focusProblem() {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const who = `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 20)}"`;
  const style = getComputedStyle(el);
  // A generated figure takes focus on its drawing and shows the mark in focus inside it (figures.css .fig-focus-ring), so
  // its svg has no outline of its own. That cue is the figure slice's to check (figures-a11y).
  if (el.matches(".fig-svg")) return null;
  const outline = style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0 && !/rgba\([^)]*, 0\)$/.test(style.outlineColor);
  if (!outline && !el.matches("[data-highlighted]")) return `${who} has no visible focus outline`;
  const box = el.getBoundingClientRect();
  // After the touch emulation goes from a wide window back to 320, Chrome can keep the page zoomed out with a wider layout
  // window (a scale under 1, or a layout window a few pixels off the screen's). Its screen is then not the one a person has, so only
  // a page whose layout window is the screen is held to being on screen and not covered.
  const screen = window.visualViewport;
  if (!screen || (screen.scale >= 0.99 && Math.abs(innerWidth - screen.width) < 1.5 && Math.abs(innerHeight - screen.height) < 1.5)) {
    // The share page's sticky bar takes the top of the window. A control taller than what is left (a 350px code block at
    // 375 high) cannot fit, whatever the browser does, so only one that fits is held to it.
    const barHeight = document.querySelector("[data-share-bar]")?.getBoundingClientRect().height ?? 0;
    if (box.width > 0 && (box.bottom > innerHeight + 0.5 || box.top < barHeight - 0.5) && box.height <= innerHeight - barHeight) return `${who} is off screen after Tab (${Math.round(box.top)} to ${Math.round(box.bottom)} in ${innerHeight})`;
    const x = Math.min(Math.max(box.left + box.width / 2, 0), innerWidth - 1);
    const y = Math.min(Math.max(box.top + box.height / 2, 0), innerHeight - 1);
    const hit = document.elementFromPoint(x, y);
    if (hit && !(hit === el || el.contains(hit) || hit.contains(el))) return `${who} is under ${hit.tagName.toLowerCase()} ${hit.getAttribute("data-share-bar") === null ? "" : "(the share bar) "}after Tab`;
  }
  const reach = Math.max(0, parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset));
  const ring = { left: box.left - reach, right: box.right + reach, top: box.top - reach, bottom: box.bottom + reach };
  for (let parent = el.parentElement; parent; parent = parent.parentElement) {
    const parentStyle = getComputedStyle(parent);
    const bounds = parent.getBoundingClientRect();
    if (["hidden", "clip", "auto", "scroll"].includes(parentStyle.overflowX) && (ring.left < bounds.left - 0.5 || ring.right > bounds.right + 0.5)) return `${who} ring is cut by ${parent.tagName.toLowerCase()} on the sides`;
    // Down the page a scroll box moves its content, so only a box that hides its overflow cuts the ring above or below.
    if (["hidden", "clip"].includes(parentStyle.overflowY) && (ring.top < bounds.top - 0.5 || ring.bottom > bounds.bottom + 0.5)) return `${who} ring is cut by ${parent.tagName.toLowerCase()} above or below`;
  }
  return null;
}

/** The focused control's problem once the browser has finished scrolling it into view: null as soon as it has none. */
async function focusProblemSettled(target) {
  let last = null;
  await eventually(async () => (last = await target.evaluate(focusProblem)), (problem) => problem === null, { timeoutMs: 4_000, intervalMs: 100, what: "the focused control to settle on screen" }).catch(() => {});
  return last;
}

/** Tab to Submit with the keyboard and, where its form is empty, press it: the browser then focuses the first missing field. */
async function reachSubmit(target, where, found, activate) {
  await target.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
  const onSubmit = () => target.evaluate((selector) => document.activeElement?.matches(selector) ?? false, SUBMIT);
  let reached = false;
  for (let press = 0; press < 14 && !reached; press += 1) {
    await target.keyboard.press("Tab");
    reached = await onSubmit();
  }
  if (!reached) {
    found.push(`${where}: Tab does not reach Submit`);
    return;
  }
  const problem = await focusProblemSettled(target);
  if (problem) found.push(`${where}: Submit, ${problem}`);
  if (!activate) return;
  await target.keyboard.press("Enter");
  const field = await eventually(() => target.evaluate(() => {
    const el = document.activeElement;
    if (!el?.matches("input:invalid")) return null;
    const box = el.getBoundingClientRect();
    return box.top >= -0.5 && box.bottom <= innerHeight + 0.5;
  }), (visible) => visible !== null, { timeoutMs: 5_000, what: "Enter on Submit to focus the first missing field" }).catch(() => null);
  if (field !== true) found.push(`${where}: Enter on Submit ${field === null ? "did not focus the first missing field" : "left the missing field off screen"}`);
}

export default async function designEntrySizes({ page, origin, useProvider, signInMember, step, shot }) {
  const browser = page.context().browser();
  const contexts = [];
  let seed = null;
  try {
    seed = await seedEntry({ page, origin, useProvider });
    const admin = await page.context().storageState();
    for (const touch of [true, false]) {
      // Provider unavailable comes first and needs Personal mode, which removes the member, so each pass signs it in anew.
      await seed.enter("personal");
      const member = await signInMember();
      contexts.push(member);
      const memberState = await member.storageState();
      const widths = WIDTHS.filter((width) => (width <= 768) === touch);
      const options = { viewport: { width: widths[0], height: 812 }, hasTouch: touch, isMobile: touch };
      const sessions = {
        out: await browser.newContext(options),
        member: await browser.newContext({ ...options, storageState: memberState }),
        admin: await browser.newContext({ ...options, storageState: admin }),
      };
      contexts.push(...Object.values(sessions));
      for (const screen of entryScreens(seed.token)) {
        const found = [];
        try {
          await seed.enter(screen.mode);
          const target = await sessions[screen.who].newPage();
          await openScreen(target, origin, screen);
          if (screen.noAddForm) for (const shown of await addFormShown(target)) found.push(`a member who cannot add a connection sees the add form: ${shown}`);
          for (const textSize of SIZES) {
            await target.evaluate((value) => { document.documentElement.dataset.textSize = value; }, textSize);
            for (const height of HEIGHTS) {
              for (const width of widths) {
                await target.setViewportSize({ width, height });
                await target.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
                const where = `${textSize} ${width}x${height}`;
                for (const problem of await target.evaluate(inspect, { touch, widest: COLUMN[screen.name] ?? 360 })) found.push(`${where}: ${problem}`);
                if (textSize === "md" && height === 812 && (width === 375 || width === 1440)) await shot(`${screen.name}-${width}`, target);
                if (width === 320 || width === 1440) {
                  await target.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
                  for (let press = 0; press < 12; press += 1) {
                    await target.keyboard.press("Tab");
                    const problem = await focusProblemSettled(target);
                    if (problem) found.push(`${where}: ${problem}`);
                  }
                  // At 375 high the soft keyboard leaves about this much: Submit must be reachable and work.
                  if (height === 375 && textSize === "md" && screen.name !== "share" && (await target.locator(SUBMIT).count()) > 0) await reachSubmit(target, where, found, screen.name === "sign-in");
                }
              }
            }
          }
          await target.close();
        } catch (error) {
          found.push(`the sweep could not finish: ${String(error.message).split("\n")[0]}`);
        }
        const unique = [...new Set(found)];
        step(`${screen.name}${touch ? " on touch" : ""}, widths ${widths[0]} to ${widths.at(-1)}, heights 812 and 375, md and xl: no sideways scroll, no cut text, the column in its width and off the edge, 44px targets on touch, a visible focus outline that is not cut or covered, Submit reachable at 375 high`, unique.length === 0, `${unique.length} problems: ${unique.slice(0, 5).join("; ")}`);
      }
    }
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
    if (seed) {
      const left = await seed.cleanup();
      step("cleanup removed the shared chats and restored Personal mode", left.length === 0, left.join("; "));
    }
  }
}
