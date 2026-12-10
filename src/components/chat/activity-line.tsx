import { cn } from "@/lib/utils";

// The tool line: one line of quiet text with a 14px icon that opens a body in place, the way the reasoning line does
// (proto/core/css/activity.css, docs/slices/29.md). The reasoning line's own rules are the `.act-*` ones in `thread.css`. It has no box and no fill; the label shimmers while a call runs.

/**
 * The line a person taps. Tertiary ink at rest, secondary on hover (a fine pointer) and while open. The look is the
 * `.tool-line` rules of `globals.css`, so the class strings stay out of the chat route's script. A line with no body adds
 * `activityStill` for no hover change.
 */
export const activityLine = "tool-line";

/** A search that finishes becomes a new line. It starts in the running ink and settles to its quiet one over `--dur-settle`. */
export const activitySettle = "tool-line-settle";

/** A `<details>` whose body opens in place: its height travels over `--dur-4` where the browser can animate to `auto`. */
export const activityDetails = "tool-details";

/** A line that is not a button: running, stopped, or with nothing to open. */
export const activityStill = "tool-line-still";

/** The line's colour while its call runs. */
export const activityRunning = "tool-line-running";

/** Open: the line, its count and its caret turn secondary. Needs the `group/line` of a `<details>` above it. */
export const activityOpen = "group-open/line:text-muted-foreground";

/** The `·` that sets a count, or a preview, apart from the label. */
export const activityMark = "tool-mark";

/** The caret turns a quarter over `--dur-4` and takes its colour from the line. */
export const activityCaret = "tool-caret";

/** The body under an open line, hung from a 1px hairline: margin 2 0 8 8, padding-left 16. */
export const activityBody = "tool-body";

/** Reasoning text and the other body text: 14/22 in secondary ink. */
export const activityText = "text-activity text-muted-foreground";

/**
 * The label. While `running` a copy of the text, drawn by `::after`, carries the band of light; the label's own text stays
 * readable under it, in forced colors and in print. The copy fades in and out over `--dur-settle`. Its alt text is empty,
 * so a screen reader reads the label once.
 */
export function ActivityLabel({ text, running, className, ...props }: { text: string; running: boolean; className?: string } & Omit<React.ComponentProps<"span">, "children">) {
  return (
    <span {...props} data-tool-label="" data-text={text} className={cn("tool-label", running && "tool-label-running", className)}>
      {text}
    </span>
  );
}

/** Splits a summary such as `Searched the web, 3 sources` into its label and its count. */
export function splitCount(summary: string): { label: string; count: string | null } {
  const match = /^(.+), (\d+ (?:sources?|results?))$/.exec(summary);
  return match ? { label: match[1], count: match[2] } : { label: summary, count: null };
}
