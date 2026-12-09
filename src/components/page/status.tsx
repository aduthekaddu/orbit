import { cn } from "@/lib/utils";

/**
 * What a status word says about the thing it names: `idle` (not tested, off), `working` (working, on), `limited` (still
 * works, but less: text search only) or `unreachable` (failing).
 */
export type StatusTone = "idle" | "working" | "limited" | "unreachable";

/**
 * A word with a 6px dot and an 8px gap, never a pill (proto/core/css/settings.css .status). The dot is ink-3 at idle,
 * and success, warning or error by tone. While `busy` it goes neutral and breathes. A word in warning or success stays
 * in secondary ink, because those colors are under 4.5:1 in Light.
 */
export function Status({ tone = "idle", busy, className, children, ...props }: React.HTMLAttributes<HTMLSpanElement> & { tone?: StatusTone; busy?: boolean }) {
  return (
    <span data-slot="status" data-tone={tone} data-busy={busy || undefined} className={cn("text-sm", className)} {...props}>
      <span aria-hidden data-status-dot />
      {children}
    </span>
  );
}
