"use client";

import * as React from "react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { cn } from "@/lib/utils";

// The prototype's timing (proto/core/js/tooltip.js, --delay-tooltip and --warm-tooltip): the first tooltip waits 400ms,
// and one asked for within 300ms of another opens at once. A tooltip is a label the pointer passes through, so it never
// covers the next trigger or holds itself open.
function TooltipProvider({ delayDuration = 400, skipDelayDuration = 300, disableHoverableContent = true, ...props }: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      skipDelayDuration={skipDelayDuration}
      disableHoverableContent={disableHoverableContent}
      {...props}
    />
  );
}

// Controlled so Radix announces an open before rerendering. Uncontrolled, it announces after, and a tooltip
// whose content is still closing hears its own announcement and closes itself.
function Tooltip({ defaultOpen = false, onOpenChange, ...props }: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  const [open, setOpen] = React.useState(defaultOpen);
  return (
    <TooltipPrimitive.Root
      data-slot="tooltip"
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        onOpenChange?.(next);
      }}
      {...props}
    />
  );
}

function TooltipTrigger(props: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}

function TooltipContent({
  className,
  sideOffset = 6,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        // The first fades in over --dur-2 and a warm one (instant-open) does not. The prototype hides a tooltip at once;
        // this keeps a --dur-1 fade-out, during which browse tooltip-refocus brings focus back.
        className={cn(
          "pointer-events-none z-50 w-fit origin-(--radix-tooltip-content-transform-origin) rounded-md bg-popover px-2 py-[0.3125rem] text-meta font-label text-balance text-popover-foreground shadow-tooltip duration-(--dur-2) ease-out data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:duration-(--dur-1) [&_[data-slot=kbd]]:p-0 [&_[data-slot=kbd]]:inset-ring-0",
          className,
        )}
        {...props}
      >
        {children}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
