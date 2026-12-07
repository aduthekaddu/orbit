"use client";

import * as React from "react";
import * as ToggleGroupPrimitive from "@radix-ui/react-toggle-group";
import { cn } from "@/lib/utils";

// Keys that move Radix's roving focus. In a radio group they also check the item focus lands on. Radix moves focus a
// task after the key, often after the key is up, so the flag lasts until focus lands or another key or a press comes.
const MOVES = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

const MovedByKey = React.createContext<React.RefObject<boolean> | null>(null);

type ToggleGroupProps = Omit<ToggleGroupPrimitive.ToggleGroupSingleProps, "type"> & {
  type?: "single";
  /** Lays the items out in rows of this many. One row by default. */
  columns?: number;
};

/**
 * The prototype's segmented control (proto/core/css/base.css .seg): a track with one thumb under the checked item. The
 * thumb moves by its column and row, set from the checked index, so nothing is measured. A click glides it on the
 * spring; a key moves it at once. Its tertiary edge gives the checked state 3:1 against the track, which the
 * prototype's fill and shadow alone do not.
 */
function ToggleGroup({ className, style, children, columns, value, defaultValue, onValueChange, onKeyDownCapture, onPointerDownCapture, ...props }: ToggleGroupProps) {
  const [uncontrolled, setUncontrolled] = React.useState(defaultValue ?? "");
  const current = value ?? uncontrolled;
  const values = React.Children.toArray(children).flatMap((child) => (React.isValidElement<{ value?: string }>(child) && child.props.value !== undefined ? [child.props.value] : []));
  const index = values.indexOf(current);
  const cols = Math.max(1, Math.min(columns ?? values.length, values.length));
  const movedByKey = React.useRef(false);
  const thumb = {
    "--cols": cols,
    "--rows": Math.max(1, Math.ceil(values.length / cols)),
    "--col": index % cols,
    "--row": Math.floor(index / cols),
  } as React.CSSProperties;
  return (
    <ToggleGroupPrimitive.Root
      type="single"
      data-slot="toggle-group"
      value={current}
      onValueChange={(next) => {
        setUncontrolled(next);
        onValueChange?.(next);
      }}
      onKeyDownCapture={(event) => {
        movedByKey.current = MOVES.has(event.key);
        onKeyDownCapture?.(event);
      }}
      onPointerDownCapture={(event) => {
        movedByKey.current = false;
        onPointerDownCapture?.(event);
      }}
      className={cn(
        "group/toggle-group relative isolate inline-grid w-fit auto-cols-[minmax(0,1fr)] grid-flow-col rounded-md bg-(--seg-track) p-0.5",
        columns && "grid-flow-row grid-cols-[repeat(var(--cols),minmax(0,1fr))]",
        className,
      )}
      style={{ ...thumb, ...style }}
      {...props}
    >
      {index >= 0 ? (
        <span
          aria-hidden
          data-slot="toggle-group-thumb"
          className="pointer-events-none absolute top-0.5 left-0.5 -z-10 h-[calc((100%-0.25rem)/var(--rows))] w-[calc((100%-0.25rem)/var(--cols))] rounded-sm border border-tertiary bg-(--seg-thumb) [box-shadow:var(--seg-thumb-shadow)] [translate:calc(var(--col)*100%)_calc(var(--row)*100%)] transition-[translate] duration-(--dur-snap) ease-snap group-data-[disabled]/toggle-group:opacity-50 in-data-[input=keyboard]:transition-none"
        />
      ) : null}
      <MovedByKey.Provider value={movedByKey}>{children}</MovedByKey.Provider>
    </ToggleGroupPrimitive.Root>
  );
}

function ToggleGroupItem({ className, onFocus, ...props }: React.ComponentProps<typeof ToggleGroupPrimitive.Item>) {
  const movedByKey = React.useContext(MovedByKey);
  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-item"
      onFocus={(event) => {
        onFocus?.(event);
        if (!movedByKey?.current) return;
        movedByKey.current = false;
        if (event.currentTarget.dataset.state !== "on") event.currentTarget.click();
      }}
      className={cn(
        "inline-flex h-6 min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-sm px-2.5 whitespace-nowrap text-meta font-label text-muted-foreground transition-colors duration-(--dur-1) hover:not-disabled:text-foreground focus-visible:outline-offset-0 disabled:cursor-default disabled:text-tertiary data-[state=on]:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
        className,
      )}
      {...props}
    />
  );
}

export { ToggleGroup, ToggleGroupItem };
