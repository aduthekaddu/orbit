"use client";

import { useSyncExternalStore } from "react";

// What a drawing that lays out from its text must follow: the root font size, which the text size setting sets on the
// page's root. It changes rarely and never while a figure streams, so one store serves every figure on the page. The
// diagrams measure with widths that do not change when the face loads (figures/diagram-text.ts).
let version = 0;
const listeners = new Set<() => void>();
let watching = false;

function watch() {
  if (watching || typeof document === "undefined") return;
  watching = true;
  const bump = () => {
    version += 1;
    for (const listener of listeners) listener();
  };
  new MutationObserver(bump).observe(document.documentElement, { attributes: true, attributeFilter: ["data-text-size", "style", "class"] });
}

function subscribe(listener: () => void) {
  watch();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The root font size in px, and a count that rises each time it may have changed. 16 and -1 on the server. */
export function useFigureText() {
  const seen = useSyncExternalStore(subscribe, () => version, () => -1);
  const root = seen < 0 ? 16 : parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return { root, version: seen };
}
