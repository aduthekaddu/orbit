"use client";

import { useLayoutEffect, useRef } from "react";

/**
 * For an editor that takes the place of the button that opened it. When `open` turns false and the editor took focus
 * away with it, focus goes back to the element the returned ref is on.
 */
export function useReturnFocus<T extends HTMLElement>(open: boolean) {
  const opener = useRef<T>(null);
  const wasOpen = useRef(open);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (wasOpen.current && !open && (!active || active === document.body)) opener.current?.focus();
    wasOpen.current = open;
  }, [open]);
  return opener;
}
