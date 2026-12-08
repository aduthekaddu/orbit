import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

// The activity line: one line of quiet text with a 14px icon that opens a body in place. Reasoning and every tool call
// draw it (proto/core/css/activity.css, docs/slices/29.md). It has no box and no fill; the label shimmers while a call runs.

/**
 * The line a person taps. Tertiary ink at rest, secondary on hover (a fine pointer) and while open. A line with no body
 * adds `activityStill` for no hover change.
 */
export const activityLine =
  "relative flex min-h-7 w-fit max-w-full min-w-0 cursor-pointer list-none items-center gap-2 rounded-sm py-0 pr-1.5 pl-0.5 text-activity text-tertiary select-none transition-colors duration-(--dur-settle) ease-out pointer-coarse:min-h-11 hover:text-muted-foreground hover:duration-(--dur-1) [&::-webkit-details-marker]:hidden";

/** A line that is not a button: running, stopped, or with nothing to open. */
export const activityStill = "cursor-default hover:text-tertiary";

/** The line's colour while its call runs. */
export const activityRunning = "text-muted-foreground hover:text-muted-foreground";

/** Open: the line, its count and its caret turn secondary. Needs the `group/line` of a `<details>` above it. */
export const activityOpen = "group-open/line:text-muted-foreground";

/** The `·` that sets a count, or a preview, apart from the label. */
export const activityMark = "whitespace-nowrap before:mr-1.5 before:-ml-0.5 before:content-['·']";

/** The caret turns a quarter over `--dur-4` and takes its colour from the line. */
export const activityCaret =
  "-ml-0.5 size-3 shrink-0 [transition:rotate_var(--dur-4)_var(--ease-out),color_var(--dur-1)_var(--ease-out)]";

/** The body under an open line, hung from a 1px hairline: margin 2 0 8 8, padding-left 16. */
export const activityBody = "mt-0.5 mb-2 ml-2 min-w-0 pl-4 shadow-[inset_1px_0_0_var(--line)]";

/** Reasoning text and the other body text: 14/22 in secondary ink. */
export const activityText = "text-activity text-muted-foreground";

/**
 * The label. While `running` a copy of the text, drawn by `::after`, carries the band of light; the label's own text stays
 * readable under it, in forced colors and in print. The copy fades in and out over `--dur-settle`. Its alt text is empty,
 * so a screen reader reads the label once.
 */
export function ActivityLabel({ text, running, className, children, ...props }: { text: string; running: boolean; className?: string; children?: ReactNode } & Omit<React.ComponentProps<"span">, "children">) {
  return (
    <span
      data-tool-label=""
      data-text={text}
      className={cn(
        "relative min-w-0 truncate after:pointer-events-none after:absolute after:inset-0 after:content-[attr(data-text)_/_''] after:whitespace-nowrap after:opacity-0 after:transition-opacity after:duration-(--dur-settle) forced-colors:after:hidden print:after:hidden",
        running && "after:shimmer-text after:opacity-100",
        className,
      )}
      {...props}
    >
      {children ?? text}
    </span>
  );
}

/** Splits a summary such as `Searched the web, 3 sources` into its label and its count. */
export function splitCount(summary: string): { label: string; count: string | null } {
  const match = /^(.+), (\d+ (?:sources?|results?))$/.exec(summary);
  return match ? { label: match[1], count: match[2] } : { label: summary, count: null };
}
