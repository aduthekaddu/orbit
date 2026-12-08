"use client";

import { useLayoutEffect, useState, type RefObject } from "react";

/** A figure lays out by its own width, never the window's: wide from 720 px, regular from 480, narrow under 480. */
export type FigureStep = "wide" | "regular" | "narrow";
export const stepOf = (width: number): FigureStep => (width >= 720 ? "wide" : width >= 480 ? "regular" : "narrow");

/**
 * The width of an element, measured before the first paint and again in the frame it changes (a ResizeObserver
 * reports before paint), so a drawing redraws in the frame its box is resized. 0 until measured.
 */
export function useElementWidth(ref: RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    setWidth(node.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.borderBoxSize?.[0];
      setWidth(box ? box.inlineSize : node.getBoundingClientRect().width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}
