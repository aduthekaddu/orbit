// Helpers the figure scenarios share. Not a scenario: ci-e2e.sh runs every file in scenarios/, so this sits beside it.
import { eventually } from "../../../src/lib/eventually.mjs";

export const PART = '[data-tool-name="render_ui"]';
export const FIGURE = "[data-figure]";

export async function setTheme(page, origin, theme) {
  const response = await page.request.patch(`${origin}/api/preferences`, { data: { theme }, headers: { origin } });
  if (!response.ok()) throw new Error(`theme ${theme}: HTTP ${response.status()}`);
}

/**
 * Opens a new chat and waits until the draft has its own document: `/new` sends the browser on to `/c/<id>?new`, and
 * anything a scenario sets in the page before that is gone.
 */
export async function openNewChat(page, origin) {
  await page.goto(`${origin}/new`);
  await page.waitForURL(/\/c\/[^/?]+/, { timeout: 30_000 });
  await page.getByPlaceholder("Ask anything").waitFor({ timeout: 30_000 });
  await page.waitForLoadState("networkidle").catch(() => {});
}

/** Opens a new chat, sends `prompt`, and waits until the reply has finished. Returns the chat URL. */
export async function ask(page, origin, prompt, { wait = "done", timeout = 45_000 } = {}) {
  await openNewChat(page, origin);
  const composer = page.getByPlaceholder("Ask anything");
  await composer.fill(prompt);
  await composer.press("Enter");
  await page.locator(PART).first().waitFor({ timeout });
  if (wait === "done") {
    await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout });
    await page.waitForURL(/\/c\/[^/?]+/, { timeout });
    // A view settles after its reply ends: its drawing's code may still be loading.
    await eventually(() => page.evaluate((part) => [...document.querySelectorAll(part)].map((node) => node.querySelector("[data-genui-state]")?.getAttribute("data-genui-state") ?? null), PART), (states) => states.length > 0 && states.every((state) => state !== null && state !== "waiting" && state !== "frame"), { timeoutMs: timeout, what: "every view in the reply to settle" });
  }
  return page.url();
}

/** Sends `prompt` in the open chat and waits until the reply has started, without waiting for it to end. */
export async function send(page, prompt) {
  const replies = page.locator('[data-message-role="assistant"]');
  const before = await replies.count();
  const composer = page.getByPlaceholder("Ask anything");
  await composer.fill(prompt);
  await composer.press("Enter");
  await eventually(() => replies.count(), (count) => count > before, { timeoutMs: 30_000, what: "the reply to start" });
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
      // Where each moved node sits: in a figure's part, after a part in its reply (the reply's own footer, which any
      // growth of a streaming reply moves), elsewhere in a message, or on the page around the thread.
      const element = (node) => (node?.nodeType === 1 ? node : node?.parentElement ?? null);
      const where = (node) => {
        const el = element(node);
        const message = el?.closest("[data-message-role]");
        if (!el || !message) return "page";
        if (el.closest('[data-tool-name="render_ui"]')) return "part";
        const parts = [...message.querySelectorAll('[data-tool-name="render_ui"]')];
        return parts.some((part) => part.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) ? "after" : "thread";
      };
      for (const entry of list.getEntries()) {
        if (entry.hadRecentInput) continue;
        const places = (entry.sources ?? []).map((s) => where(s.node));
        w.__fig.shifts.push({ value: entry.value, at: entry.startTime, sources: (entry.sources ?? []).map((s) => s.node?.nodeName ?? ""), where: places, inThread: places.some((place) => place !== "page") });
      }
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
      const outline = node.querySelector("[data-fig-outline] > div");
      w.__fig.states.push({ state, at: performance.now(), height: node.getBoundingClientRect().height, marks: node.querySelectorAll("[data-mark]").length, busy: node.getAttribute("aria-busy"), outline: outline ? Math.round(outline.getBoundingClientRect().height * 10) / 10 : null });
    }
    for (const node of document.querySelectorAll('[data-genui-state="frame"]')) {
      const marks = node.querySelectorAll("[data-mark], path[data-series]").length;
      if (marks) w.__fig.earlyMarks = Math.max(w.__fig.earlyMarks ?? 0, marks);
      if (w.__fig.titleAt === undefined && node.querySelector("[data-fig-title]")) w.__fig.titleAt = performance.now();
    }
  };
  // Each figure's size every time it changes: its state, its height and its top relative to its message, read once a
  // frame, so a second jump after the drawing replaced the frame (a late row, a font) shows as its own sample.
  w.__fig.sizes = [];
  const sized = new WeakMap();
  const sample = () => {
    for (const node of document.querySelectorAll("[data-genui-state]")) {
      const box = node.getBoundingClientRect();
      const message = node.closest("[data-message-role]")?.getBoundingClientRect();
      const state = node.getAttribute("data-genui-state");
      const top = message ? box.top - message.top : box.top;
      const before = sized.get(node);
      if (before && before.state === state && Math.abs(before.height - box.height) < 0.25 && Math.abs(before.top - top) < 0.25) continue;
      const entry = { state, height: box.height, top, at: performance.now() };
      sized.set(node, entry);
      w.__fig.sizes.push(entry);
    }
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
  // The document itself, not its root element: a root React renders again would leave an observer behind.
  new MutationObserver(record).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-genui-state", "aria-busy"] });
  const fetch = w.fetch.bind(w);
  w.fetch = async (input, init) => {
    const response = await fetch(input, init);
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes("/api/chat") || !response.body) return response;
    const [mine, theirs] = response.body.tee();
    const reader = mine.getReader();
    const decoder = new TextDecoder();
    // The stream is server-sent events; a tool call's arguments arrive as tool-input-delta events, in pieces that can
    // split a marker, so the markers are searched in the arguments as rebuilt, not in the raw stream.
    (async () => {
      let pending = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          let event;
          try {
            event = JSON.parse(line.slice(6));
          } catch {
            continue;
          }
          if (event?.type === "tool-input-delta" && typeof event.inputTextDelta === "string") w.__fig.text += event.inputTextDelta;
          else if (event?.type === "tool-input-start") w.__fig.text = "";
        }
        for (const marker of w.__figMarkers ?? []) if (!(marker in w.__fig.marks) && w.__fig.text.includes(marker)) w.__fig.marks[marker] = performance.now();
      }
    })();
    return new Response(theirs, { headers: response.headers, status: response.status, statusText: response.statusText });
  };
}

