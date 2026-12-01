const SATELLITE = new Set(["orbit-x", "orbit-y", "orbit-z"]);
const VIEWS = [
  { name: "desktop", viewport: { width: 1280, height: 800 }, touch: false, reduced: false },
  { name: "phone", viewport: { width: 390, height: 844 }, touch: true, reduced: false },
  { name: "desktop reduced", viewport: { width: 1280, height: 800 }, touch: false, reduced: true },
  { name: "phone reduced", viewport: { width: 390, height: 844 }, touch: true, reduced: true },
];

function readPill(button) {
  const describe = (animation) => {
    const target = animation.effect.target;
    const svg = target.closest("svg");
    return {
      name: animation.animationName ?? animation.transitionProperty ?? "script",
      easing: animation.animationName ? getComputedStyle(target).animationTimingFunction : animation.effect.getTiming().easing,
      active: animation.effect.getComputedTiming().activeDuration,
      on: svg ? `svg[${svg.getAttribute("viewBox")}].${[...svg.classList].join(".")}` : target.tagName.toLowerCase(),
    };
  };
  const running = (root) => root.getAnimations({ subtree: true }).filter((a) => a.playState === "running").map(describe);
  return {
    label: button.innerText,
    mark: button.querySelector('svg[viewBox="0 0 24 24"]') !== null,
    pill: running(button),
    reply: running(button.closest('[data-message-role="assistant"]')),
    pageLoops: document.getAnimations().filter((a) => a.playState === "running" && a.effect.getComputedTiming().activeDuration === Infinity).map(describe),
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
      const live = await thinking.evaluate(readPill);
      await shot(`${view.name.replace(" ", "-")}-thinking`, thinking);
      console.log(`${view.name} ${live.label}: pill ${list(live.pill)} | reply ${list(live.reply)} | page loops ${list(live.pageLoops)}`);

      step(`${view.name} the Thinking pill shows the OrbitMark`, live.mark, `pill runs ${list(live.pill)}`);
      if (view.reduced) {
        const long = live.reply.filter((r) => r.active >= 20);
        step(`${view.name} nothing in the reply runs for 20 ms or more`, long.length === 0, list(long));
      } else {
        step(`${view.name} the OrbitMark in the Thinking pill is busy`, live.pill.some((r) => r.name === "orbit-x" && r.active === Infinity), `pill runs ${list(live.pill)}`);
        const others = live.reply.filter((r) => r.active === Infinity && !SATELLITE.has(r.name));
        step(`${view.name} the only looping motion in the reply is the OrbitMark satellite`, others.length === 0, list(others));
      }

      await tab.getByRole("button", { name: "Stop", exact: true }).click();
      await tab.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 10_000 });
      const thought = tab.getByRole("button", { name: /^Thought/ });
      await thought.waitFor({ timeout: 10_000 });
      const done = await thought.evaluate(readPill);
      await shot(`${view.name.replace(" ", "-")}-thought`, thought);
      const moving = done.pill.filter((r) => r.active >= 20);
      step(`${view.name} the Thought pill shows the still lightbulb`, !done.mark && moving.length === 0,
        `${done.mark ? "OrbitMark still shown" : "lightbulb shown"}, pill runs ${list(moving)}`);
    } finally {
      await context.close();
    }
  }
}
