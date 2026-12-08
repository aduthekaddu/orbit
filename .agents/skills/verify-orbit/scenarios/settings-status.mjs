import { eventually } from "../../../../src/lib/eventually.mjs";
import { startMockMcp } from "../../../../scripts/qa/mock-mcp.mjs";

// The one loop a waiting status runs: its dot breathes (docs/slices/31.md).
const BREATHE = "status-breathe";
const VIEWS = [
  { name: "desktop", reduced: false },
  { name: "desktop reduced", reduced: true },
];

// What runs is recorded first, so a fade that would end before the reading still counts (`early`). Then a color transition on
// the dot, which ends within 220 ms, is awaited, so a settled state reads as still (`running`).
async function readStatus(row) {
  const finite = () => row.getAnimations({ subtree: true }).filter((a) => a.effect.getComputedTiming().activeDuration !== Infinity);
  const early = row.getAnimations({ subtree: true }).filter((a) => a.playState === "running").map((a) => ({ active: a.effect.getComputedTiming().activeDuration, name: a.animationName ?? a.transitionProperty ?? "script" }));
  await Promise.all(finite().map((a) => a.finished.catch(() => null)));
  const describe = (animation) => {
    const target = animation.effect.target;
    return {
      name: animation.animationName ?? animation.transitionProperty ?? "script",
      easing: animation.animationName ? getComputedStyle(target).animationTimingFunction : animation.effect.getTiming().easing,
      active: animation.effect.getComputedTiming().activeDuration,
      on: target.closest("svg") ? "svg" : target.tagName.toLowerCase(),
    };
  };
  return {
    early,
    text: row.innerText.trim(),
    mark: row.querySelector('svg[viewBox="0 0 24 24"]') !== null,
    dots: row.querySelectorAll("[data-status-dot]").length,
    running: row.getAnimations({ subtree: true }).filter((a) => a.playState === "running").map(describe),
  };
}

const list = (records) => records.map((r) => `${r.name} ${r.active === Infinity ? "infinite" : `${Math.round(r.active * 100) / 100}ms`} ${r.easing} on ${r.on}`).join("; ") || "none";

// Holds each browser request to `pattern` until the scenario lets it go, so a waiting state stays on screen while it is read.
async function holdRequests(context, pattern) {
  const held = [];
  await context.route(pattern, (route) => {
    held.push(route);
  });
  return {
    next: (what) => eventually(() => held.length, (count) => count > 0, { timeoutMs: 15_000, what }).then(() => held.shift()),
  };
}