/**
 * Brings every figure into view, as a reader scrolling would, until each has drawn, then waits for the motion to end.
 * A figure draws only once it is near the view, and one whose code arrives after a pass has moved on stays undrawn, so
 * each pass brings in the figures that still show their frame or a drawing with no marks.
 */
export async function drawAll(page) {
  let pass = 0;
  await eventually(() => page.evaluate(async (first) => {
    const undrawn = () => [...document.querySelectorAll("[data-figure]")].filter((figure) => {
      const state = figure.getAttribute("data-genui-state");
      return state === "frame" || (state === "ready" && !figure.querySelector("[data-mark]"));
    });
    // The first pass brings in every figure, so each plays its draw-in; the later ones only those still undrawn.
    for (const figure of first ? document.querySelectorAll("[data-figure]") : undrawn()) {
      figure.scrollIntoView({ block: "center" });
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }
    return undrawn().length;
  }, pass++ === 0), (left) => left === 0, { timeoutMs: 30_000, what: "every figure drawn" }).catch(() => {});
  await page.evaluate(() => window.scrollTo(0, 0));
  await settled(page);
}

/**
 * Waits until no finite animation runs on the page, so a measurement sees the drawn state. A scroll-driven animation
 * (the share page bar's hairline) runs for as long as the page does, so only animations on the document's clock count.
 */
export async function settled(page, timeoutMs = 15_000) {
  await eventually(
    () => page.evaluate(() => document.getAnimations().filter((a) => a.timeline === document.timeline && a.playState === "running" && a.effect?.getTiming().iterations !== Infinity).length),
    (running) => running === 0,
    { timeoutMs, what: "every figure animation finished" },
  );
}

/** Stops sharing a chat, so a scenario leaves no shared link for the next one: share.mjs reads the whole list. */
export async function stopSharing(page, origin, chatId) {
  const link = await page.request.get(`${origin}/api/chats/${chatId}/share`, { headers: { origin } });
  const { revision } = await link.json();
  const stopped = await page.request.delete(`${origin}/api/chats/${chatId}/share`, { headers: { origin, "if-match": `"${revision}"` } });
  if (stopped.status() !== 204) throw new Error(`stop sharing HTTP ${stopped.status()}`);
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
