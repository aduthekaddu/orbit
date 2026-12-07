"use client";

import { useEffect } from "react";

// Chrome matches :focus-visible on a Radix menu or select item even when a pointer opened the menu, and cmdk keeps focus in
// its search field, so neither can say whether the keyboard moved the highlight. `data-input` on <html> reads the last input:
// "keyboard" after a key, "pointer" after a press or after the pointer reaches a list row. A highlighted row draws its outline
// only under "keyboard".
type Modality = "keyboard" | "pointer";

// A row the pointer can highlight, where hover takes over the highlight from the keyboard.
const POINTER_ROW = '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [cmdk-item], [data-chat-row]';

// The mode an input event sets, or null when it leaves the mode alone. Pointer movement elsewhere (over a search field, the
// page behind a menu) takes nothing from the keyboard's highlight. Touch and pen are pointer events too.
export function inputAfter(type: string, target: unknown): Modality | null {
  if (type === "keydown") return "keyboard";
  if (type === "pointerdown") return "pointer";
  if (type === "pointermove" && typeof (target as Element | null)?.closest === "function" && (target as Element).closest(POINTER_ROW)) return "pointer";
  return null;
}

export function InputModality() {
  useEffect(() => {
    const root = document.documentElement;
    const read = (event: Event) => {
      const mode = inputAfter(event.type, event.target);
      if (mode && root.dataset.input !== mode) root.dataset.input = mode;
    };
    const types = ["keydown", "pointerdown", "pointermove"] as const;
    for (const type of types) window.addEventListener(type, read, true);
    return () => {
      for (const type of types) window.removeEventListener(type, read, true);
    };
  }, []);
  return null;
}
