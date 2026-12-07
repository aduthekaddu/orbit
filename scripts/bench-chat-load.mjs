#!/usr/bin/env node
// Measures what the chat page loads and how soon it can be used, so a change to the client bundle can be compared old
// against new on one machine. Each command writes JSON to --out and prints a summary.
//
//   node scripts/bench-chat-load.mjs build [--next .next] [--out file]
//     First-load JS per route from the build's own manifests (raw and gzip -6, what `next start` sends), and every
//     client chunk with its sizes. Needs no server.
//
//   node scripts/bench-chat-load.mjs browser [--runs 5] [--only bytes,load,open] [--profiles desktop,slow] [--out file]
//     Drives Chromium against the verify-orbit sandbox at 127.0.0.1:$ORBIT_VERIFY_PORT (default 3210), after
//     `verify.mjs launch --mock`. Signs in as the verify-orbit account (ORBIT_EMAIL and ORBIT_PASSWORD override it),
//     makes one chat with markdown, code, an artifact and a widget through the mock, and deletes it at the end.
//       bytes  every page loaded cold: script bytes transferred and decoded, and each script it fetched. The two chat
//              pages are sampled again after the pointer moved and a key was pressed, and after a message was typed,
//              each time once every download that input started has finished (rows with input: true).
//       load   cold loads of that chat and of a new chat: a usable composer, messages shown, code highlighted.
//       open   the first open of each feature that loads on demand, after a cold load, with and without a hover or
//              other input first, from the input to the frame that shows the container and then its content. A cold
//              open sends a pointerdown and a click straight to the trigger, with no pointer move that could start its
//              hover preload before the timer does.
//     Profiles: desktop is 1440x900 with no throttling. slow is a 390x844 touch phone with CPU x4, 400 ms latency,
//     400 kbit/s down and 200 up, the profile of issue #320.
//
// To compare two builds, run this against each in turn (A, B, A, B) and compare medians with their ranges.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import zlib from "node:zlib";

