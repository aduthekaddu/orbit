"use client";

import { useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { ScrollFade } from "@/components/ui/scroll-fade";
import { formatValue as formatCell, type Cell } from "@/lib/genui/format";
import {
  evaluateTableCapabilities,
  nextSortState,
  serializeTableCsv,
  sortKeyOf,
  sortRows,
  type TableDialogState,
  type TableSortState,
} from "@/lib/genui/table-data";
import { cn } from "@/lib/utils";
import { SortHeaderButton, TableActions, TableExpandDialog } from "./table-controls";

export type DataColumn = { label: string; numeric: boolean; format?: (value: Cell) => string };

const UNSORTED: TableSortState = { kind: "unsorted" };

export function DataTable({
  columns,
  rows,
  caption,
  cap = null,
  dense = false,
  inDialog = false,
  shared = false,
}: {
  columns: DataColumn[];
  rows: Cell[][];
  caption?: string | null;
  cap?: number | null;
  dense?: boolean;
  inDialog?: boolean;
  shared?: boolean;
}) {
  const [sort, setSort] = useState<TableSortState>(UNSORTED);
  const [dialog, setDialog] = useState<TableDialogState>({ kind: "closed" });
  const [all, setAll] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);

  const capabilities = evaluateTableCapabilities({
    rowCount: rows.length,
    columnCount: columns.length,
    streaming: false,
    inDialog,
    shared,
  });

  const labels = useMemo(() => columns.map((column) => column.label), [columns]);
  const texts = useMemo(
    () =>
      rows.map((row) =>
        columns.map((column, colIndex) => {
          const value = row[colIndex];
          return value === undefined ? "" : column.format ? column.format(value) : formatCell(value);
        }),
      ),
    [columns, rows],
  );
  const sortKeys = useMemo(() => texts.map((row) => row.map(sortKeyOf)), [texts]);
  const activeSort = capabilities.sort.kind === "allowed" ? sort : UNSORTED;
  const order = useMemo(() => sortRows(sortKeys, activeSort), [sortKeys, activeSort]);

  const capped = cap !== null && rows.length > cap;
  const shown = capped && !all ? order.slice(0, cap) : order;
  const dialogOpen = dialog.kind === "open" && capabilities.expand.kind === "allowed";

  return (
    <div
      data-genui-table
      data-table-sort-refused={capabilities.sort.kind === "refused" ? capabilities.sort.reason : undefined}
      data-table-expand-refused={capabilities.expand.kind === "refused" ? capabilities.expand.reason : undefined}
      className="min-w-0"
    >
      <TableActions
        capabilities={capabilities}
        onExpand={() => setDialog({ kind: "open" })}
        getCsv={() => serializeTableCsv(labels, texts, order)}
        caption={caption}
      />
      {/* The sort buttons hang 6 px past their column; the scroller's padding holds them, so a table that fits never scrolls. */}
      <ScrollFade
        axis="x"
        fade="var(--fig-table-fade, var(--bg-page))"
        className="-mx-1.5"
        scrollerClassName="px-1.5"
        scrollerLabel={caption ?? labels.join(", ").slice(0, 120)}
      >
        <table className="w-full border-separate border-spacing-0 tabular-nums">
          {caption ? <caption className="sr-only">{caption}</caption> : null}
          <thead>
            <tr>
              {columns.map((column, index) => {
                const active = activeSort.kind === "sorted" && activeSort.column === index;
                return (
                  <th
                    key={index}
                    scope="col"
                    aria-sort={active ? activeSort.direction : undefined}
                    className={cn(
                      "h-9 pl-7 text-meta font-ui-strong whitespace-nowrap text-muted-foreground shadow-[inset_0_-1px_0_var(--line-strong)] first:sticky first:left-1.5 first:z-[1] first:bg-(--fig-table-fade,var(--bg-page)) first:pr-3 first:pl-0",
                      column.numeric && index > 0 ? "text-right" : "text-left",
                    )}
                  >
                    {capabilities.sort.kind === "allowed" ? (
                      <SortHeaderButton
                        active={active}
                        direction={active ? activeSort.direction : undefined}
                        alignRight={column.numeric && index > 0}
                        onClick={() => setSort((current) => nextSortState(current, index))}
                      >
                        {column.label}
                      </SortHeaderButton>
                    ) : (
                      column.label
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {shown.map((rowIndex) => (
              <tr key={rowIndex}>
                {columns.map((column, cellIndex) => {
                  const text = texts[rowIndex]?.[cellIndex] ?? "";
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
      {capabilities.expand.kind === "allowed" ? (
        <TableExpandDialog
          open={dialogOpen}
          onOpenChange={(next) => setDialog(next ? { kind: "open" } : { kind: "closed" })}
          title={caption ?? "Table"}
        >
          <DataTable columns={columns} rows={rows} caption={caption} cap={null} dense inDialog shared={shared} />
        </TableExpandDialog>
      ) : null}
    </div>
  );
}
