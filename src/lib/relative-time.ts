const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago `iso` was. A server clock a little ahead of the reader's still reads `now`. */
export function relativeTime(iso: string, nowMs: number) {
  const elapsed = nowMs - Date.parse(iso);
  if (elapsed < MINUTE) return "now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} hr ago`;
  return `${Math.floor(elapsed / DAY)} d ago`;
}

// The reader's clock, read only in the browser so the server never prints its own. It ticks while the page is
// open, so `now` turns into `1 min ago`.
let clock: number | null = null;
let ticker: ReturnType<typeof setInterval> | undefined;
const clockListeners = new Set<() => void>();

export function subscribeClock(listener: () => void) {
  clockListeners.add(listener);
  ticker ??= setInterval(() => {
    clock = Date.now();
    for (const notify of clockListeners) notify();
  }, 30_000);
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size > 0) return;
    clearInterval(ticker);
    ticker = undefined;
    clock = null;
  };
}

export const readClock = () => (clock ??= Date.now());
export const noClock = () => null;