const [command, ...rest] = process.argv.slice(2);
const option = (name, fallback) => {
  const index = rest.indexOf(`--${name}`);
  return index >= 0 ? rest[index + 1] : fallback;
};
const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;
const write = (out, data) => {
  if (!out) return;
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(data, null, 2)}\n`);
  console.log(`wrote ${out}`);
};

function buildSizes(nextDir, out) {
  const manifest = JSON.parse(fs.readFileSync(path.join(nextDir, "build-manifest.json"), "utf8"));
  const sizes = new Map();
  const sizeOf = (file) => {
    const rel = file.replace(/^\/?_next\//, "");
    if (!sizes.has(rel)) {
      const bytes = fs.readFileSync(path.join(nextDir, rel));
      sizes.set(rel, { file: rel, raw: bytes.length, gzip: zlib.gzipSync(bytes, { level: 6 }).length });
    }
    return sizes.get(rel);
  };
  const manifests = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.name === "page_client-reference-manifest.js") manifests.push(file);
    }
  };
  walk(path.join(nextDir, "server", "app"));
  const routes = [];
  for (const file of manifests) {
    const context = {};
    context.globalThis = context;
    vm.runInNewContext(fs.readFileSync(file, "utf8"), context);
    for (const [entry, references] of Object.entries(context.__RSC_MANIFEST)) {
      if (entry.startsWith("/api") || entry.includes("/frame/") || entry.startsWith("/_")) continue;
      const files = new Set(manifest.rootMainFiles.map((chunk) => chunk.replace(/^\/?_next\//, "")));
      for (const list of Object.values(references.entryJSFiles ?? {})) for (const chunk of list) files.add(chunk.replace(/^\/?_next\//, ""));
      const chunks = [...files].map(sizeOf);
      routes.push({
        route: entry.replace(/\/page$/, "").replace("/(app)", "") || "/",
        files: chunks.length,
        raw: chunks.reduce((sum, chunk) => sum + chunk.raw, 0),
        gzip: chunks.reduce((sum, chunk) => sum + chunk.gzip, 0),
        chunks: chunks.map((chunk) => chunk.file),
      });
    }
  }
  routes.sort((a, b) => b.gzip - a.gzip);
  const all = fs.readdirSync(path.join(nextDir, "static", "chunks")).filter((name) => name.endsWith(".js")).map((name) => sizeOf(`static/chunks/${name}`));
  all.sort((a, b) => b.gzip - a.gzip);
  const loadedBy = (chunk) => routes.filter((route) => route.chunks.includes(chunk.file)).map((route) => route.route);
  console.log("First-load JS per route (gzip -6 is what next start sends):");
  for (const route of routes) console.log(`  ${route.route.padEnd(20)} ${String(route.files).padStart(3)} files  ${kb(route.raw).padStart(10)} raw  ${kb(route.gzip).padStart(10)} gzip`);
  console.log(`Client chunks: ${all.length}, ${kb(all.reduce((s, c) => s + c.raw, 0))} raw, ${kb(all.reduce((s, c) => s + c.gzip, 0))} gzip. Largest:`);
  for (const chunk of all.slice(0, 15)) console.log(`  ${chunk.file.padEnd(36)} ${kb(chunk.raw).padStart(10)} raw  ${kb(chunk.gzip).padStart(10)} gzip  ${loadedBy(chunk).join(" ") || "(on demand)"}`);
  write(out, { nextDir: path.resolve(nextDir), buildId: fs.readFileSync(path.join(nextDir, "BUILD_ID"), "utf8").trim(), routes, chunks: all.map((chunk) => ({ ...chunk, routes: loadedBy(chunk) })) });
}

// ---------------------------------------------------------------------------------------------------------------------

const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true };
const PROFILES = {
  desktop: { device: DESKTOP },
  slow: { device: PHONE, cpu: 4, network: { offline: false, latency: 400, downloadThroughput: 400_000 / 8, uploadThroughput: 200_000 / 8 } },
};

// The chat the browser sections load: every part type a reply can draw on first view.
const FIXTURE_PROMPTS = [
  "[qa:markdown] Deploy guide",
  "[qa:wide-code] A wide code block",
  "[qa:artifact-react] A counter",
  "[qa:all] A dashboard",
  "[qa:markdown] The guide again",
];

// Marks for a page load, polled on every animation frame: a composer React has hydrated, the newest reply with its
// text, the first code block and its first highlighted token.
const PROBE = () => {
  const bench = (window.__bench = { marks: {}, shifts: 0 });
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (!entry.hadRecentInput) bench.shifts += entry.value;
    }).observe({ type: "layout-shift", buffered: true });
  } catch {}
  const mark = (name, ok) => {
    if (ok && bench.marks[name] === undefined) bench.marks[name] = performance.now();
  };
  const poll = () => {
    const composer = document.querySelector('textarea[placeholder="Ask anything"]');
    mark("composerUsable", composer && !composer.disabled && Object.keys(composer).some((key) => key.startsWith("__reactProps")));
    const replies = document.querySelectorAll('[data-message-role="assistant"]');
    mark("messagesShown", replies.length > 0 && replies[replies.length - 1].textContent.trim() !== "");
    mark("codeShown", document.querySelector("[data-message-role] pre") !== null);
    mark("codeHighlighted", document.querySelector("[data-message-role] pre span.token") !== null);
    requestAnimationFrame(poll);
  };
  requestAnimationFrame(poll);
};

function stats(values) {
  const sorted = values.filter((value) => typeof value === "number" && Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return { n: sorted.length, median, min: sorted[0], max: sorted.at(-1) };
}
const show = (s, unit = "ms") => (s ? `${Math.round(s.median)} ${unit} (${Math.round(s.min)} to ${Math.round(s.max)}, n=${s.n})` : "n/a");

async function browser() {
  const { chromium } = await import("playwright");
  const port = process.env.ORBIT_VERIFY_PORT ?? "3210";
  const origin = option("origin", `http://127.0.0.1:${port}`);
  const runs = Number(option("runs", "5"));
  const only = new Set(option("only", "bytes,load,open").split(","));
  const profiles = option("profiles", "desktop,slow").split(",");
  const out = option("out");
  const email = process.env.ORBIT_EMAIL ?? "verify@orbit.local";
  const password = process.env.ORBIT_PASSWORD ?? "orbit-verify-pass";
  const result = { origin, label: option("label", ""), startedAt: new Date().toISOString(), runs, machine: { cpus: os.cpus().length, load: os.loadavg() }, notes: [] };
  const save = () => write(out, result);

  const chrome = await chromium.launch();
  result.browser = chrome.version();
  const signedOut = await chrome.newContext({ baseURL: origin });
  const signIn = await signedOut.request.post("/api/auth/sign-in/email", { data: { email, password }, headers: { origin } });
  if (!signIn.ok()) throw new Error(`sign-in answered ${signIn.status()}`);
  const storageState = await signedOut.storageState();
  await signedOut.close();
  const api = await chrome.newContext({ baseURL: origin, storageState });
  const created = [];
  let chatId;

  // A fresh context per load: an empty HTTP cache, so every script is fetched.
  async function coldPage(profile, { signedIn = true } = {}) {
    const { device, cpu, network } = PROFILES[profile];
    const context = await chrome.newContext({ ...device, baseURL: origin, ...(signedIn ? { storageState } : {}) });
    await context.addInitScript(PROBE);
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    if (cpu) await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
    if (network) {
      await cdp.send("Network.enable");
      await cdp.send("Network.emulateNetworkConditions", network);
    }
    return { context, page };
  }
  const marksOf = (page) => page.evaluate(() => ({ ...window.__bench.marks, shifts: window.__bench.shifts }));
  const waitFor = (page, names, timeout) =>
    page.waitForFunction((wanted) => wanted.every((name) => window.__bench.marks[name] !== undefined), names, { timeout });

  try {
    // The fixture chat, typed into the real composer.
    {
      const { context, page } = await coldPage("desktop");
      await page.goto("/new");
      const composer = page.locator('textarea[placeholder="Ask anything"]');
      for (const [index, prompt] of FIXTURE_PROMPTS.entries()) {
        await waitFor(page, ["composerUsable"], 30_000);
        await composer.fill(prompt);
        await composer.press("Enter");
        await page.locator('[data-message-role="assistant"]').nth(index).waitFor({ timeout: 30_000 });
        await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached", timeout: 60_000 });
        if (index === 0) {
          // The first send creates the chat. Record it now, so a later prompt that fails leaves nothing behind.
          await page.waitForURL(/\/c\/[^?]+$/, { timeout: 30_000 });
          chatId = new URL(page.url()).pathname.split("/").pop();
          created.push(chatId);
        }
      }
      await context.close();
      result.fixture = { chatId, prompts: FIXTURE_PROMPTS };
      console.log(`fixture chat ${chatId}`);
    }

    if (only.has("bytes")) {
      const routes = [
        ["chat with messages", `/c/${chatId}`, true],
        ["new chat", "/new", true],
        ["settings", "/settings", true],
        ["tools", "/tools", true],
        ["memory", "/memory", true],
        ["files", "/files", true],
        ["artifacts", "/artifacts", true],
        ["admin", "/admin", true],
        ["sign in", "/login", false],
      ];
      result.bytes = [];
      for (let run = 0; run < Math.min(runs, 2); run += 1) {
        for (const [name, url, signedIn] of routes) {
          // A chat page is also sampled after the pointer moved and a key was pressed, and after a message was typed.
          const stages = url.startsWith("/c/") || url === "/new" ? ["", " (after input)", " (after typing)"] : [""];
          const { context, page } = await coldPage("desktop", { signedIn });
          await page.goto(url, { waitUntil: "load" });
          if (url.startsWith("/c/") || url === "/new") await waitFor(page, url === "/new" ? ["composerUsable"] : ["composerUsable", "messagesShown"], 30_000);
          await page.waitForLoadState("networkidle");
          for (const stage of stages) {
            if (stage !== "") {
              const settled = trackScripts(page);
              if (stage === " (after input)") {
                await page.mouse.move(300, 300);
                await page.keyboard.press("Shift");
              } else await page.locator('textarea[placeholder="Ask anything"]').fill("a message that is not sent");
              await settled();
            }
            const row = await page.evaluate(() => {
              const scripts = performance.getEntriesByType("resource").filter((entry) => new URL(entry.name).pathname.endsWith(".js"));
              const navigation = performance.getEntriesByType("navigation")[0];
              return {
                path: location.pathname,
                html: { transferred: navigation.transferSize, decoded: navigation.decodedBodySize },
                transferred: scripts.reduce((sum, entry) => sum + entry.transferSize, 0),
                decoded: scripts.reduce((sum, entry) => sum + entry.decodedBodySize, 0),
                scripts: scripts.map((entry) => ({ file: new URL(entry.name).pathname, transferred: entry.transferSize, decoded: entry.decodedBodySize, start: Math.round(entry.startTime) })),
              };
            });
            result.bytes.push({ run, name: `${name}${stage}`, input: stage !== "", url, ...row });
            if (run === 0) console.log(`bytes ${`${name}${stage}`.padEnd(34)} ${String(row.transferred).padStart(9)} B transferred ${String(row.decoded).padStart(9)} B decoded in ${row.scripts.length} scripts`);
          }
          await context.close();
        }
      }
      save();
    }

    if (only.has("load")) {
      result.load = {};
      for (const profile of profiles) {
        for (const [name, url, marks] of [["chat with messages", `/c/${chatId}`, ["composerUsable", "messagesShown", "codeHighlighted"]], ["new chat", "/new", ["composerUsable"]]]) {
          const rows = [];
          for (let run = 0; run < runs; run += 1) {
            const { context, page } = await coldPage(profile);
            await page.goto(url, { waitUntil: "commit" });
            await waitFor(page, marks, 120_000);
            await page.waitForLoadState("networkidle");
            const row = await page.evaluate(() => {
              const navigation = performance.getEntriesByType("navigation")[0];
              const fcp = performance.getEntriesByName("first-contentful-paint")[0];
              return { ttfb: navigation.responseStart, fcp: fcp?.startTime, load: navigation.loadEventEnd };
            });
            rows.push({ ...row, ...(await marksOf(page)) });
            await context.close();
          }
          const summary = Object.fromEntries(["ttfb", "fcp", "composerUsable", "messagesShown", "codeShown", "codeHighlighted", "load", "shifts"].map((key) => [key, stats(rows.map((row) => row[key]))]));
          result.load[`${profile} ${name}`] = { rows, summary };
          console.log(`load ${profile} ${name}: composer usable ${show(summary.composerUsable)}${marks.includes("messagesShown") ? `, messages shown ${show(summary.messagesShown)}, code highlighted ${show(summary.codeHighlighted)}` : ""}, layout shift ${summary.shifts ? summary.shifts.max.toFixed(3) : "n/a"} max`);
          save();
        }
      }
    }

    if (only.has("open")) {
      result.open = {};
      const features = openFeatures();
      for (const profile of profiles) {
        for (const feature of features) {
          for (const mode of ["cold", "preloaded"]) {
            const rows = [];
            for (let run = 0; run < runs; run += 1) {
              const { context, page } = await coldPage(profile);
              await page.goto(`/c/${chatId}`, { waitUntil: "commit" });
              await waitFor(page, ["composerUsable", "messagesShown"], 120_000);
              await page.waitForLoadState("networkidle");
              if (mode === "preloaded") {
                const settled = trackScripts(page);
                await feature.warm(page);
                await settled();
              }
              rows.push(await timeOpen(page, feature, mode));
              await context.close();
            }
            const summary = { container: stats(rows.map((row) => row.container)), content: stats(rows.map((row) => row.content)) };
            result.open[`${profile} ${feature.name} ${mode}`] = { rows, summary };
            console.log(`open ${profile} ${feature.name} ${mode}: container ${show(summary.container)}, content ${show(summary.content)}`);
            save();
          }
        }
      }
    }
  } finally {
    for (const id of created) {
      const deleted = await api.request.delete(`/api/chats/${id}`, { headers: { origin } });
      if (!deleted.ok()) result.notes.push(`DELETE /api/chats/${id} answered ${deleted.status()}`);
    }
    await chrome.close();
    result.finishedAt = new Date().toISOString();
    save();
  }
}

