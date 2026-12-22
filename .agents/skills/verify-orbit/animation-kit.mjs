import { eventually } from "../../../src/lib/eventually.mjs";

// Keep the same nodes across polls, even when focus moves or a locator stops matching.
// A page supplies no node. Focus checks can supply a handle to several individual nodes.
function watch(root) {
  const cancelled = new Set();
  const listeners = new AbortController();
  return {
    roots: Array.isArray(root) ? root.filter(Boolean) : [root ?? document],
    captured: new Map(),
    cancelled,
    listeners,
    onCancel: (event) => cancelled.add(event.target),
    frame: null,
    quiet: false,
  };
}

function pending(state, { subtree, filter, cancellation, capture }) {
  const describe = (animation) => {
    const target = animation.effect?.target;
    const name = animation.animationName ?? animation.transitionProperty ?? (animation.id || "animation");
    const slot = target?.dataset?.slot;
    const where = target ? target.localName + (slot ? `[data-slot=${slot}]` : "") : "no target";
    return `${name} on ${where}${animation.effect?.pseudoElement ?? ""} (${animation.playState}, rate ${animation.playbackRate})`;
  };
  for (const animation of state.cancelled) {
    const target = animation.effect?.target;
    if (cancellation === "allow-closed-tooltip" && target?.dataset?.slot === "tooltip-content" && target.dataset.state === "closed" && !target.isConnected) continue;
    throw new Error(`Animation cancelled: ${describe(animation)}`);
  }
  const animations = state.roots.flatMap((root) => root.getAnimations({ subtree })).filter((animation) => {
    if (animation.playState === "finished" || animation.playState === "idle") return false;
    const timing = animation.effect?.getComputedTiming();
    if (capture && animation.playState === "running" && !state.captured.has(animation)) {
      state.captured.set(animation, { name: animation.animationName ?? animation.transitionProperty ?? "script", active: timing?.activeDuration });
    }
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
  if (animations.length) {
    if (cancellation !== "ignore") {
      // A cancel followed by play can leave no idle state for the next poll to see.
      for (const animation of animations) animation.addEventListener("cancel", state.onCancel, { signal: state.listeners.signal });
    }
    cancelAnimationFrame(state.frame);
    state.frame = null;
    state.quiet = false;
    return animations.map(describe).join(", ");
  }
  // A finish handler can start another fade on the next paint. Poll the frame marker
  // under the same deadline, so a page that stops painting cannot hold the wait open.
  if (state.quiet) return "";
  if (state.frame === null) {
    state.frame = requestAnimationFrame(() => {
      state.frame = requestAnimationFrame(() => { state.quiet = true; });
    });
  }
  return "waiting for two animation frames";
}

export async function settled(target, { timeoutMs = 15_000, subtree = false, filter = "running-finite", cancellation = "ignore", capture = false } = {}) {
  const state = target.elementHandle
    ? await target.evaluateHandle(watch, undefined, { timeout: timeoutMs })
    : await target.evaluateHandle(watch);
  try {
    await eventually(
      () => state.evaluate(pending, { subtree, filter, cancellation, capture }),
      (left) => !left,
      { timeoutMs, what: `${filter} animations to finish` },
    );
    if (capture) return await state.evaluate((state) => [...state.captured.values()]);
  } finally {
    try {
      await state.evaluate((state) => {
        state.listeners.abort();
        cancelAnimationFrame(state.frame);
      });
    } finally {
      await state.dispose();
    }
  }
}

export async function settleInteraction(page) {
  await settled(page);
  await page.evaluate(() => document.fonts.ready);
}
