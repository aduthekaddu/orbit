"use client";

import * as React from "react";
import * as ToggleGroupPrimitive from "@radix-ui/react-toggle-group";
import { cn } from "@/lib/utils";

// Keys that move Radix's roving focus. In a radio group they also check the item focus lands on. Radix moves focus a
// task after the key, often after the key is up, so the flag lasts until focus lands or another key or a press comes.
const MOVES = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

type ToggleGroupProps = Omit<ToggleGroupPrimitive.ToggleGroupSingleProps, "type" | "value" | "defaultValue"> & {
  type?: "single";
  value: string;
  /** Lays the items out in rows of this many. One row by default. */
  columns?: number;
};

/**
 * The prototype's segmented control (proto/core/css/base.css .seg): a track with one thumb over the checked item's cell.
 * The mark is an ink line under that item's label, drawn on the thumb's ::after, where the prototype has a chip. The
 * thumb's look and motion are CSS (`[data-slot="toggle-group-thumb"]` in globals.css), placed by its column and row,
 * which come from the checked index, so nothing is measured.
 * Labels are one line, a caller sets the row gap of a `columns` group with `--seg-row-gap`, and a caller must not style the
 * thumb or draw its own selected fill on an item.
 */
function ToggleGroup({ className, style, children, columns, value, onKeyDownCapture, onPointerDownCapture, onFocus, ...props }: ToggleGroupProps) {
  const values = React.Children.toArray(children).flatMap((child) => (React.isValidElement<{ value?: string }>(child) && child.props.value !== undefined ? [child.props.value] : []));
  const index = values.indexOf(value);
  const cols = Math.max(1, Math.min(columns ?? values.length, values.length));
  const movedByKey = React.useRef(false);
  const place = { "--cols": cols, "--rows": Math.ceil(values.length / cols) || 1, "--col": index % cols, "--row": Math.floor(index / cols) } as React.CSSProperties;
  return (
    <ToggleGroupPrimitive.Root
      type="single"
      data-slot="toggle-group"
      value={value}
      onKeyDownCapture={(event) => {
        // Radix ignores an arrow key held with a modifier, so only a plain one moves focus on its own.
        movedByKey.current = MOVES.has(event.key) && !(event.ctrlKey || event.metaKey || event.altKey || event.shiftKey);
        onKeyDownCapture?.(event);
      }}
      onPointerDownCapture={(event) => {
        movedByKey.current = false;
        onPointerDownCapture?.(event);
      }}
      onFocus={(event) => {
        onFocus?.(event);
        if (!movedByKey.current) return;
        movedByKey.current = false;
        if (event.target.dataset.slot === "toggle-group-item" && event.target.dataset.state === "off") event.target.click();
      }}
      className={cn(
        "relative isolate inline-grid w-fit auto-cols-[minmax(0,1fr)] grid-flow-col rounded-md bg-(--seg-track) p-0.5",
        columns && "grid-flow-row grid-cols-[repeat(var(--cols),minmax(0,1fr))]",
        className,
      )}
      style={{ ...place, ...style }}
      {...props}
    >
      {index >= 0 ? <span aria-hidden data-slot="toggle-group-thumb" /> : null}
      {children}
    </ToggleGroupPrimitive.Root>
  );
}

function ToggleGroupItem({ className, ...props }: React.ComponentProps<typeof ToggleGroupPrimitive.Item>) {
  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-item"
      className={cn("[&_svg:not([class*='size-'])]:size-3.5", className)}
      {...props}
    />
  );
}

export { ToggleGroup, ToggleGroupItem };
