import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { eventually } from "../../../../src/lib/eventually.mjs";
import { LONG_LABEL, seedPages } from "../pages-kit.mjs";

// Slice 31 review round: what a review of PR 493 claimed, one step each, so each can fail.
// 1 Retry in the Default model form saves nothing. 2 Settings' Memory row is the switch alone. 3 The memory editor's Kind
// and the MCP Auth control have names and work by keyboard. 4 A dialog stays attached through its exit, gives focus back
// to its opener, and opens fresh. 5 One title in the accessibility tree. 6 Pages keep the 736px column with a Wide chat.
// 7 The Models heading with its search fits at 320px and the largest text; the touch minimum of Setup instructions and
// Schema holds at the corners.

const FIXTURE = JSON.parse(readFileSync(new URL("../data/prototype-core.json", import.meta.url), "utf8"));
const EXIT = { calm: FIXTURE.calmDialog.exit.opacity.duration, large: FIXTURE.largeDialog.exit.opacity.duration };
const BASE = { theme: "dark", accent: "pear", textSize: "md", chatWidth: "normal", replyFont: "sans" };
const PAGES = ["/settings", "/memory", "/tools", "/files", "/admin"];

// Runs in the page: the touch area of a control, sampled at its corners and edges, and whether its neighbours stay out of it.
function hitArea(el) {
  el.scrollIntoView({ block: "center", inline: "center" });
  const r = el.getBoundingClientRect();
  const w = Math.max(44, r.width);
  const h = Math.max(44, r.height);
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const [L, R, T, B] = [cx - w / 2, cx + w / 2, cy - h / 2, cy + h / 2];
  const hits = ([x, y]) => {
    const found = document.elementFromPoint(x, y);
    return found !== null && (found === el || el.contains(found));
  };
  // The corners are sampled 3px in, because a rounded corner does not answer a touch at its very edge.
  const inside = [[L + 3, T + 3], [R - 3, T + 3], [L + 3, B - 3], [R - 3, B - 3], [cx, T + 1], [cx, B - 1], [L + 1, cy], [R - 1, cy]];
  const outside = [[L - 3, cy], [R + 3, cy], [cx, T - 3], [cx, B + 3]];
  return { box: `${Math.round(r.width)}x${Math.round(r.height)}`, missed: inside.filter((point) => !hits(point)).length, leaks: outside.filter(hits).length };
}

// Runs in the page: the headings of the accessibility tree that are not hidden.
const treeTitles = () =>
  [...document.querySelectorAll("h1")]
    .filter((el) => {
      for (let node = el; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === "none" || style.visibility === "hidden" || node.getAttribute("aria-hidden") === "true") return false;
      }
      return true;
    })
    .map((el) => (el.textContent ?? "").trim());

