"use client";

import { useLayoutEffect, useState, useSyncExternalStore, type RefObject } from "react";

const noop = () => () => {};

/** False on the server and during hydration, true from the first client commit: a drawing needs its measured box. */
export function useClient() {
  return useSyncExternalStore(noop, () => true, () => false);
}

/**
 * When a figure's drawing mounts and when it draws in. A drawing mounts once its figure is within a screen and a half
 * of the viewport (at or above the fold, at once), and is never torn down after, so focus and local state survive.
 * The draw-in runs once, the first time the figure enters the viewport, and never on a re-render.
 */
export function useFigureEnter(ref: RefObject<HTMLElement | null>) {
  const [near, setNear] = useState(false);
  const [entered, setEntered] = useState(false);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const box = node.getBoundingClientRect();
    if (box.top < innerHeight * 2.5 && box.bottom > -innerHeight * 1.5) setNear(true);
    if (box.top < innerHeight && box.bottom > 0) setEntered(true);
    const nearby = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setNear(true);
        nearby.disconnect();
      }
    }, { rootMargin: "150% 0px" });
    const inView = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setEntered(true);
        inView.disconnect();
      }
    }, { threshold: 0.15 });
    nearby.observe(node);
    inView.observe(node);
    return () => {
      nearby.disconnect();
      inView.disconnect();
    };
  }, [ref]);
  return { near, entered };
}

/** Whether the reader asked for reduced motion: nothing travels, no draw-on, no glide. */
export function prefersReducedMotion() {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}
