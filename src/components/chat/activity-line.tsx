import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

// The activity line: one line of quiet text with a 14px icon that opens a body in place. Reasoning and every tool call
// draw it (proto/core/css/activity.css, docs/slices/29.md). It has no box and no fill; the label shimmers while a call runs.

/**
 * The line a person taps. Tertiary ink at rest, secondary on hover (a fine pointer) and while open. The look is the
 * `.act-line` rules of `globals.css`, so the class strings stay out of the chat route's script. A line with no body adds
 * `activityStill` for no hover change.
 */
export const activityLine = "act-line";

/** A line that is not a button: running, stopped, or with nothing to open. */
export const activityStill = "act-line-still";

/** The line's colour while its call runs. */
export const activityRunning = "act-line-running";

/** Open: the line, its count and its caret turn secondary. Needs the `group/line` of a `<details>` above it. */
export const activityOpen = "group-open/line:text-muted-foreground";

/** The `·` that sets a count, or a preview, apart from the label. */
export const activityMark = "act-mark";

/** The caret turns a quarter over `--dur-4` and takes its colour from the line. */
export const activityCaret = "act-caret";

/** The body under an open line, hung from a 1px hairline: margin 2 0 8 8, padding-left 16. */
export const activityBody = "act-body";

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
      className={cn("act-label", running && "act-label-running", className)}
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
