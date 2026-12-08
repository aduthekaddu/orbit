/**
 * Runs `run` in the task after the next frame has been drawn, so work that is not part of what a tap must show does
 * not delay that frame. A hidden tab draws no frames, so it runs at once.
 */
export function afterPaint(run: () => void) {
  if (document.visibilityState === "hidden") {
    run();
    return;
  }
  requestAnimationFrame(() => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      run();
    };
    channel.port2.postMessage(null);
  });
}
