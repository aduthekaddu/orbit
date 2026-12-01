import { todayIn, type Today } from "./chat-groups";

export function msUntilNextMidnight(now: number) {
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  return midnight.getTime() - now;
}

export function browserTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

let snapshot: Today | null = null;

// useSyncExternalStore needs the same object back until the zone or the day changes.
export function todaySnapshot(): Today {
  const next = todayIn(browserTimeZone(), Date.now());
  if (snapshot?.timeZone !== next.timeZone || snapshot.day !== next.day) snapshot = next;
  return snapshot;
}

export function subscribeToday(onChange: () => void) {
  let timer: ReturnType<typeof setTimeout>;
  const waitForMidnight = () => {
    timer = setTimeout(() => {
      onChange();
      waitForMidnight();
    }, msUntilNextMidnight(Date.now()));
  };
  waitForMidnight();
  return () => clearTimeout(timer);
}
