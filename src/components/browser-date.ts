import { useSyncExternalStore } from "react";

function subscribeNothing() {
  return () => {};
}

// Format in the reader's time zone after hydration.
export function useInBrowser() {
  return useSyncExternalStore(subscribeNothing, () => true, () => false);
}

export function formatDay(value: string) {
  const date = new Date(value);
  const thisYear = date.getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: thisYear ? undefined : "numeric" }).format(date);
}
