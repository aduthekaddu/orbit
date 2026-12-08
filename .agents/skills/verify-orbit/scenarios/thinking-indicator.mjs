// The activity line of a reply that is thinking: one label that shimmers while it runs, no mark, and nothing else in the
// line that loops. Slice 29 replaced the OrbitMark pill; the shimmer is the only loop, at every width.
const VIEWS = [
  { name: "desktop", viewport: { width: 1280, height: 800 }, touch: false, reduced: false },
  { name: "phone", viewport: { width: 390, height: 844 }, touch: true, reduced: false },
  { name: "desktop reduced", viewport: { width: 1280, height: 800 }, touch: false, reduced: true },
  { name: "phone reduced", viewport: { width: 390, height: 844 }, touch: true, reduced: true },
];

function readLine(button) {
  const describe = (animation) => ({
    name: animation.animationName ?? animation.transitionProperty ?? "script",
    active: animation.effect.getComputedTiming().activeDuration,
    pseudo: animation.effect.pseudoElement ?? "",
    on: animation.effect.target.tagName.toLowerCase(),
  });
  const running = (root) => root.getAnimations({ subtree: true }).filter((a) => a.playState === "running").map(describe);
  const label = button.querySelector("[data-tool-label]");
  const color = label ? getComputedStyle(label).color : "";
  const copy = label ? getComputedStyle(label, "::after") : null;
  return {
    label: button.innerText,
    mark: button.querySelector('svg[viewBox="0 0 24 24"]') !== null,
    icon: button.querySelector("svg") !== null,
    line: running(button),
    loops: running(button.parentElement).filter((r) => r.active === Infinity),
    color,
    copyShown: copy !== null && Number(copy.opacity) > 0 && copy.animationName !== "none",
    pageLoops: document.getAnimations().filter((a) => a.playState === "running" && a.effect.getComputedTiming().activeDuration === Infinity).length,
  };
}

const list = (records) => records.map((r) => `${r.name}${r.pseudo} ${r.active === Infinity ? "infinite" : `${Math.round(r.active * 100) / 100}ms`} on ${r.on}`).join("; ") || "none";
const solid = (color) => !/^rgba\(.*,\s*0(\.0+)?\)$/.test(color) && color !== "transparent";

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
      const live = await thinking.evaluate(readLine);
      await shot(`${view.name.replace(" ", "-")}-thinking`, thinking);
      console.log(`${view.name} ${live.label}: line ${list(live.line)} | loops ${list(live.loops)}`);

      step(`${view.name} the Thinking line shows no OrbitMark`, !live.mark, "an OrbitMark svg is in the line");
      if (view.reduced) {
        const long = live.line.filter((r) => r.active >= 20);
        step(`${view.name} nothing in the Thinking line runs for 20 ms or more`, long.length === 0, list(long));
        step(`${view.name} the Thinking label is solid ink, not transparent`, solid(live.color), `label color ${live.color}`);
      } else {
        step(`${view.name} the only looping animation in the Thinking line is the label's shimmer`, live.loops.length === 1 && live.loops[0].pseudo === "::after", list(live.loops));
        step(`${view.name} the Thinking label's copy carries the band`, live.copyShown, `label color ${live.color}`);
        if (view.name === "desktop") {
          // The guard must catch a second loop: a looping element added to the line fails the check above.
          const withExtra = await thinking.evaluate((button) => {
            const probe = document.createElement("span");
            probe.style.cssText = "display:inline-block;width:4px;height:4px";
            button.parentElement.append(probe);
            const animation = probe.animate([{ opacity: 1 }, { opacity: 0.5 }], { duration: 1000, iterations: Infinity });
            const found = button.parentElement.getAnimations({ subtree: true }).filter((a) => a.playState === "running" && a.effect.getComputedTiming().activeDuration === Infinity).length;
            animation.cancel();
            probe.remove();
            return found;
          });
          step("desktop a second looping element in the line is caught by the loop count", withExtra === 2, `${withExtra} loops with a probe added`);
        }
      }

      await tab.getByRole("button", { name: "Stop", exact: true }).click();
      await tab.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 10_000 });
      const thought = tab.getByRole("button", { name: /^Thought/ });
      await thought.waitFor({ timeout: 10_000 });
      const done = await thought.evaluate(readLine);
      await shot(`${view.name.replace(" ", "-")}-thought`, thought);
      // The label's colour and its copy's opacity settle over 300 ms when the thought ends; nothing else may run.
      const moving = done.line.filter((r) => r.active >= 20 && !/^(color|opacity)$/.test(r.name));
      step(`${view.name} the Thought line shows the still lightbulb`, !done.mark && done.icon && done.loops.length === 0 && moving.length === 0,
        `${done.mark ? "OrbitMark still shown" : done.icon ? "icon shown" : "no icon"}, loops ${list(done.loops)}, line runs ${list(moving)}`);
    } finally {
      await context.close();
    }
  }
}
