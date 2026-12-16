import { eventually } from "../../../src/lib/eventually.mjs";

// Keep the same nodes across polls, even when focus moves or a locator stops matching.
// A page supplies no node. Focus checks can supply a handle to several individual nodes.
function watch(root) {
  return { roots: Array.isArray(root) ? root.filter(Boolean) : [root ?? document], previous: [] };
}

function pending(state, { subtree, filter, cancellation }) {
  const describe = (animation) => {
    const target = animation.effect?.target;
    const name = animation.animationName ?? animation.transitionProperty ?? (animation.id || "animation");
    const slot = target?.dataset?.slot;
    const where = target ? target.localName + (slot ? `[data-slot=${slot}]` : "") : "no target";
    return `${name} on ${where}${animation.effect?.pseudoElement ?? ""} (${animation.playState}, rate ${animation.playbackRate})`;
  };
  for (const animation of state.previous) {
    if (animation.playState !== "idle") continue;
    const target = animation.effect?.target;
    if (cancellation === "allow-closed-tooltip" && target?.dataset?.slot === "tooltip-content" && target.dataset.state === "closed" && !target.isConnected) continue;
    throw new Error(`Animation cancelled: ${describe(animation)}`);
  }
  const animations = state.roots.flatMap((root) => root.getAnimations({ subtree })).filter((animation) => {
    if (animation.playState === "finished" || animation.playState === "idle") return false;
    const timing = animation.effect?.getComputedTiming();
    switch (filter) {
      case "all": return true;
      case "transitions": return animation instanceof CSSTransition;
      case "finite-end": return Number.isFinite(timing?.endTime);
      case "finite-iterations": return timing?.iterations !== Infinity;
      case "finite": return timing?.activeDuration !== Infinity;
      case "running-finite": return animation.playState === "running" && timing?.activeDuration !== Infinity;
      default: throw new Error(`Unknown animation filter: ${filter}`);
    }
  });
  if (cancellation !== "ignore") state.previous = animations;
  return animations.map(describe).join(", ");
}

export async function settled(target, { timeoutMs = 15_000, subtree = false, filter = "running-finite", cancellation = "ignore" } = {}) {
  const state = target.elementHandle
    ? await target.evaluateHandle(watch, undefined, { timeout: timeoutMs })
    : await target.evaluateHandle(watch);
  try {
    await eventually(
      () => state.evaluate(pending, { subtree, filter, cancellation }),
      (left) => !left,
      { timeoutMs, what: `${filter} animations to finish` },
    );
  } finally {
    await state.dispose();
  }
}

// Give a hover or click two frames to start transitions before reading the page.
export async function settleInteraction(page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await settled(page);
  await page.evaluate(() => document.fonts.ready);
}