export default async function designPagesReview({ page, origin, mockUrl, useProvider, step, shot }) {
  const browser = page.context().browser();
  const prefs = (data) => page.request.patch(`${origin}/api/preferences`, { data });
  const saved = await (await page.request.get(`${origin}/api/preferences`)).json();
  const contexts = [];
  let seed = null;
  const open = async (viewport, options = {}) => {
    const context = await browser.newContext({ storageState: await page.context().storageState(), viewport, ...options });
    contexts.push(context);
    return context;
  };
  const part = async (name, run) => {
    try {
      await run();
    } catch (error) {
      step(`${name}: the check could not finish`, false, String(error.message).split("\n")[0]);
    }
  };
  const goto = async (target, path) => {
    await target.goto(`${origin}${path}`);
    await target.evaluate(() => document.fonts.ready.then(() => true));
  };

  try {
    await useProvider();
    await prefs(BASE);
    seed = await seedPages({ page, origin, mockUrl });

    // 1. Retry beside a failed model list is not a Save.
    await part("Retry", async () => {
      const target = await (await open({ width: 1440, height: 900 })).newPage();
      let listRequests = 0;
      const saves = [];
      await target.route(/\/api\/connections\/[^/]+\/models$/, (route) => {
        listRequests += 1;
        return route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "Could not load models." }) });
      });
      target.on("request", (request) => {
        if (request.method() === "PUT" && new URL(request.url()).pathname === "/api/preferences/model") saves.push(request.url());
      });
      await goto(target, "/settings");
      const form = target.locator("form#default-model");
      const retry = form.getByRole("button", { name: "Retry" });
      await retry.waitFor({ timeout: 15_000 });
      await form.getByLabel("Model", { exact: true }).fill("draft-model");
      const before = listRequests;
      await retry.click();
      await eventually(() => listRequests, (count) => count > before, { timeoutMs: 10_000, what: "the list to be asked again" });
      await target.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      step("Retry beside a failed model list asks for the list again and saves nothing", saves.length === 0, `${saves.length} save requests`);
    });

    // 2. The Memory row on Settings is the switch alone.
    await part("Memory row", async () => {
      const target = await (await open({ width: 1440, height: 900 })).newPage();
      await goto(target, "/settings");
      const section = target.locator("section#memory");
      const extras = await section.evaluate((el) => ({
        test: [...el.querySelectorAll("button")].some((button) => /^Test/.test((button.textContent ?? "").trim())),
        status: el.querySelectorAll('[data-slot="status"]').length,
        link: [...el.querySelectorAll("a")].some((a) => /Setup instructions|Configure/.test(a.textContent ?? "")),
        sw: el.querySelectorAll('[role="switch"]').length,
      }));
      step("Settings' Memory row is the switch alone: no Test, no status word, no setup link", !extras.test && extras.status === 0 && !extras.link && extras.sw === 1, JSON.stringify(extras));
    });

    // 3. Controls of the system: names and keyboard.
    await part("memory editor Kind", async () => {
      const target = await (await open({ width: 1440, height: 900 })).newPage();
      await goto(target, "/memory");
      await target.getByRole("button", { name: "Edit" }).first().click();
      const kind = target.getByRole("combobox", { name: "Kind", exact: true });
      await kind.focus();
      const before = (await kind.textContent())?.trim();
      const seen = [];
      const look = async (label) => seen.push(`${label}: ${await target.evaluate(() => `${document.activeElement?.getAttribute("role")}:${document.activeElement?.textContent}/${[...document.querySelectorAll('[role=option]')].map((o) => o.textContent + (o.hasAttribute("data-highlighted") ? "*" : "")).join(",")}`)}`);
      await target.keyboard.press("Enter");
      await target.getByRole("option").first().waitFor({ timeout: 5_000 });
      await eventually(() => target.evaluate(() => document.activeElement?.getAttribute("role")), (role) => role === "option", { timeoutMs: 5_000, what: "focus to enter the list" });
      await target.locator('[role="option"][data-highlighted]').waitFor({ timeout: 5_000 });
      await look("open");
      // The list takes arrow keys once it has settled, so the key is pressed until the highlight moves.
      await eventually(async () => {
        await target.keyboard.press("ArrowUp");
        return target.evaluate(() => document.activeElement?.textContent);
      }, (text) => text !== before, { timeoutMs: 5_000, what: "the highlight to move up" });
      await look("up");

      await target.keyboard.press("Enter");
      const after = await eventually(async () => (await kind.textContent())?.trim(), (text) => text !== before, { timeoutMs: 3_000, what: "Kind to change by keyboard" }).catch(() => before);
      step("the memory editor's Kind is a named combobox that changes by keyboard", after !== before, `${before} to ${after}; ${seen.join("; ")}`);
    });
    // The final pass: a sentence keeps the spacing of its commas and periods. Tabular figures widen them in this font, which
    // spaced "Dec 11, 2026" as "Dec 11 , 2026" in a memory's note and in the dream line. A finished dream is seeded, so
    // both the dream line and a dated note must be on the page and are measured on their own.
    await part("memory prose", async () => {
      const userId = (await (await page.request.get(`${origin}/api/auth/get-session`)).json())?.user?.id;
      if (!userId) throw new Error("no signed-in account to seed a finished dream for");
      const dreamDate = "2098-06-01";
      const db = new Database(fileURLToPath(new URL("../../../../.verify/sandbox/data/orbit.db", import.meta.url)), { fileMustExist: true, timeout: 5_000 });
      try {
        db.prepare("DELETE FROM memory_runs WHERE user_id = ? AND date = ?").run(userId, dreamDate);
        db.prepare(`INSERT INTO memory_runs (user_id, date, state, started_at, finished_at, chat_ids, done_chat_ids, retry_chat_ids, added, merged, error)
          VALUES (?, ?, 'done', ?, ?, '["a","b"]', '["a","b"]', '[]', 3, 1, NULL)`).run(userId, dreamDate, Date.UTC(2026, 11, 11, 3, 0), Date.UTC(2026, 11, 11, 3, 5));
        const target = await (await open({ width: 375, height: 812 })).newPage();
        await goto(target, "/memory");
        await target.getByText(/^Last dream /).first().waitFor({ timeout: 15_000 });
        await target.getByText(/[A-Z][a-z]{2} \d{1,2}, \d{4}/).first().waitFor({ timeout: 15_000 });
        const read = await target.evaluate(() => {
          const kinds = { "the dream line": /^Last dream /, "a memory's dated note": /^(Used )?[A-Z][a-z]{2} \d{1,2}, \d{4}/ };
          const result = Object.fromEntries(Object.keys(kinds).map((name) => [name, { found: 0, wide: [] }]));
          const walker = document.createTreeWalker(document.querySelector("main"), NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const el = node.parentElement;
            const text = node.textContent.trim();
            const name = Object.keys(kinds).find((key) => kinds[key].test(text));
            if (!name || !el || !el.checkVisibility()) continue;
            result[name].found += 1;
            for (const match of node.textContent.matchAll(/[,.] /g)) {
              const range = document.createRange();
              range.setStart(node, match.index);
              range.setEnd(node, match.index + 1);
              const drawn = range.getBoundingClientRect().width;
              const probe = document.createElement("span");
              probe.textContent = match[0][0];
              probe.style.cssText = "position:absolute;visibility:hidden;white-space:pre;font-variant-numeric:normal";
              el.appendChild(probe);
              const plain = probe.getBoundingClientRect().width;
              probe.remove();
              if (drawn > plain + 0.4) result[name].wide.push(`"${node.textContent.slice(Math.max(0, match.index - 8), match.index + 3).trim()}" ${drawn.toFixed(1)}px, plain ${plain.toFixed(1)}px`);
            }
          }
          return result;
        });
        for (const [name, found] of Object.entries(read)) {
          step(`memory prose: ${name} is on the page and its commas and periods keep their plain width`, found.found > 0 && found.wide.length === 0, found.found === 0 ? `${name} is not on the page` : found.wide.slice(0, 3).join("; "));
        }
      } finally {
        try {
          db.prepare("DELETE FROM memory_runs WHERE user_id = ? AND date = ?").run(userId, dreamDate);
        } finally {
          db.close();
        }
      }
    });
    await part("MCP Auth", async () => {
      const target = await (await open({ width: 1440, height: 900 })).newPage();
      await goto(target, "/tools");
      await target.getByRole("button", { name: "Add server", exact: true }).click();
      const group = target.getByRole("radiogroup", { name: "Auth", exact: true });
      await group.waitFor({ timeout: 5_000 });
      const none = group.getByRole("radio", { name: "None", exact: true });
      await none.focus();
      await target.keyboard.press("ArrowRight");
      const bearer = group.getByRole("radio", { name: "Bearer token", exact: true });
      await eventually(() => bearer.getAttribute("aria-checked"), (value) => value === "true", { timeoutMs: 5_000, what: "Bearer token to be checked by the arrow key" });
      step("the MCP Auth control is a named radio group of None, Bearer token and OAuth that moves by arrow key and shows Token", (await group.getByRole("radio").count()) === 3 && (await target.getByLabel("Token", { exact: true }).isVisible()));
    });

    // 4. Dialogs: attached through the exit, focus back to the opener, fresh content on reopening.
    const exits = [
      ["Add connection", EXIT.large, "/settings", (t) => t.locator("#connections").getByRole("button", { name: "Add", exact: true })],
      ["Delete connection", EXIT.calm, "/settings", (t) => t.getByRole("button", { name: `Delete ${LONG_LABEL}` })],
      ["Stop sharing", EXIT.calm, "/settings", (t) => t.getByRole("button", { name: "Stop sharing", exact: true }).first()],
      ["Add MCP server", EXIT.large, "/tools", (t) => t.getByRole("button", { name: "Add server", exact: true })],
      ["Disconnect MCP server", EXIT.calm, "/tools", (t) => t.getByRole("button", { name: "Disconnect", exact: true }), async (t) => t.locator("[data-mcp-server] button[aria-expanded]").first().click()],
      ["Delete file", EXIT.calm, "/files", (t) => t.getByRole("button", { name: /^Delete packing-notes/ })],
    ];
    for (const [name, duration, path, opener, before] of exits) {
      await part(`exit of ${name}`, async () => {
        const target = await (await open({ width: 1440, height: 900 })).newPage();
        await goto(target, path);
        if (before) await before(target);
        const button = opener(target);
        await button.waitFor({ timeout: 10_000 });
        const handle = await button.elementHandle();
        await button.click();
        const content = target.locator('[data-slot="dialog-content"]');
        await content.waitFor({ state: "visible", timeout: 10_000 });
        await target.evaluate(() => {
          window.__gone = new Promise((resolve) => {
            const started = performance.now();
            const check = () => (document.querySelector('[data-slot="dialog-content"]') ? requestAnimationFrame(check) : resolve(performance.now() - started));
            window.__closeState = null;
            document.addEventListener("keydown", () => { window.__closeState = "pressed"; }, { once: true, capture: true });
            requestAnimationFrame(check);
          });
        });
        await target.keyboard.press("Escape");
        const attached = await target.evaluate(() => window.__gone);
        const returned = await eventually(() => target.evaluate((node) => node === document.activeElement, handle), Boolean, { timeoutMs: 3_000, what: `focus back on the ${name} opener` }).then(() => true, () => false);
        step(`${name}: stays attached for its ${duration}ms exit, then gives focus back to its opener`, attached >= duration - 20 && returned, `attached ${Math.round(attached)}ms, focus back ${returned}`);
      });
    }
    await part("reopened dialogs", async () => {
      const target = await (await open({ width: 1440, height: 900 })).newPage();
      await goto(target, "/settings");
      const add = target.locator("#connections").getByRole("button", { name: "Add", exact: true });
      await add.click();
      await target.locator('[data-connection-kind="openai-compatible"]').click();
      await target.getByLabel("Name", { exact: true }).fill("stale draft");
      await target.keyboard.press("Escape");
      await target.locator('[data-slot="dialog-content"]').waitFor({ state: "detached", timeout: 5_000 });
      await add.click();
      const kindShown = await target.locator('[data-connection-kind="openai-compatible"]').isVisible();
      step("a reopened Add connection dialog asks for the kind again, with no draft", kindShown);
      await target.keyboard.press("Escape");
      await target.locator('[data-slot="dialog-content"]').waitFor({ state: "detached", timeout: 5_000 });
      const first = target.getByRole("button", { name: /^Delete Mock$/ });
      const second = target.getByRole("button", { name: `Delete ${LONG_LABEL}` });
      await first.click();
      const title = await target.getByRole("dialog").getByRole("heading").textContent();
      await target.keyboard.press("Escape");
      await target.locator('[data-slot="dialog-content"]').waitFor({ state: "detached", timeout: 5_000 });
      await second.click();
      const next = await target.getByRole("dialog").getByRole("heading").textContent();
      step("a reopened Delete confirm names the connection it was opened for", /Mock\?$/.test(title ?? "") && (next ?? "").includes("Provider connection label"), `${title} then ${next?.slice(0, 40)}`);
      await target.keyboard.press("Escape");
      await target.locator('[data-slot="dialog-content"]').waitFor({ state: "detached", timeout: 5_000 });
      await goto(target, "/tools");
      const server = target.getByRole("button", { name: "Add server", exact: true });
      await server.click();
      await target.getByLabel("Label", { exact: true }).fill("stale server");
      await target.keyboard.press("Escape");
      await target.locator('[data-slot="dialog-content"]').waitFor({ state: "detached", timeout: 5_000 });
      await server.click();
      step("a reopened Add server dialog is empty", (await target.getByLabel("Label", { exact: true }).inputValue()) === "");
      await target.keyboard.press("Escape");
    });
    await part("a saved connection", async () => {
      const target = await (await open({ width: 1440, height: 900 })).newPage();
      await goto(target, "/settings");
      const add = target.locator("#connections").getByRole("button", { name: "Add", exact: true });
      await add.click();
      await target.locator('[data-connection-kind="openai-compatible"]').click();
      await target.getByLabel("Name", { exact: true }).fill("Review connection");
      await target.getByLabel("Server address", { exact: true }).fill(mockUrl);
      await target.getByLabel("API key", { exact: true }).fill("test-key-not-real");
      await target.getByRole("dialog").getByRole("button", { name: "Add", exact: true }).click();
      await target.locator('[data-slot="dialog-content"]').waitFor({ state: "detached", timeout: 10_000 });
      const returned = await eventually(() => add.evaluate((node) => node === document.activeElement), Boolean, { timeoutMs: 3_000, what: "focus back on Add" }).then(() => true, () => false);
      step("after a saved connection focus is back on Add", returned);
      const { connections } = await (await page.request.get(`${origin}/api/connections`)).json().then((body) => ({ connections: body.connections ?? body }));
      for (const connection of connections.filter((entry) => entry.label === "Review connection")) await page.request.delete(`${origin}/api/connections/${connection.id}`);
    });

    // 5. One title in the accessibility tree.
    await part("titles", async () => {
      const phone = await (await open({ width: 375, height: 812 })).newPage();
      await goto(phone, "/settings");
      const titles = await phone.evaluate(treeTitles);
      step("on a phone exactly one title is in the accessibility tree", titles.length === 1, JSON.stringify(titles));
      const collapsed = await open({ width: 1440, height: 900 });
      await collapsed.addCookies([{ name: "orbit-sidebar", value: "collapsed", url: origin }]);
      const wide = await collapsed.newPage();
      await goto(wide, "/settings");
      step("with the sidebar collapsed Settings shows exactly one title", (await wide.evaluate(treeTitles)).length === 1, JSON.stringify(await wide.evaluate(treeTitles)));
      await goto(wide, "/artifacts");
      const artifacts = await wide.evaluate(treeTitles);
      step("with the sidebar collapsed the Artifacts page keeps its title in the header", artifacts.length >= 1 && artifacts.includes("Artifacts"), JSON.stringify(artifacts));
    });

    // 6. The normal reading column, whatever the chat width.
    await part("wide chat", async () => {
      await prefs({ ...BASE, chatWidth: "wide" });
      const target = await (await open({ width: 1920, height: 900 })).newPage();
      const widths = [];
      for (const path of PAGES) {
        await goto(target, path);
        widths.push(`${path} ${Math.round(await target.locator("[data-page-column]").evaluate((el) => el.getBoundingClientRect().width))}`);
      }
      await prefs(BASE);
      step("with the chat width set to Wide every page keeps the 736px column", widths.every((text) => text.endsWith(" 736")), widths.join(", "));
    });

    // 7. The Models heading with its search, and the touch minimums.
    await part("Models heading", async () => {
      await prefs({ ...BASE, textSize: "xl" });
      const problems = [];
      for (const width of [320, 375, 1440]) {
        const target = await (await open({ width, height: 812 })).newPage();
        await goto(target, "/settings");
        const search = target.getByRole("searchbox", { name: "Search models" });
        await search.waitFor({ timeout: 20_000 });
        const fit = await target.locator("#models [data-set-head]").evaluate((head) => {
          const column = head.closest("[data-page-column]").getBoundingClientRect();
          const box = head.getBoundingClientRect();
          const action = head.querySelector("[data-set-action]").getBoundingClientRect();
          const title = head.querySelector("h2").getBoundingClientRect();
          const apart = action.left >= title.right - 0.5 || action.top >= title.bottom - 0.5;
          return { out: box.right > column.right + 0.5 || action.right > column.right + 0.5 || head.scrollWidth > head.clientWidth + 1, apart };
        });
        if (fit.out || !fit.apart) problems.push(`${width}: ${JSON.stringify(fit)}`);
      }
      await prefs(BASE);
      step("at the largest text the Models heading and its search stay inside the column, apart, at 320, 375 and 1440", problems.length === 0, problems.join("; "));
    });
    await part("touch minimums", async () => {
      const touch = await (await open({ width: 375, height: 812 }, { hasTouch: true, isMobile: true })).newPage();
      await goto(touch, "/memory");
      const link = touch.getByRole("link", { name: "Setup instructions" });
      const problems = [];
      let note = "";
      if (await link.count()) {
        const area = await link.first().evaluate(hitArea);
        if (area.missed || area.leaks) problems.push(`Setup instructions ${JSON.stringify(area)}`);
      } else note = "no Setup instructions link: Ollama answers, so Memory is not limited";
      await goto(touch, "/tools");
      await touch.locator("[data-mcp-server] button[aria-expanded]").first().click();
      const summary = touch.locator("[data-mcp-tool] summary").first();
      await summary.waitFor({ timeout: 10_000 });
      const area = await summary.evaluate(hitArea);
      if (area.missed || area.leaks) problems.push(`Schema ${JSON.stringify(area)}`);
      step("on touch Setup instructions and Schema have a 44px area at every corner, and their neighbours stay out of it", problems.length === 0, problems.join("; ") || note);
    });

    // 9. The chat's tools panel shares the status word, Test and setup link: it opens at 1440 and 375 with no overflow and a 6px dot.
    await part("chat tools panel", async () => {
      for (const [width, phone] of [[1440, false], [375, true]]) {
        const target = await (await open({ width, height: 812 }, phone ? { hasTouch: true, isMobile: true } : {})).newPage();
        await goto(target, `/c/${seed.chatId}`);
        await target.locator("[data-tools-trigger]").first().click();
        const sheet = target.locator(`[data-tools-sheet="${phone ? "sheet" : "popover"}"]`);
        await sheet.waitFor({ timeout: 10_000 });
        await sheet.getByRole("status", { name: "Loading", exact: true }).waitFor({ state: "hidden", timeout: 10_000 }).catch(() => {});
        const read = await sheet.evaluate((el) => ({
          sideways: el.scrollWidth > el.clientWidth + 1,
          items: el.querySelectorAll("li").length,
          dots: [...el.querySelectorAll("[data-status-dot]")].map((dot) => dot.getBoundingClientRect().width),
          tests: [...el.querySelectorAll("[data-test-button]")].map((button) => Math.round(button.getBoundingClientRect().height)),
        }));
        await shot(`tools-panel-${width}`, target);
        step(`the chat's tools panel at ${width}: no sideways scroll, 6px dots where there are any`, !read.sideways && read.items > 0 && read.dots.every((w) => Math.abs(w - 6) < 0.1), JSON.stringify(read));
      }
    });
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
    if (seed) await seed.cleanup();
    await prefs({ theme: saved.theme, accent: saved.accent, textSize: saved.textSize, chatWidth: saved.chatWidth, replyFont: saved.replyFont });
  }
}
