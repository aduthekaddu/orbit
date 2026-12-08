"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { cn } from "@/lib/utils";
import { DialogOverlay, DialogPortal, focusContentOnOpen } from "./dialog";
import { useBackLayer } from "./use-back-layer";

const SheetLayer = React.createContext<ReturnType<typeof useBackLayer> | null>(null);

type SheetProps = Omit<React.ComponentProps<typeof DialogPrimitive.Root>, "open" | "onOpenChange"> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

// A sheet covers the page on a phone, so Back closes it. See useBackLayer.
function Sheet({ open, onOpenChange, ...props }: SheetProps) {
  const layer = useBackLayer(open, onOpenChange);
  return (
    <SheetLayer.Provider value={layer}>
      <DialogPrimitive.Root data-slot="sheet" open={open} onOpenChange={onOpenChange} {...props} />
    </SheetLayer.Provider>
  );
}

/** `closeThen` and `closeNow` for the sheet this sits in. See useBackLayer. */
function useSheetClose(): Pick<ReturnType<typeof useBackLayer>, "closeThen" | "closeNow"> {
  const layer = React.useContext(SheetLayer);
  if (!layer) throw new Error("useSheetClose needs a Sheet");
  return layer;
}

function SheetTrigger(props: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="sheet-trigger" {...props} />;
}

function SheetTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title data-slot="sheet-title" className={cn("text-sm font-label", className)} {...props} />;
}

// A bottom sheet for phones, built like the chat drawer: Radix Dialog content pinned to the bottom edge. It has the
// dialog's surface and slides on the move curve, in over --dur-5 and out over --dur-4.
function SheetContent({ className, children, onOpenAutoFocus, ...props }: Omit<React.ComponentProps<typeof DialogPrimitive.Content>, "onClickCapture">) {
  const followLink = React.useContext(SheetLayer)?.followLink;
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="sheet-content"
        aria-describedby={undefined}
        onClickCapture={followLink}
        onOpenAutoFocus={focusContentOnOpen(onOpenAutoFocus)}
        className={cn(
          "fixed inset-x-0 bottom-0 z-50 flex max-h-sheet-height flex-col rounded-t-xl bg-card pb-[env(safe-area-inset-bottom)] text-card-foreground shadow-float outline-none duration-(--dur-5) ease-move data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-bottom data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:slide-out-to-bottom data-[state=closed]:duration-(--dur-4)",
          className,
        )}
        {...props}
      >
        {children}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

export { Sheet, SheetContent, SheetTitle, SheetTrigger, useSheetClose };