// Each feature: how a user opens it, a hover or pointer move that may start loading it first, and what shows once it
// is open. `container` is the dialog, sheet or panel; `content` is the first thing in it that needs the feature's own
// code or data. A selector may end in `::text(<words>)` to require that text inside the match.
function openFeatures() {
  // A cold open sends the pointerdown and the click straight to the trigger. A real click first moves the pointer over
  // it, which starts the hover preload before the timer does.
  const click = (locator) => async (page, cold) =>
    cold ? locator(page).evaluate((element) => { element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0 })); element.click(); }) : locator(page).click();
  const hover = (locator) => async (page) => locator(page).hover();
  const share = (page) => page.getByRole("button", { name: "Share", exact: true });
  const files = (page) => page.getByRole("button", { name: "Files", exact: true });
  const artifact = (page) => page.locator("[data-artifact-card]").getByRole("button", { name: /^Open / }).first();
  const tools = (page) => page.getByRole("button", { name: /^Tools/ }).first();
  const model = (page) => page.locator("[data-model-chip]").first();
  const dialog = '[role="dialog"]';
  return [
    { name: "share dialog", open: click(share), warm: hover(share), container: dialog, content: `${dialog} [data-message-role]` },
    { name: "artifact panel", open: click(artifact), warm: hover(artifact), container: `[aria-label="Artifact"], ${dialog}`, content: `[aria-label="Artifact"] iframe, ${dialog} iframe` },
    { name: "files", open: click(files), warm: hover(files), container: dialog, content: `${dialog}::text(No files)` },
    { name: "tools", open: click(tools), warm: hover(tools), container: dialog, content: "[data-tools-sheet] ul, [data-tools-sheet] p" },
    { name: "model picker", open: click(model), warm: hover(model), container: dialog, content: "[data-model-picker] [data-model-option]" },
    {
      name: "command palette",
      open: async (page) => page.keyboard.press("Control+k"),
      // The Search button in the sidebar opens the palette too, and hovering it starts the download.
      warm: async (page) => page.getByRole("button", { name: /^Search/ }).hover(),
      container: dialog,
      content: `${dialog} [cmdk-input]`,
    },
  ];
}

