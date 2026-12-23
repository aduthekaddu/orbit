import { settled } from "../animation-kit.mjs";

export default async function animationWaits({ page, step }) {
  await page.setContent('<div data-slot="status">Saving</div>');
  const row = page.locator("div");

  // Schedule the change after a sample so it can't race the trip from Node to the browser.
  await row.evaluate((node) => {
    const animation = node.animate({ opacity: [0, 1] }, { id: "replay", duration: 100 });
    animation.pause();
    node.getAnimations = function () {
      delete this.getAnimations;
      queueMicrotask(() => {
        animation.cancel();
        animation.play();
      });
      return this.getAnimations();
    };
  });
  const replay = await settled(row, { filter: "all", cancellation: "fail" }).then(() => "", (error) => error.message);
  step("a sampled cancellation fails even after immediate replay", replay.includes("Animation cancelled: replay"), replay || "settled");

  await row.evaluate((node) => {
    for (const animation of node.getAnimations()) animation.cancel();
    const first = node.animate({ opacity: [1, 0] }, { duration: 100 });
    first.onfinish = () => requestAnimationFrame(() => requestAnimationFrame(() => {
      node.animate({ opacity: [0, 1] }, { duration: 100, id: "follow-up" }).pause();
    }));
  });
  const chain = await settled(row, { filter: "finite", timeoutMs: 1_000 }).then(() => "", (error) => error.message);
  step("a chained fade shares the deadline and names the stalled animation", chain.includes("Timed out after 1000ms") && chain.includes("follow-up on div[data-slot=status]"), chain || "settled");
  await row.evaluate((node) => {
    node.animate({ opacity: [0.4, 1] }, { duration: 500, iterations: Infinity });
    requestAnimationFrame(() => node.animate({ transform: ["none", "scale(1.1)"] }, { duration: 150 }));
  });
  const observed = await settled(page, { capture: true });
  step("a late fade and an infinite loop each count once", observed?.length === 2 && observed.some((a) => a.active === Infinity) && observed.some((a) => a.active === 150), JSON.stringify(observed));
  step("the default filter ignores a paused fade", await row.evaluate((node) => node.getAnimations().some((animation) => animation.playState === "paused")));
}
