"use client";

import { ArrowDownIcon, ArrowUpIcon } from "@phosphor-icons/react";
import { changeDirection, changeToneOf, formatChange, formatValue, type Cell, type ChangeFormat, type ChangeTone } from "@/lib/genui/format";

// Status colors mark with an icon and never color running text: a change is its arrow in the status color and its
// signed number in the secondary ink, since light success and warning are under 4.5:1 as text.
const ARROW_COLOR: Record<ChangeTone, string> = { positive: "text-success", negative: "text-destructive", neutral: "text-tertiary" };

/** One labeled number (docs/slices/25.md, "Mapping that keeps the old eight rendering"). */
export function MetricView({ label, value, hint, change, changeFormat, changeTone }: {
  label: string;
  value: Cell;
  hint?: string | null;
  change?: number | null;
  changeFormat?: ChangeFormat | null;
  changeTone?: ChangeTone | null;
}) {
  const moved = typeof change === "number";
  const tone = moved ? changeToneOf(change, changeTone) : "neutral";
  const direction = moved ? changeDirection(change) : "flat";
  const Arrow = direction === "up" ? ArrowUpIcon : direction === "down" ? ArrowDownIcon : null;
  return (
    <div data-metric className="min-w-0">
      <p className="text-meta break-words text-muted-foreground">{label}</p>
      <p data-metric-value className="mt-1 text-h1 break-words text-foreground tabular-nums">{formatValue(value)}</p>
      {moved || hint ? (
        <p className="mt-1 flex flex-wrap items-center gap-x-2 text-meta">
          {moved ? (
            <span data-change data-tone={tone} className="inline-flex items-center gap-1 tabular-nums">
              {Arrow ? <Arrow data-arrow={direction} weight="bold" aria-hidden className={`size-3 ${ARROW_COLOR[tone]}`} /> : null}
              <span data-change-value className="text-muted-foreground">{formatChange(change, changeFormat ?? "number")}</span>
            </span>
          ) : null}
          {hint ? <span className="break-words text-tertiary">{hint}</span> : null}
        </p>
      ) : null}
    </div>
  );
}
