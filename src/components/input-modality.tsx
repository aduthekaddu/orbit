"use client";

import { useEffect } from "react";

// Chrome matches :focus-visible on a Radix menu or select item even when a pointer opened the menu, and cmdk keeps focus in
// its search field, so neither can say whether the keyboard moved the highlight. `data-input` on <html> reads the last input:
// "keyboard" after a key, "pointer" after the mouse or a touch. A highlighted row draws its outline only under "keyboard".
export function InputModality() {
  useEffect(() => {
    const root = document.documentElement;
    const set = (value: "keyboard" | "pointer") => () => {
      if (root.dataset.input !== value) root.dataset.input = value;
    };
    const keyboard = set("keyboard");
    const pointer = set("pointer");
    window.addEventListener("keydown", keyboard, true);
    window.addEventListener("pointerdown", pointer, true);
    window.addEventListener("pointermove", pointer, true);
    return () => {
      window.removeEventListener("keydown", keyboard, true);
      window.removeEventListener("pointerdown", pointer, true);
      window.removeEventListener("pointermove", pointer, true);
    };
  }, []);
  return null;
}
