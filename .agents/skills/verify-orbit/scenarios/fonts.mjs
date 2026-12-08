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
    const preloadsOf = async (id) => {
      const raw = await eventually(() => page.request.get(`${origin}/c/${id}`).catch((error) => error), (answer) => !(answer instanceof Error), { timeoutMs: 15_000, what: "the raw chat HTML" });
      const html = await raw.text();
      const inHtml = [...html.matchAll(/<link[^>]*rel="preload"[^>]*>/g)].map((match) => match[0]).filter((tag) => /as="font"/.test(tag)).map((tag) => /href="([^"]+)"/.exec(tag)?.[1]);
      const inHeader = (raw.headers().link ?? "").split(/,\s*(?=<)/).filter((entry) => /as="?font/.test(entry)).map((entry) => /<([^>]+)>/.exec(entry)?.[1]);
      return { files: [...new Set([...inHtml, ...inHeader])].map((href) => href.split("/").pop()), inHtml: inHtml.length, inHeader: inHeader.length };
    };
    const sansPreloads = await preloadsOf(plain);
    const preloads = sansPreloads.files;
    console.log(`preload links: ${preloads.join(", ") || "none"} (html ${sansPreloads.inHtml}, Link header ${sansPreloads.inHeader})`);
    step("the page preloads Schibsted Grotesk and no other face", preloads.length >= 1 && preloads.length <= 2 && preloads.every((file) => /schibsted/i.test(file)), preloads.join(", ") || "no font preload");
    await prefs({ replyFont: "serif" });
    const serifPreloads = await preloadsOf(plain);
    await prefs({ replyFont: "sans" });
    console.log(`preload links with the serif reply: ${serifPreloads.files.join(", ") || "none"}`);
    step(
      "with the serif reply the server preloads Newsreader's regular face beside Schibsted, and with the sans reply no serif file is preloaded",
      serifPreloads.files.some((file) => /newsreader.*400.*normal/i.test(file)) && serifPreloads.files.filter((file) => /newsreader/i.test(file)).length === 1 && !preloads.some((file) => /newsreader/i.test(file)),
      `serif ${serifPreloads.files.join(", ") || "none"}; sans ${preloads.join(", ") || "none"}`,
    );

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

    // The serif option may not cost more than main shipped for it: one Source Serif 4 file of 50,936 bytes.
    const MAIN_SERIF_BYTES = 50_936;
    const serifBytes = serif.filter((row) => /newsreader/i.test(row.file)).reduce((sum, row) => sum + row.transfer, 0);
    console.log(`serif reply: Newsreader ${serifBytes} B (main shipped ${MAIN_SERIF_BYTES} B for it); fonts in all ${serif.reduce((sum, row) => sum + row.transfer, 0)} B`);
    step("the serif reply's own font transfer is no more than main shipped for it", serifBytes > 0 && serifBytes <= MAIN_SERIF_BYTES, `${serifBytes} B against ${MAIN_SERIF_BYTES} B`);

    // Code never changes face after its first paint: Commit Mono is font-display optional, and a late file leaves the view in the
    // fallback until the next one. Newsreader is loaded by the time a serif reply paints.
    const display = await page.evaluate(() => Object.fromEntries([...document.fonts].map((face) => [face.family.replace(/["']/g, ""), face.display])));
    const commitDisplay = Object.entries(display).find(([family]) => /commit/i.test(family) && !/fallback/i.test(family))?.[1];
    step("Commit Mono is font-display optional, so a late file never swaps code mid-view", commitDisplay === "optional", JSON.stringify(display));
    {
      const { context, tab: view } = await fresh();
      const release = Promise.withResolvers();
      await view.route("**/commit_mono*.woff2", async (route) => {
        await release.promise;
        await route.continue();
      });
      const cdp = await context.newCDPSession(view);
      await cdp.send("DOM.enable");
      await cdp.send("CSS.enable");
      // The face CSS gives the first element inside the code that holds text of its own.
      const used = async () => {
        await view.evaluate(() => {
          document.querySelector("[data-code-probe]")?.removeAttribute("data-code-probe");
          const own = [...document.querySelectorAll('[data-message-role="assistant"] pre code, [data-message-role="assistant"] pre code *')].find((el) => [...el.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim()));
          own?.setAttribute("data-code-probe", "");
        });
        const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
        const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "[data-code-probe]" });
        const { fonts: list } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
        return list.map((font) => font.familyName).sort().join(", ");
      };
      await view.goto(`${origin}/c/${markdown}`, { waitUntil: "domcontentloaded" });
      const code = '[data-message-role="assistant"] pre code';
      await view.locator(code).first().waitFor({ timeout: 20_000 });
      const atFirstPaint = await used();
      release.resolve();
      await eventually(() => view.evaluate(() => [...document.fonts].some((face) => /commit/i.test(face.family) && !/fallback/i.test(face.family) && face.status === "loaded")), Boolean, { timeoutMs: 10_000, what: "Commit Mono to arrive late" });
      await view.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const later = await used();
      console.log(`code face at first paint: ${atFirstPaint}; after the file arrived: ${later}`);
      step("a code block keeps the face it first painted in when its font arrives late", atFirstPaint !== "" && atFirstPaint === later, `${atFirstPaint} then ${later}`);
      await context.close();
    }
    {
      await prefs({ replyFont: "serif" });
      const { context, tab: view } = await fresh();
      await view.addInitScript(() => {
        window.__serifAtPaint = null;
        const look = () => {
          const reply = document.querySelector('[data-message-role="assistant"] p');
          if (reply && reply.getBoundingClientRect().height > 0) {
            window.__serifAtPaint = [...document.fonts].filter((face) => /newsreader/i.test(face.family) && !/fallback/i.test(face.family)).map((face) => face.status);
            return;
          }
          requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      });
      await view.goto(`${origin}/c/${plain}`, { waitUntil: "domcontentloaded" });
      await view.locator('[data-message-role="assistant"] p').first().waitFor({ timeout: 20_000 });
      const atPaint = await eventually(() => view.evaluate(() => window.__serifAtPaint), Boolean, { timeoutMs: 5_000, what: "the first reply paint" });
      step("with the serif reply, Newsreader is loaded when the reply first paints, so it never swaps in", atPaint.includes("loaded"), `Newsreader faces at first paint: ${atPaint.join(", ") || "none"}`);
      await context.close();
      await prefs({ replyFont: "sans" });
    }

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

    // 7. The serif reply. Its bold and heading weights are weights a loaded file provides, a letter outside basic Latin is drawn
    // in Newsreader from the subset files, and a reply of basic Latin requests none of them.
    await prefs({ replyFont: "serif" });
    const accents = await make(["[qa:accents] say it"]);
    chats.push(accents);
    const serifFamily = (face) => /newsreader/i.test(face.family) && !/fallback/i.test(face.family);
    {
      const { context, tab: view } = await fresh();
      await view.goto(`${origin}/c/${accents}`);
      await view.locator('[data-message-role="assistant"] strong').first().waitFor({ timeout: 20_000 });
      await view.evaluate(() => document.fonts.ready);
      const read = await view.evaluate(() => {
        const root = getComputedStyle(document.documentElement);
        const reply = document.querySelector('[data-message-role="assistant"]');
        const weight = (el) => Number(getComputedStyle(el).fontWeight);
        const faces = [...document.fonts].filter((face) => /newsreader/i.test(face.family) && !/fallback/i.test(face.family));
        return {
          tokens: { bold: Number(root.getPropertyValue("--font-weight-read-bold")), heading: Number(root.getPropertyValue("--font-weight-heading")) },
          strong: [...reply.querySelectorAll("strong")].map(weight),
          headings: [...reply.querySelectorAll("h1, h2, h3")].map(weight),
          body: weight(reply.querySelector("p")),
          loaded: [...new Set(faces.filter((face) => face.status === "loaded").map((face) => Number(face.weight)))].sort(),
        };
      });
      console.log(`serif reply weights: ${JSON.stringify(read)}`);
      const served = (weight) => read.loaded.includes(weight);
      step(
        "in a serif reply, bold and heading weights are tokens a loaded file provides, and bold stands apart from regular",
        served(read.tokens.bold) && served(read.tokens.heading) && read.strong.length > 0 && read.headings.length > 0 && read.strong.every(served) && read.headings.every(served) && read.strong.every((weight) => weight > read.body),
        JSON.stringify(read),
      );
      await context.close();
    }
    for (const theme of ["dark", "light"]) {
      await prefs({ theme });
      await page.goto(`${origin}/c/${accents}`);
      await page.locator('[data-message-role="assistant"] strong').first().waitFor({ timeout: 20_000 });
      await page.evaluate(() => document.fonts.ready);
      await shot(`serif-bold-${theme}`);
    }
    await prefs({ theme: "dark" });

    const platformFonts = async (view, selector) => {
      const cdp = await view.context().newCDPSession(view);
      await cdp.send("DOM.enable");
      await cdp.send("CSS.enable");
      const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector });
      return (await cdp.send("CSS.getPlatformFontsForNode", { nodeId })).fonts;
    };
    const fontFiles = (rows) => rows.map((row) => row.file.replace(/^newsreader-|\.woff2$/g, ""));
    {
      const { context, tab: view } = await fresh();
      await view.goto(`${origin}/c/${accents}`);
      const reply = view.locator('[data-message-role="assistant"] p').first();
      await reply.getByText("tiếng Việt", { exact: false }).waitFor({ timeout: 20_000 });
      await view.evaluate(() => document.fonts.ready);
      await reply.evaluate((el) => el.setAttribute("data-glyph-probe", ""));
      const used = await platformFonts(view, "[data-glyph-probe]");
      const checks = await view.evaluate(() => ["ế", "Ł", "ź", "ó"].map((letter) => [letter, document.fonts.check("16px Newsreader", letter)]));
      const files = (await view.evaluate(fontTransfers)).filter((row) => /newsreader/i.test(row.file));
      console.log(`serif reply with tiếng and Łódź: ${used.map((font) => `${font.familyName}${font.isCustomFont ? " (web font)" : " (system)"} ${font.glyphCount}`).join(", ")}; check ${JSON.stringify(checks)}; Newsreader files ${files.map((row) => `${row.file} ${row.transfer} B`).join(", ")}`);
      step(
        "a serif reply with tiếng and Łódź draws every letter in Newsreader and no fallback face",
        used.length > 0 && used.every((font) => font.isCustomFont && /newsreader/i.test(font.familyName)) && checks.every(([, loaded]) => loaded),
        `${used.map((font) => `${font.familyName}${font.isCustomFont ? "" : " (system)"} ${font.glyphCount}`).join(", ")}; check ${JSON.stringify(checks)}`,
      );
      const names = fontFiles(files);
      step("the Latin Extended and Vietnamese files are requested when a reply needs them", names.some((name) => name.startsWith("latin-ext")) && names.some((name) => name.startsWith("vietnamese")), names.join(", "));
      await context.close();
    }
    {
      const { context, tab: view } = await fresh();
      await view.goto(`${origin}/c/${plain}`);
      await view.locator('[data-message-role="assistant"] p').first().waitFor({ timeout: 20_000 });
      await view.evaluate(() => document.fonts.ready);
      const files = (await view.evaluate(fontTransfers)).filter((row) => /newsreader/i.test(row.file));
      const names = fontFiles(files);
      console.log(`serif reply of basic Latin: Newsreader files ${files.map((row) => `${row.file} ${row.transfer} B`).join(", ")}`);
      step("a serif reply of basic Latin requests no Latin Extended or Vietnamese file", names.length > 0 && !names.some((name) => /^(latin-ext|vietnamese)/.test(name)), names.join(", ") || "no Newsreader file");
      const raw = await (await page.request.get(`${origin}/c/${plain}`)).text();
      step("the page preloads none of the subset files", !/rel="preload"[^>]*(latin-ext|vietnamese)|(latin-ext|vietnamese)[^>]*rel="preload"/.test(raw), "checked the raw HTML");
      await context.close();
    }
    await prefs({ replyFont: "sans" });
  } finally {
    await page.request.patch(`${origin}/api/preferences`, { data: { theme: saved.theme, replyFont: saved.replyFont, textSize: saved.textSize } });
    for (const id of chats) await page.request.delete(`${origin}/api/chats/${id}`);
  }
}
