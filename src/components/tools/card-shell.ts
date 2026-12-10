import { cn } from "@/lib/utils";

// The surface of the code-run card and the MCP card (proto/core/css/reply.css `.code`, docs/slices/29.md): one sunken
// box with a ring of the ink at 5%, a header, and regions on the same surface that a 1px rule sets apart.

/** The sunken surface of a code region: a fill and a 1px inset ring of the ink at 5%, with no border and no shadow. */
export const sunkenSurface = "bg-sunken shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--ink)_5%,transparent)]";

/** One surface: sunken, radius 12. */
export const cardShell = `my-3 min-w-0 max-w-chat rounded-lg first:mt-0 ${sunkenSurface}`;

/** The header: 40 high, 48 on touch, padding 0 6 0 16. It wraps below 360px and the status drops under the title. */
export const cardHeader = "flex min-h-10 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-1 pr-1.5 pl-4 pointer-coarse:min-h-12";

/** A region under the header: the next one hangs from a 1px rule. */
export const cardRule = "border-t border-line";

export type StatusTone = "neutral" | "success" | "error";

const dots: Record<StatusTone, string> = { neutral: "before:bg-tertiary", success: "before:bg-success", error: "before:bg-destructive" };

/** A status as a word after a 6px dot, never a pill (proto/core/css/settings.css `.status`). The dot does not breathe. */
export const cardStatus = (tone: StatusTone, destructiveWord = false) =>
  cn("ml-auto inline-flex min-w-0 items-center gap-2 pr-2.5 text-sm text-muted-foreground before:size-1.5 before:shrink-0 before:rounded-full before:content-['']", dots[tone], destructiveWord && "text-destructive");
