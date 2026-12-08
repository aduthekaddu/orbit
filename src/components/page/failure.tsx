import { WarningCircleIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * A failure under a row or a list: 12.5/16 error-colored text with a 14px icon, 6px below what it belongs to, no box.
 * `onRetry` adds a Retry button on the line.
 */
export function Alert({ text, onRetry, className }: { text: string; onRetry?: () => void; className?: string }) {
  return (
    <div role="alert" className={cn("mt-1.5 flex min-w-0 gap-1.5 text-meta text-destructive", onRetry ? "items-center" : "items-start", className)}>
      <WarningCircleIcon weight="regular" className={cn("size-3.5 shrink-0", !onRetry && "mt-px")} />
      <span className="min-w-0 flex-1 wrap-anywhere">{text}</span>
      {onRetry ? (
        <Button variant="ghost" size="xs" className="max-sm:min-h-touch" onClick={onRetry}>
          Retry
        </Button>
      ) : null}
    </div>
  );
}