// A warm-up's downloads are done once a whole idle period passes with no script starting or in flight. networkidle
// cannot tell: it resolves at once on a page that was already idle, and code can load in steps.
function trackScripts(page) {
  let started = 0;
  const inFlight = new Set();
  const done = (request) => inFlight.delete(request);
  page.on("request", (request) => {
    if (request.resourceType() !== "script") return;
    started += 1;
    inFlight.add(request);
  });
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  const idle = () => page.evaluate(() => new Promise((resolve) => requestIdleCallback(() => resolve(), { timeout: 5_000 })));
  return async () => {
    for (let round = 0; round < 50; round += 1) {
      const before = started;
      await idle();
      while (inFlight.size > 0) await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())));
      await idle();
      if (started === before && inFlight.size === 0) return;
    }
    throw new Error("the warm-up kept loading scripts");
  };
}

// From the input event to the first animation frame that shows the container, and then its content.
async function timeOpen(page, feature, mode) {
  await page.evaluate(({ container, content }) => {
    const shown = (spec) => {
      const [selector, text] = spec.split("::text(");
      return [...document.querySelectorAll(selector)].some((element) => element.getClientRects().length > 0 && (!text || element.textContent.includes(text.slice(0, -1))));
    };
    const open = (window.__open = { input: undefined });
    for (const type of ["pointerdown", "keydown"]) {
      window.addEventListener(type, (event) => { open.input ??= event.timeStamp; }, { capture: true });
    }
    const tick = () => {
      const now = performance.now();
      if (open.input !== undefined) {
        if (open.container === undefined && shown(container)) open.container = now - open.input;
        if (open.content === undefined && shown(content)) open.content = now - open.input;
      }
      if (open.container === undefined || open.content === undefined) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, { container: feature.container, content: feature.content });
  await feature.open(page, mode === "cold");
  await page.waitForFunction(() => window.__open.container !== undefined && window.__open.content !== undefined, null, { timeout: 60_000 });
  return page.evaluate(() => ({ container: window.__open.container, content: window.__open.content }));
}

if (command === "build") buildSizes(option("next", ".next"), option("out"));
else if (command === "browser") await browser();
else {
  console.error("usage: node scripts/bench-chat-load.mjs build|browser [options]. See the comment at the top of the file.");
  process.exit(2);
}
