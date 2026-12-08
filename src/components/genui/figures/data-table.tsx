"use client";

import { ArrowDownIcon, ArrowUpIcon } from "@phosphor-icons/react";
import { useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { ScrollFade } from "@/components/ui/scroll-fade";
import { formatValue as formatCell, type Cell } from "@/lib/genui/format";
import { cn } from "@/lib/utils";

/**
 * The figures' table (proto/core/css/table.css): rules only, a 12.5 header, 14.5 cells in 36 px rows, numbers
 * right-aligned in tabular figures, the first column held while the rest scroll, a sort on a header click. Table draws
 * with it, and so does every figure's Data view. Slice 27 imports it for markdown tables.
 */
export type DataColumn = { label: string; numeric: boolean; format?: (value: Cell) => string };
type Sort = { column: number; direction: 1 | -1 } | null;

function compare(a: Cell | undefined, b: Cell | undefined) {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a ?? "").localeCompare(String(b ?? ""), "en", { numeric: true });
}

export function DataTable({ columns, rows, caption, cap = null, dense = false }: {
  columns: DataColumn[];
  rows: Cell[][];
  caption?: string | null;
  /** Rows shown before Show all; null shows every row. */
  cap?: number | null;
  /** Rows of 40 px for a dialog, 36 in a reply. */
  dense?: boolean;
}) {
  const [sort, setSort] = useState<Sort>(null);
  const [all, setAll] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const sorted = useMemo(() => {
    if (!sort) return rows;
    return rows.map((row, order) => ({ row, order }))
      .sort((a, b) => compare(a.row[sort.column], b.row[sort.column]) * sort.direction || a.order - b.order)
      .map(({ row }) => row);
  }, [rows, sort]);
  const capped = cap !== null && rows.length > cap;
  const shown = capped && !all ? sorted.slice(0, cap) : sorted;
  return (
    <div data-genui-table className="min-w-0">
      {/* The sort buttons hang 6 px past their column; the scroller's padding holds them, so a table that fits never scrolls. */}
      <ScrollFade axis="x" fade="var(--fig-table-fade, var(--bg-page))" className="-mx-1.5" scrollerClassName="px-1.5" scrollerLabel={caption ?? columns.map((column) => column.label).join(", ").slice(0, 120)}>
        <table className="w-full border-separate border-spacing-0 tabular-nums">
          {caption ? <caption className="sr-only">{caption}</caption> : null}
          <thead>
            <tr>
              {columns.map((column, index) => {
                const active = sort?.column === index;
                const Arrow = active && sort?.direction === -1 ? ArrowDownIcon : ArrowUpIcon;
                return (
                  <th
                    key={index}
                    scope="col"
                    aria-sort={active ? (sort?.direction === 1 ? "ascending" : "descending") : undefined}
                    className={cn(
                      "h-9 pl-7 text-meta font-ui-strong whitespace-nowrap text-muted-foreground shadow-[inset_0_-1px_0_var(--line-strong)] first:sticky first:left-1.5 first:z-[1] first:bg-(--fig-table-fade,var(--bg-page)) first:pr-3 first:pl-0",
                      column.numeric && index > 0 ? "text-right" : "text-left",
                    )}
                  >
                    <button
                      type="button"
                      className={cn(
                        "-mx-1.5 inline-flex h-7 items-center gap-1 rounded-sm px-1.5 hover:bg-fill-hover hover:text-foreground pointer-coarse:h-10",
                        column.numeric && index > 0 && "flex-row-reverse",
                        active && "text-foreground",
                      )}
                      onClick={() => setSort(active ? { column: index, direction: sort.direction === 1 ? -1 : 1 } : { column: index, direction: 1 })}
                    >
                      {column.label}
                      <Arrow aria-hidden weight="bold" className={cn("size-3", active ? "opacity-100" : "opacity-0")} />
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {shown.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {columns.map((column, cellIndex) => {
                  const value = row[cellIndex];
                  const text = value === undefined ? "" : column.format ? column.format(value) : formatCell(value);
                  const Tag = cellIndex === 0 ? "th" : "td";
                  return (
                    <Tag
                      key={cellIndex}
                      scope={cellIndex === 0 ? "row" : undefined}
                      className={cn(
                        dense ? "h-10" : "h-9",
                        "pl-7 text-cell font-read whitespace-nowrap shadow-[inset_0_-1px_0_var(--line)] first:sticky first:left-1.5 first:z-[1] first:bg-(--fig-table-fade,var(--bg-page)) first:pr-3 first:pl-0",
                        column.numeric && cellIndex > 0 ? "text-right" : "text-left",
                        cellIndex === 0 ? "text-muted-foreground" : "text-foreground",
                      )}
                    >
                      {/* A first cell wraps inside a bounded width, so the column held still never covers the rest. */}
                      {cellIndex === 0 ? <span className="fig-cell-first">{text}</span> : text}
                    </Tag>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollFade>
      {capped ? (
        <Button
          ref={toggle}
          type="button"
          variant="ghost"
          size="sm"
          className="mt-1 w-full pointer-coarse:h-11"
          onClick={() => {
            if (!all) return setAll(true);
            flushSync(() => setAll(false));
            toggle.current?.scrollIntoView({ block: "nearest" });
          }}
        >
          {all ? "Show fewer" : `Show all ${formatCell(rows.length)} rows`}
        </Button>
      ) : null}
    </div>
  );
}
