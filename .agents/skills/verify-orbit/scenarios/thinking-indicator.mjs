// The one looping loader while a reply thinks, at every width: a busy OrbitMark (three satellite animations on one
// svg) or the shimmer-text sweep on the running label. Each loader counts once, whatever number of animations it runs.
import { eventually } from "../../../../src/lib/eventually.mjs";

const LOADER = new Set(["orbit-x", "orbit-y", "orbit-z", "shimmer-text"]);
const VIEWS = [
  { name: "desktop", viewport: { width: 1280, height: 800 }, touch: false, reduced: false },
  { name: "phone", viewport: { width: 390, height: 844 }, touch: true, reduced: false },
  { name: "desktop reduced", viewport: { width: 1280, height: 800 }, touch: false, reduced: true },
  { name: "phone reduced", viewport: { width: 390, height: 844 }, touch: true, reduced: true },
];

function readLine(button, loaderNames) {
  const loader = new Set(loaderNames);
  const describe = (animation) => {
    const target = animation.effect.target;
    const svg = target.closest("svg");
    return {
      name: animation.animationName ?? animation.transitionProperty ?? "script",
      easing: animation.animationName ? getComputedStyle(target).animationTimingFunction : animation.effect.getTiming().easing,
      active: animation.effect.getComputedTiming().activeDuration,
      on: svg ? `svg[${svg.getAttribute("viewBox")}].${[...svg.classList].join(".")}` : `${target.tagName.toLowerCase()}.${[...target.classList].join(".")}`,
      loader: svg ?? target,
    };
  };
  const running = (root) => root.getAnimations({ subtree: true }).filter((a) => a.playState === "running").map(describe);
  const loaders = (records) => new Set(records.filter((r) => r.active === Infinity && loader.has(r.name)).map((r) => r.loader)).size;
  const strip = (records) => records.map(({ loader: _loader, ...rest }) => rest);
  const line = running(button);
  const reply = running(button.closest('[data-message-role="assistant"]'));
  return {
    label: button.innerText,
    mark: button.querySelector('svg[viewBox="0 0 24 24"]') !== null,
    line: strip(line),
    reply: strip(reply),
    lineLoaders: loaders(line),
    replyLoaders: loaders(reply),
    pageLoops: strip(document.getAnimations().filter((a) => a.playState === "running" && a.effect.getComputedTiming().activeDuration === Infinity).map(describe)),
  };
}

const list = (records) => records.map((r) => `${r.name} ${r.active === Infinity ? "infinite" : `${Math.round(r.active * 100) / 100}ms`} ${r.easing} on ${r.on}`).join("; ") || "none";

export default async function thinkingIndicator({ page, origin, mockUrl, step, shot }) {
  if (!mockUrl) throw new Error("thinking-indicator needs launch --mock");
  const browser = page.context().browser();
  const storageState = await page.context().storageState();

  for (const view of VIEWS) {
    const context = await browser.newContext({
      viewport: view.viewport,
      isMobile: view.touch,
      hasTouch: view.touch,
      reducedMotion: view.reduced ? "reduce" : "no-preference",
      storageState,
    });
    try {
      const tab = await context.newPage();
      const created = await tab.request.post(`${origin}/api/chats`);
      if (created.status() !== 201) throw new Error(`POST /api/chats returned ${created.status()}`);
      const { id } = await created.json();
      await tab.goto(`${origin}/c/${id}`);
      const composer = tab.getByPlaceholder("Ask anything");
      await composer.fill(`[qa:think-slow] thinking indicator ${view.name}`);
      await composer.press("Enter");

      const thinking = tab.getByRole("button", { name: /^Thinking/ });
      await thinking.waitFor({ timeout: 15_000 });
      const live = await thinking.evaluate(readLine, [...LOADER]);
      await shot(`${view.name.replace(" ", "-")}-thinking`, thinking);
      console.log(`${view.name} ${live.label}: line ${list(live.line)} | reply ${list(live.reply)} | page loops ${list(live.pageLoops)}`);

      step(`${view.name} the running line reads Thinking`, /^Thinking/.test(live.label.trim()), JSON.stringify(live.label));
      if (view.reduced) {
        const long = live.reply.filter((r) => r.active >= 20);
        step(`${view.name} nothing in the reply runs for 20 ms or more`, long.length === 0, list(long));
      } else {
        step(`${view.name} exactly one looping loader runs in the Thinking line`, live.lineLoaders === 1, `line runs ${list(live.line)}`);
        const others = live.reply.filter((r) => r.active === Infinity && !LOADER.has(r.name));
        step(`${view.name} every loop in the reply is a loader`, others.length === 0, list(others));
        step(`${view.name} exactly one looping loader runs in the reply`, live.replyLoaders === 1, `reply runs ${list(live.reply)}`);
      }

      await tab.getByRole("button", { name: "Stop", exact: true }).click();
      await tab.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 10_000 });
      const thought = tab.getByRole("button", { name: /^Thought/ });
      await thought.waitFor({ timeout: 10_000 });
      const done = await thought.evaluate(readLine, [...LOADER]);
      await shot(`${view.name.replace(" ", "-")}-thought`, thought);
      const loops = done.line.filter((r) => r.active === Infinity);
      // The line settles from secondary to tertiary ink over 300ms. After that it is still: nothing runs on it.
      const settle = done.line.filter((r) => r.active !== Infinity && r.active > 320);
      const quiet = await eventually(() => thought.evaluate(readLine, [...LOADER]), (read) => read.line.length === 0, { timeoutMs: 2_000, what: "the Thought line to settle" }).catch(() => null);
      const lingering = quiet ? [] : (await thought.evaluate(readLine, [...LOADER])).line;
      step(`${view.name} the Thought line is still: no OrbitMark and no loop`, !done.mark && loops.length === 0,
        `${done.mark ? "OrbitMark still shown" : "no OrbitMark"}, line loops ${list(loops)}`);
      step(`${view.name} after the settle nothing runs on the Thought line`, settle.length === 0 && lingering.length === 0, `settle ${list(settle)}, still running ${list(lingering)}`);
      const opened = await thought.evaluate(async (line) => {
        line.click();
        await new Promise((resolve) => requestAnimationFrame(resolve));
        return document.getAnimations().filter((a) => ["act-open", "act-close"].includes(a.animationName)).flatMap((a) => a.effect.getKeyframes().flatMap((frame) => Object.keys(frame).filter((key) => !["offset", "easing", "composite", "computedOffset"].includes(key))));
      });
      if (view.reduced) step(`${view.name} the reasoning opens without travel: opacity only`, opened.every((key) => key === "opacity"), JSON.stringify(opened));
    } finally {
      await context.close();
    }
  }
}
