"use client";

import { useLayoutEffect, useRef } from "react";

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
