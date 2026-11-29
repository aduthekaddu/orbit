"use client";

import { useEffect, useState } from "react";

/** setTimeout fires at once for a delay past 2^31 - 1 ms, about 24.8 days, so a longer wait is taken in steps. */
const LONGEST_TIMER = 2 ** 31 - 1;

/**
 * The current time, read again when the soonest future instant in `instants` passes, so a link shows Expired the moment
 * the server stops serving it, without a reload. Null instants never pass.
 */
export function useNowUntil(instants: readonly (string | null)[]): number {
  const [now, setNow] = useState(() => Date.now());
  const next = instants.reduce((soonest, instant) => {
    const at = instant === null ? Infinity : Date.parse(instant);
    return at > now && at < soonest ? at : soonest;
  }, Infinity);
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(Math.max(next - Date.now(), 0), LONGEST_TIMER));
    return () => clearTimeout(timer);
  }, [next, now]);
  return now;
}
