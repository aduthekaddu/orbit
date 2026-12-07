"use client";

import type { ReactNode, RefObject } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { lazyFeature } from "@/components/lazy-feature";
import { useDesktop } from "@/components/use-desktop";

// The link panel and the preview, with its markdown renderer, load when Share first opens.
export const shareView = lazyFeature(() => import("./share-view").then((module) => module.ShareFlowView));

/** The dialog on a desktop, the sheet on a phone, with the title. The session fills it, or a loading state while the session's code downloads. */
export function ShareFrame({ open, onOpenChange, trigger, children }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
}) {
  const desktop = useDesktop();
  const restoreFocus = (event: Event) => {
    event.preventDefault();
    trigger.current?.focus();
  };
  return desktop ? (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={restoreFocus}
        className="flex h-share-dialog-height flex-col gap-0 p-0 sm:max-w-[min(var(--container-share-dialog),calc(100%-var(--spacing)*8))]"
      >
        <div className="flex shrink-0 items-center px-6 pt-5 pb-4">
          <DialogTitle className="pr-8">Share chat</DialogTitle>
        </div>
        {children}
      </DialogContent>
    </Dialog>
  ) : (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent onCloseAutoFocus={restoreFocus} className="h-sheet-height">
        <div className="flex shrink-0 items-center px-4 pt-4 pb-3">
          <SheetTitle>Share chat</SheetTitle>
        </div>
        {children}
      </SheetContent>
    </Sheet>
  );
}
