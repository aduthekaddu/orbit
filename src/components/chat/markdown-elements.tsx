"use client";

import { createContext, useContext, useMemo, useState, type ComponentProps } from "react";
import { SortHeaderButton, TableActions, TableExpandDialog } from "@/components/genui/figures/table-controls";
import { ScrollFade } from "@/components/ui/scroll-fade";
import {
  evaluateTableCapabilities,
  nextSortState,
  serializeTableCsv,
  sortKeyOf,
  sortRows,
  type TableDialogState,
  type TableHostValue,
  type TableSortState,
} from "@/lib/genui/table-data";
import { extractMarkdownTable, imageLinkLabel, type MarkdownTableData } from "@/lib/genui/table-markdown";
import { cn } from "@/lib/utils";

// Each element's look comes from .reply-prose in src/app/thread.css (proto/core/css/reply.css): the spacing between
// blocks is one rule on the root, so no element carries margins of its own and plain elements need no component.

const InLink = createContext(false);

export const TableHost = createContext<TableHostValue>({ shared: false, streaming: false });

const UNSORTED: TableSortState = { kind: "unsorted" };

// react-markdown empties the URL of an unsafe scheme, such as javascript:, so that link keeps only its text.
function Link({ node: _node, className, href, ...props }: ComponentProps<"a"> & { node?: unknown }) {
  if (!href) return <>{props.children}</>;
  return (
    <InLink.Provider value={true}>
      <a
        href={href}
        target="_blank"
        rel="noreferrer noopener"
        className={className}
        {...props}
      />
    </InLink.Provider>
  );
}

function ImageLink({ src, alt, title }: ComponentProps<"img">) {
  const inLink = useContext(InLink);
  const href = typeof src === "string" && src ? src : undefined;
  const label = imageLinkLabel({ alt, src });
  if (!href || inLink) return label;
  return <Link href={href} title={title}>{label}</Link>;
}

function MarkdownTableView({
  data,
  className,
  inDialog,
  shared,
  streaming,
}: {
  data: MarkdownTableData;
  className?: string;
  inDialog: boolean;
  shared: boolean;
  streaming: boolean;
}) {
  const [sort, setSort] = useState<TableSortState>(UNSORTED);
  const [dialog, setDialog] = useState<TableDialogState>({ kind: "closed" });

  const capabilities = evaluateTableCapabilities({
    rowCount: data.rows.length,
    columnCount: data.columns.length,
    streaming,
    inDialog,
    shared,
  });

  const labels = useMemo(() => data.columns.map((column) => column.label), [data.columns]);
  const texts = useMemo(() => data.rows.map((row) => row.map((cell) => cell.text)), [data.rows]);
  const sortKeys = useMemo(() => texts.map((row) => row.map(sortKeyOf)), [texts]);
  const activeSort = capabilities.sort.kind === "allowed" ? sort : UNSORTED;
  const order = useMemo(() => sortRows(sortKeys, activeSort), [sortKeys, activeSort]);
  const dialogOpen = dialog.kind === "open" && capabilities.expand.kind === "allowed";

  return (
    <div
      className="md-table"
      data-table-sort-refused={capabilities.sort.kind === "refused" ? capabilities.sort.reason : undefined}
      data-table-expand-refused={capabilities.expand.kind === "refused" ? capabilities.expand.reason : undefined}
    >
      <TableActions
        capabilities={capabilities}
        onExpand={() => setDialog({ kind: "open" })}
        getCsv={() => serializeTableCsv(labels, texts, order)}
        caption={null}
      />
      <ScrollFade
        axis="x"
        fade="var(--table-fade, var(--bg-page))"
        data-table-fade=""
        scrollerLabel="Table"
        scrollerClassName="rounded-[2px] focus-visible:outline-offset-4"
      >
        <table className={className}>
          <thead>
            <tr>
              {data.columns.map((column, index) => {
                const active = activeSort.kind === "sorted" && activeSort.column === index;
                const alignRight = column.style?.textAlign === "right" || column.align === "right";
                const alignCenter = column.style?.textAlign === "center" || column.align === "center";
                return (
                  <th
                    key={index}
                    scope="col"
                    style={column.style}
                    align={column.align}
                    aria-sort={active ? activeSort.direction : undefined}
                  >
                    {capabilities.sort.kind === "allowed" ? (
                      <SortHeaderButton
                        active={active}
                        direction={active ? activeSort.direction : undefined}
                        alignRight={alignRight}
                        className={cn(
                          "md-table-sort mr-0",
                          index === 0
                            ? "ml-0 pl-0"
                            : alignRight
                              ? "ml-0 pr-0"
                              : alignCenter
                                ? "ml-0"
                                : undefined,
                        )}
                        onClick={() => setSort((current) => nextSortState(current, index))}
                      >
                        {column.node}
                      </SortHeaderButton>
                    ) : (
                      column.node
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {order.map((rowIndex) => (
              <tr key={rowIndex}>
                {data.rows[rowIndex].map((cell, colIndex) => (
                  <td key={colIndex} style={cell.style} align={cell.align}>
                    {cell.node}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollFade>
      {capabilities.expand.kind === "allowed" ? (
        <TableExpandDialog
          open={dialogOpen}
          onOpenChange={(next) => setDialog(next ? { kind: "open" } : { kind: "closed" })}
          title="Table"
        >
          <MarkdownTableView data={data} className={className} inDialog shared={shared} streaming={false} />
        </TableExpandDialog>
      ) : null}
    </div>
  );
}

// A table scrolls sideways in its own box, rules only, with the first column held (proto/core/css/table.css). The
// scroller takes keyboard focus, so a reader without a pointer can scroll it; its outline sits 4px out, in the gutter.
function Table({ node: _node, className, children, ...props }: ComponentProps<"table"> & { node?: unknown }) {
  const host = useContext(TableHost);
  const extracted = extractMarkdownTable(children);
  if (!extracted) {
    return (
      <div className="md-table">
        <ScrollFade axis="x" fade="var(--table-fade, var(--bg-page))" data-table-fade="" scrollerLabel="Table" scrollerClassName="rounded-[2px] focus-visible:outline-offset-4">
          <table className={className} {...props}>{children}</table>
        </ScrollFade>
      </div>
    );
  }
  return <MarkdownTableView data={extracted} className={className} inDialog={false} shared={host.shared} streaming={host.streaming} />;
}

// The bullets are drawn by thread.css, which sets list-style: none; Safari then stops announcing the list, so the role is explicit.
function BulletList({ node: _node, ...props }: ComponentProps<"ul"> & { node?: unknown }) {
  return <ul role="list" {...props} />;
}

/** How a reply's Markdown looks, without code blocks, for the chat and for a shared copy alike. */
export const markdownElements = { a: Link, img: ImageLink, table: Table, ul: BulletList };
