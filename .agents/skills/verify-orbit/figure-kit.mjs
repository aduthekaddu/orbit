// Helpers the figure scenarios share. Not a scenario: ci-e2e.sh runs every file in scenarios/, so this sits beside it.
import { eventually } from "../../../src/lib/eventually.mjs";

export const PART = '[data-tool-name="render_ui"]';
export const FIGURE = "[data-figure]";

export async function setTheme(page, origin, theme) {
  const response = await page.request.patch(`${origin}/api/preferences`, { data: { theme }, headers: { origin } });
  if (!response.ok()) throw new Error(`theme ${theme}: HTTP ${response.status()}`);
}

/** Opens a new chat, sends `prompt`, and waits until the reply has finished. Returns the chat URL. */
export async function ask(page, origin, prompt, { wait = "done", timeout = 45_000 } = {}) {
  await page.goto(`${origin}/new`);
  const composer = page.getByPlaceholder("Ask anything");
  await composer.fill(prompt);
  await composer.press("Enter");
  await page.locator(PART).first().waitFor({ timeout });
  if (wait === "done") {
    await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout });
    await page.waitForURL(/\/c\/[^/?]+/, { timeout });
  }
  return page.url();
}

/** Sends `prompt` in the open chat without waiting for the reply. */
export async function send(page, prompt) {
  const composer = page.getByPlaceholder("Ask anything");
  await composer.fill(prompt);
  await composer.press("Enter");
}

export async function stateOf(locator) {
  return locator.evaluate((node) => node.closest(`[data-genui-state]`)?.getAttribute("data-genui-state") ?? node.querySelector("[data-genui-state]")?.getAttribute("data-genui-state") ?? null);
}

/** The visible box of an element, rounded to tenths. */
export async function box(locator) {
  const b = await locator.boundingBox();
  return b && { x: Math.round(b.x * 10) / 10, y: Math.round(b.y * 10) / 10, width: Math.round(b.width * 10) / 10, height: Math.round(b.height * 10) / 10 };
}

/**
 * Installed before the page loads: records layout shifts, long tasks and, for the chat stream, the time the streamed
 * tool arguments first hold each marker in `window.__figMarkers` (set by the scenario). The stream is read from a
 * tee of the /api/chat response, so the page reads it exactly as before.
 */
export function instrument() {
  const w = window;
  w.__fig = { shifts: [], longTasks: [], marks: {}, text: "" };
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (!entry.hadRecentInput) w.__fig.shifts.push({ value: entry.value, at: entry.startTime, sources: (entry.sources ?? []).map((s) => s.node?.nodeName ?? "") });
    }).observe({ type: "layout-shift", buffered: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) w.__fig.longTasks.push({ at: entry.startTime, duration: entry.duration });
    }).observe({ type: "longtask", buffered: true });
  } catch {
    // An engine without these entry types records none; the scenario then fails on what it expected to see.
  }
  // Every state a figure part passes through, with when it arrived, its height and its drawn marks.
  w.__fig.states = [];
  const seen = new WeakMap();
  const record = () => {
    for (const node of document.querySelectorAll("[data-genui-state]")) {
      const state = node.getAttribute("data-genui-state");
      if (seen.get(node) === state) continue;
      seen.set(node, state);
      w.__fig.states.push({ state, at: performance.now(), height: node.getBoundingClientRect().height, marks: node.querySelectorAll("[data-mark]").length, busy: node.getAttribute("aria-busy") });
    }
    for (const node of document.querySelectorAll('[data-genui-state="frame"]')) {
      const marks = node.querySelectorAll("[data-mark], path[data-series]").length;
      if (marks) w.__fig.earlyMarks = Math.max(w.__fig.earlyMarks ?? 0, marks);
    }
  };
  const start = () => new MutationObserver(record).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-genui-state", "aria-busy"] });
  if (document.documentElement) start();
  else addEventListener("DOMContentLoaded", start);
  const fetch = w.fetch.bind(w);
  w.fetch = async (input, init) => {
    const response = await fetch(input, init);
    const url = typeof input === "string" ? input : input.url;
    if (!url.includes("/api/chat") || !response.body) return response;
    const [mine, theirs] = response.body.tee();
    const reader = mine.getReader();
    const decoder = new TextDecoder();
    (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        w.__fig.text += decoder.decode(value, { stream: true }).replace(/\\"/g, '"');
        for (const marker of w.__figMarkers ?? []) if (!(marker in w.__fig.marks) && w.__fig.text.includes(marker)) w.__fig.marks[marker] = performance.now();
      }
    })();
    return new Response(theirs, { headers: response.headers, status: response.status, statusText: response.statusText });
  };
}

/** Waits until no finite animation runs on the page, so a measurement sees the drawn state. */
export async function settled(page, timeoutMs = 15_000) {
  await eventually(
    () => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity).length),
    (running) => running === 0,
    { timeoutMs, what: "every figure animation finished" },
  );
}

export async function shareChat(page, origin, chatId) {
  const preview = await page.request.post(`${origin}/api/chats/${chatId}/share/preview`, { data: { leafId: await headOf(page, origin, chatId) }, headers: { origin } });
  if (!preview.ok()) throw new Error(`share preview HTTP ${preview.status()}`);
  const { previewHash, snapshot } = await preview.json();
  const link = await page.request.get(`${origin}/api/chats/${chatId}/share`, { headers: { origin } });
  const { revision } = await link.json();
  const published = await page.request.put(`${origin}/api/chats/${chatId}/share`, {
    data: { leafId: await headOf(page, origin, chatId), expiry: "never", previewHash },
    headers: { origin, "if-match": `"${revision}"` },
  });
  if (!published.ok()) throw new Error(`share publish HTTP ${published.status()}`);
  const { share } = await published.json();
  return { url: new URL(share.url).pathname, snapshot };
}

async function headOf(page, origin, chatId) {
  const chat = await (await page.request.get(`${origin}/api/chats/${chatId}`)).json();
  return chat.headId ?? chat.messages.at(-1).message.id;
}

export const chatIdOf = (url) => new URL(url).pathname.split("/").pop();