export default async function settingsStatus({ page, origin, useProvider, step, shot }) {
  // Later scenarios on the same sandbox expect no saved GitHub token, so this one puts the settings back when it ends.
  const before = await page.request.get(`${origin}/api/settings`);
  if (!before.ok()) throw new Error(`GET /api/settings returned ${before.status()}`);
  const original = await before.json();
  if (original.githubTokenSet) throw new Error("use a sandbox without a saved GitHub token");
  const mock = await startMockMcp();
  try {
    await useProvider();
    const saved = await page.request.put(`${origin}/api/settings`, { data: { githubToken: mock.token, githubMcpUrl: mock.url } });
    if (!saved.ok()) throw new Error(`PUT /api/settings returned ${saved.status()}`);
    const browser = page.context().browser();
    const storageState = await page.context().storageState();

    for (const view of VIEWS) {
      const label = view.name.replace(" ", "-");
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        reducedMotion: view.reduced ? "reduce" : "no-preference",
        storageState,
      });
      try {
        const models = await holdRequests(context, /\/api\/connections\/[^/]+\/models$/);
        const check = await holdRequests(context, /\/api\/settings\/github\/check$/);
        const tab = await context.newPage();

        // Each waiting state shows one dot that breathes and no OrbitMark; with reduced motion nothing runs for 20 ms or more.
        const waiting = (name, read) => {
          console.log(`${view.name} ${name}: "${read.text}" runs ${list(read.running)}`);
          step(`${view.name} ${name} shows one dot and no OrbitMark`, !read.mark && read.dots === 1, `mark ${read.mark}, dots ${read.dots}, runs ${list(read.running)}`);
          if (view.reduced) {
            // Under reduced motion a color may fade over 80 ms; a loop or anything longer is motion.
            const long = read.early.filter((r) => r.active === Infinity || r.active > 80.5);
            step(`${view.name} ${name} runs nothing longer than the 80 ms fade`, long.length === 0, JSON.stringify(long));
          } else {
            step(`${view.name} ${name} has a breathing dot`, read.running.some((r) => r.name === BREATHE && r.active === Infinity), list(read.running));
            const others = read.running.filter((r) => r.name !== BREATHE);
            step(`${view.name} ${name} runs only the breathing dot`, others.length === 0, list(others));
          }
        };
        // A settled state shows one still dot and nothing that moves.
        const settled = (name, read, text) => {
          const moving = read.running.filter((r) => r.active >= 20);
          step(`${view.name} ${name} shows a still dot`, !read.mark && read.dots === 1 && moving.length === 0 && read.text.includes(text),
            `"${read.text}", mark ${read.mark}, dots ${read.dots}, runs ${list(moving)}`);
        };

        if (view.reduced) {
          // The reader must catch a 500 ms fade that ends before it reads.
          await tab.goto(`${origin}/login`);
          const probe = await tab.evaluateHandle(() => { const el = document.createElement("div"); document.body.append(el); el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 500 }); return el; });
          const read = await probe.evaluate(readStatus);
          step("the reduced-motion reader catches a 500 ms fade", read.early.some((r) => r.active === 500), JSON.stringify(read.early));
        }
        await tab.goto(`${origin}/settings`);
        const connection = tab.locator("[data-connection-models]").first();
        const listStatus = connection.locator("[data-list-status]");

        // First load: Checking, then a failed list.
        const firstLoad = await models.next("the first model list request");
        await connection.locator("[data-list-status='pending'], [data-list-status='idle']").waitFor({ timeout: 10_000 });
        waiting("model list Checking", await listStatus.evaluate(readStatus));
        await shot(`${label}-models-checking`, connection);
        await firstLoad.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "Could not load models." }) });
        await connection.locator("[data-list-status='failed']").waitFor({ timeout: 10_000 });
        settled("model list Failed", await listStatus.evaluate(readStatus), "Failed");
        step(`${view.name} a failed model list shows Retry`, await connection.getByRole("button", { name: "Retry", exact: true }).isVisible());
        await shot(`${label}-models-failed`, connection);

        // Retry: Checking again, then the real list from the mock provider.
        await connection.getByRole("button", { name: "Retry", exact: true }).click();
        const retried = await models.next("the retried model list request");
        await connection.locator("[data-list-status='pending']").waitFor({ timeout: 10_000 });
        waiting("model list Checking after Retry", await listStatus.evaluate(readStatus));
        await retried.continue();
        await connection.locator("[data-list-status='done']").waitFor({ timeout: 15_000 });
        settled("model list count", await listStatus.evaluate(readStatus), "model");
        await shot(`${label}-models-done`, connection);

        // A model switch still saves after the list loads, and turning it back restores the row.
        const firstSwitch = connection.getByRole("switch").first();
        const modelId = await firstSwitch.getAttribute("aria-label");
        await firstSwitch.click();
        await eventually(() => firstSwitch.getAttribute("aria-checked"), (value) => value === "false", { timeoutMs: 10_000, what: `${modelId} to turn off` });
        await eventually(() => firstSwitch.isEnabled(), Boolean, { timeoutMs: 10_000, what: "the switches to enable after saving" });
        await firstSwitch.click();
        await eventually(() => firstSwitch.getAttribute("aria-checked"), (value) => value === "true", { timeoutMs: 10_000, what: `${modelId} to turn back on` });
        step(`${view.name} a model switch hides and shows ${modelId}`, (await connection.getByRole("alert").count()) === 0);
        settled("model list count after the switch", await listStatus.evaluate(readStatus), "model");

        // GitHub Check: a wrong token waits, then fails; the saved token waits, then connects.
        const github = tab.locator("form#github");
        const token = github.getByLabel("Token", { exact: true });
        const checkButton = github.getByRole("button", { name: "Check", exact: true });
        const githubStatus = github.locator("[data-github-status]");
        const footer = github.locator("[data-section-actions]");
        await token.fill("wrong-token");
        await checkButton.click();
        const wrong = await check.next("the GitHub check with a wrong token");
        await github.locator("[data-github-status='checking']").waitFor({ timeout: 10_000 });
        waiting("GitHub Checking", await githubStatus.evaluate(readStatus));
        step(`${view.name} Check is disabled while it checks`, await checkButton.isDisabled());
        await shot(`${label}-github-checking`, footer);
        await wrong.continue();
        await github.locator("[data-github-status='failed']").waitFor({ timeout: 20_000 });
        settled("GitHub rejected token", await githubStatus.evaluate(readStatus), "GitHub rejected the token.");
        await shot(`${label}-github-failed`, footer);

        await token.fill("");
        await checkButton.click();
        const right = await check.next("the GitHub check with the saved token");
        await github.locator("[data-github-status='checking']").waitFor({ timeout: 10_000 });
        waiting("GitHub Checking again", await githubStatus.evaluate(readStatus));
        await right.continue();
        await github.locator("[data-github-status='connected']").waitFor({ timeout: 20_000 });
        settled("GitHub Connected", await githubStatus.evaluate(readStatus), "Connected");
        await shot(`${label}-github-connected`, footer);
      } finally {
        await context.close();
      }
    }
  } finally {
    const restored = await page.request.put(`${origin}/api/settings`, { data: { githubToken: null, githubMcpUrl: original.githubMcpUrl } });
    await mock.close();
    const after = await (await page.request.get(`${origin}/api/settings`)).json();
    step("the scenario leaves no saved GitHub token and the original MCP URL", restored.ok() && after.githubTokenSet === false && after.githubMcpUrl === original.githubMcpUrl,
      `PUT ${restored.status()}, githubTokenSet ${after.githubTokenSet}`);
  }
}
