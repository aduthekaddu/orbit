import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// tailwind-merge drops a class it reads as a duplicate of a later one, so each custom token is registered in the group
// of the property it sets: without it `text-meta` reads as a color and is dropped next to `text-muted-foreground`,
// `font-ui` next to `font-reply`, and `ease-out-strong` stays next to `ease-out`. `ring-focus` is a ring width.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["prose", "field", "code", "meta", "h1", "h2", "h3", "h4", "h5", "h6", "2xs", "person", "activity", "cell", "title", "wordmark"],
      "font-weight": ["ui", "ui-strong", "label", "read", "read-bold", "heading", "title"],
      font: ["reply", "serif"],
      container: ["chat", "page", "figure"],
      ease: ["out-strong", "move", "standard", "pop", "snap"],
    },
    classGroups: {
      "ring-w": [{ ring: ["focus"] }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
