import { eventually } from "../../../../src/lib/eventually.mjs";

// Slice 24a: the interface face is Schibsted Grotesk, code is Commit Mono, and the serif reply is Newsreader, each
// self-hosted through next/font. Reports the preload links, the font bytes each kind of chat transfers from a cold
// cache, and the fallback metrics; checks that nothing moves when the fonts arrive late, and which font draws Polish and
// Vietnamese letters (only the Latin subset ships).

const LAST_WORDS = "only a guess about the future";
const EXTENDED = "Zażółć gęślą jaźń. Việt Nam.";
const FACES = { "--font-schibsted": /schibsted/i, "--font-commit-mono": /commit/i, "--font-newsreader": /newsreader/i };

const first = (family) => family.split(",")[0].trim().replace(/^["']|["']$/g, "");

function fontTransfers() {
  return performance.getEntriesByType("resource").filter((entry) => /\.woff2(\?|$)/.test(entry.name)).map((entry) => ({ file: entry.name.split("/").pop(), transfer: entry.transferSize, body: entry.encodedBodySize }));
}

// Runs in the page: each landmark's box and line count.
function landmarks() {
  const pick = {
    "reply paragraph": document.querySelector('[data-message-role="assistant"] p'),
    "sidebar row": document.querySelector("[data-chat-row]"),
    composer: document.querySelector('textarea[placeholder="Ask anything"]'),
    "table header": document.querySelector('[data-message-role="assistant"] th'),
    "settings row": document.querySelector('[role="radiogroup"]')?.parentElement ?? null,
  };
  return Object.fromEntries(
    Object.entries(pick)
      .filter(([, el]) => el)
      .map(([name, el]) => {
        const rect = el.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(el);
        const lines = new Set([...range.getClientRects()].map((line) => Math.round(line.top))).size;
        return [name, { x: rect.x, y: rect.y, height: rect.height, lines }];
      }),
  );
}

export default async function fonts({ page, origin, step, shot }) {
  const browser = page.context().browser();
  const storageState = await page.context().storageState();
  const prefs = (data) => page.request.patch(`${origin}/api/preferences`, { data });
  const saved = await (await page.request.get(`${origin}/api/preferences`)).json();
  const fresh = async (options = {}) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, storageState, ...options });
    return { context, tab: await context.newPage() };
  };
  const make = async (prompts) => {
    const { id } = await (await page.request.post(`${origin}/api/chats`)).json();
    await page.goto(`${origin}/c/${id}`);
    for (const prompt of prompts) {
      const before = await page.locator('[data-message-role="assistant"]').count();
      const composer = page.getByPlaceholder("Ask anything");
      await eventually(() => composer.isEnabled(), Boolean, { timeoutMs: 15_000, what: "the composer" });
      await composer.fill(prompt);
      await composer.press("Enter");
      await page.waitForFunction((count) => document.querySelectorAll('[data-message-role="assistant"]').length > count, before, { timeout: 30_000 });
      await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden", timeout: 60_000 });
    }
    return id;
  };
  const chats = [];
  try {
    await prefs({ theme: "dark", replyFont: "sans", textSize: "md" });
    const plain = await make(["[qa:plain] hello"]);
    const markdown = await make(["[qa:markdown] Write a deploy guide for Orbit.", `[qa:plain] ${EXTENDED}`]);
    chats.push(plain, markdown);

    // 1. The faces next/font defines are the ones the page loads.
    const { context: first0, tab } = await fresh();
    await tab.goto(`${origin}/c/${markdown}`);
    await tab.locator('[data-message-role="assistant"]').getByText(LAST_WORDS).waitFor({ timeout: 20_000 });
    await tab.evaluate(() => document.fonts.ready);
    const faces = await tab.evaluate((names) => {
      const root = getComputedStyle(document.documentElement);
      const first = (family) => family.split(",")[0].trim().replace(/^["']|["']$/g, "");
      return {
        defined: Object.fromEntries(names.map((name) => [name, first(root.getPropertyValue(name))])),
        loaded: [...new Set([...document.fonts].filter((face) => face.status === "loaded").map((face) => first(face.family)))],
        body: first(getComputedStyle(document.body).fontFamily),
        code: first(getComputedStyle(document.querySelector('[data-message-role="assistant"] pre code, [data-message-role="assistant"] pre')).fontFamily),
      };
    }, Object.keys(FACES));
    const schibsted = faces.defined["--font-schibsted"];
    step(
      "the body is set in Schibsted Grotesk and the code in Commit Mono, both loaded",
      FACES["--font-schibsted"].test(schibsted) && faces.body === schibsted && faces.loaded.includes(schibsted) && FACES["--font-commit-mono"].test(faces.defined["--font-commit-mono"]) && faces.code === faces.defined["--font-commit-mono"] && faces.loaded.includes(faces.code),
      `font Schibsted Grotesk ${faces.loaded.includes(schibsted) ? "loaded" : "was not loaded"} (loaded: ${faces.loaded.join(", ")}); body ${faces.body}, code ${faces.code}, defined ${JSON.stringify(faces.defined)}`,
    );
    const transfersMarkdown = await tab.evaluate(fontTransfers);
    await first0.close();

    // 2. Font preloads, in the raw HTML or in the response's Link header.
    // A reused keep-alive socket can be reset by the server between requests; that is the harness, so read again.
    const raw = await eventually(() => page.request.get(`${origin}/c/${plain}`).catch((error) => error), (answer) => !(answer instanceof Error), { timeoutMs: 15_000, what: "the raw chat HTML" });
    const html = await raw.text();
    const inHtml = [...html.matchAll(/<link[^>]*rel="preload"[^>]*>/g)].map((match) => match[0]).filter((tag) => /as="font"/.test(tag)).map((tag) => /href="([^"]+)"/.exec(tag)?.[1]);
    const inHeader = (raw.headers().link ?? "").split(/,\s*(?=<)/).filter((entry) => /as="?font/.test(entry)).map((entry) => /<([^>]+)>/.exec(entry)?.[1]);
    const preloads = [...new Set([...inHtml, ...inHeader])].map((href) => href.split("/").pop());
    console.log(`preload links: ${preloads.join(", ") || "none"} (html ${inHtml.length}, Link header ${inHeader.length})`);
    step("the page preloads Schibsted Grotesk and no other face", preloads.length >= 1 && preloads.length <= 2 && preloads.every((file) => /schibsted/i.test(file)), preloads.join(", ") || "no font preload");

    // 3. Font bytes from a cold cache, by kind of chat.
    const measure = async (id, data) => {
      if (data) await prefs(data);
      const { context, tab: view } = await fresh();
      await view.goto(`${origin}/c/${id}`);
      await view.locator('[data-message-role="assistant"]').first().waitFor({ timeout: 20_000 });
      await view.evaluate(() => document.fonts.ready);
      const rows = await view.evaluate(fontTransfers);
      await context.close();
      return rows;
    };
    const report = (label, rows) => console.log(`fonts ${label}: ${rows.map((row) => `${row.file} ${row.transfer} B`).join(", ") || "none"}; total ${rows.reduce((sum, row) => sum + row.transfer, 0)} B`);
    const plainFonts = await measure(plain);
    report("default chat", plainFonts);
    report("chat with a code block", transfersMarkdown);
    const serif = await measure(plain, { replyFont: "serif" });
    report("serif reply", serif);
    await prefs({ replyFont: "sans" });
    const has = (rows, face) => rows.some((row) => face.test(row.file));
    step(
      "a chat loads Schibsted Grotesk, code loads Commit Mono, and only the serif reply loads Newsreader",
      has(plainFonts, /schibsted/i) && !has(plainFonts, /newsreader/i) && has(transfersMarkdown, /commit_?mono/i) && has(serif, /newsreader/i),
      `default ${plainFonts.map((row) => row.file).join(", ")}; code ${transfersMarkdown.map((row) => row.file).join(", ")}; serif ${serif.map((row) => row.file).join(", ")}`,
    );

    // 4. Fallback faces carry the metric overrides that keep the swap from moving text.
    const sheets = await page.evaluate(async () => {
      const links = [...document.querySelectorAll('link[rel="stylesheet"]')].map((link) => link.href);
      const texts = await Promise.all(links.map((href) => fetch(href).then((response) => response.text())));
      return texts.join("\n");
    });
    const fallbacks = [...sheets.matchAll(/@font-face\s*\{[^}]*\}/g)].map((match) => match[0]).filter((face) => /Fallback/i.test(face));
    const tuned = (pattern) => fallbacks.some((face) => pattern.test(face) && /size-adjust/.test(face) && /ascent-override/.test(face));
    console.log(`fallback faces: ${fallbacks.map((face) => /font-family:\s*([^;]+)/.exec(face)?.[1]).join(", ") || "none"}`);
    step("the Schibsted and Newsreader fallback faces set size-adjust and ascent-override", tuned(/schibsted/i) && tuned(/newsreader/i), `${fallbacks.length} fallback faces`);

    // 5. With every font held back, nothing moves when the fonts arrive.
    for (const [label, path] of [["chat", `/c/${markdown}`], ["settings", "/settings"]]) {
      const { context, tab: view } = await fresh();
      const release = Promise.withResolvers();
      await view.route("**/*.woff2", async (route) => {
        await release.promise;
        await route.continue();
      });
      await view.addInitScript(() => {
        window.__shift = 0;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__shift += entry.value;
        }).observe({ type: "layout-shift", buffered: true });
      });
      await view.goto(`${origin}${path}`, { waitUntil: "domcontentloaded" });
      if (label === "chat") await view.locator('[data-message-role="assistant"]').getByText(LAST_WORDS).waitFor({ timeout: 20_000 });
      else await view.getByRole("radiogroup").first().waitFor({ timeout: 20_000 });
      // Hydration can still move rows while the fonts are held, so the held boxes are read once they stop moving.
      let last = "";
      const held = await eventually(
        async () => {
          const read = await view.evaluate(landmarks);
          const same = JSON.stringify(read) === last;
          last = JSON.stringify(read);
          return { read, same };
        },
        (value) => value.same,
        { timeoutMs: 10_000, what: "the landmarks to stop moving with the fonts held", intervalMs: 250 },
      ).then((value) => value.read, () => view.evaluate(landmarks));
      const shiftBefore = await view.evaluate(() => window.__shift);
      release.resolve();
      await view.evaluate(() => document.fonts.ready);
      await view.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const loaded = await view.evaluate(landmarks);
      const shift = (await view.evaluate(() => window.__shift)) - shiftBefore;
      const moved = Object.keys(held).filter((name) => {
        const [a, b] = [held[name], loaded[name]];
        if (!b) return true;
        const single = a.lines === 1;
        return Math.abs(a.x - b.x) > 1 || Math.abs(a.y - b.y) > 1 || Math.abs(a.height - b.height) > 1 || (single && a.lines !== b.lines);
      });
      if (held["reply paragraph"]) console.log(`${label}: reply paragraph lines ${held["reply paragraph"].lines} with fallback, ${loaded["reply paragraph"]?.lines} with Schibsted`);
      step(
        `${label}: with fonts held back, no landmark moves more than 1px when they arrive, and layout shift stays under 0.01`,
        Object.keys(held).length >= (label === "chat" ? 4 : 1) && moved.length === 0 && shift < 0.01,
        `moved: ${moved.map((name) => `${name} ${JSON.stringify(held[name])} -> ${JSON.stringify(loaded[name])}`).join("; ") || "none"}; layout shift ${shift.toFixed(4)}`,
      );
      await context.close();
    }

    // 6. Which font draws Polish and Vietnamese letters.
    await page.goto(`${origin}/c/${markdown}`);
    const holder = page.locator("[data-turn-id]").filter({ hasText: "Việt Nam" }).last().getByText(EXTENDED).first();
    await holder.waitFor({ timeout: 15_000 });
    await holder.evaluate((el) => el.setAttribute("data-glyph-probe", ""));
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    const { root } = await cdp.send("DOM.getDocument", { depth: -1 });
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "[data-glyph-probe]" });
    const { fonts: used } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
    console.log(`glyphs for "${EXTENDED}": ${used.map((font) => `${font.familyName}${font.isCustomFont ? " (web font)" : " (system)"} ${font.glyphCount}`).join(", ")}`);
    step("the font that draws Polish and Vietnamese letters is reported", used.length > 0, JSON.stringify(used));
    await shot("glyphs");
  } finally {
    await page.request.patch(`${origin}/api/preferences`, { data: { theme: saved.theme, replyFont: saved.replyFont, textSize: saved.textSize } });
    for (const id of chats) await page.request.delete(`${origin}/api/chats/${id}`);
  }
}
