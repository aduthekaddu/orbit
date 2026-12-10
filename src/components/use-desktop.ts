import { useSyncExternalStore } from "react";

// Tailwind's md: breakpoint (globals.css): 721px, the first width above the phone step.
export const DESKTOP_QUERY = "(min-width: 45.0625rem)";

function subscribe(callback: () => void) {
  const media = window.matchMedia(DESKTOP_QUERY);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

export function useDesktop() {
  return useSyncExternalStore(subscribe, () => window.matchMedia(DESKTOP_QUERY).matches, () => false);
}
