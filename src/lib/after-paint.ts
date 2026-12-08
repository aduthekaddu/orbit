/**
 * Runs `run` once, in the task after the next frame has been drawn, so work that is not part of what a tap must show
 * does not delay that frame. A hidden tab draws no frames, so the callback runs when the tab is hidden, or at once if
 * it is hidden already. Whichever comes first runs it, and the other is cancelled. The returned function cancels both.
 */
export function afterPaint(run: () => void): () => void {
  if (document.visibilityState === "hidden") {
    run();
    return () => {};
  }
  let settled = false;
  let channel: MessageChannel | null = null;
  const stop = () => {
    settled = true;
    cancelAnimationFrame(frame);
    document.removeEventListener("visibilitychange", onChange);
    if (channel) {
      channel.port1.onmessage = null;
      channel.port1.close();
    }
  };
  const finish = () => {
    if (settled) return;
    stop();
    run();
  };
  const onChange = () => {
    if (document.visibilityState === "hidden") finish();
  };
  const frame = requestAnimationFrame(() => {
    channel = new MessageChannel();
    channel.port1.onmessage = finish;
    channel.port2.postMessage(null);
  });
  document.addEventListener("visibilitychange", onChange);
  return stop;
}
