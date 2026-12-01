import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Without these, tailwind-merge reads `text-meta` as a color and drops it next to `text-muted-foreground`. It reads
// `ring-focus` as a ring color the same way and drops it next to `ring-ring/50`, which leaves no focus ring at all.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["prose", "field", "code", "meta", "h1", "h2", "h3", "h4", "h5", "h6", "2xs"],
      font: ["reply", "serif"],
      container: ["chat", "page"],
    },
    classGroups: {
      "ring-w": [{ ring: ["focus"] }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
