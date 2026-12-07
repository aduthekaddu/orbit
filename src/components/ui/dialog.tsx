"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { XIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { buttonVariants } from "./button";

// The prototype's dialogs (proto/core/css/overlays.css): the large .dlg comes in over --dur-5 and leaves over --dur-4;
// the calm .dlg-confirm, for a confirm or the palette, comes in over --dur-3 and leaves over --dur-3-out. Both grow
// from 0.96 behind a scrim with no blur.
type DialogVariant = "default" | "calm";

function Dialog(props: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger(props: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal(props: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose(props: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({ className, variant = "default", ...props }: React.ComponentProps<typeof DialogPrimitive.Overlay> & { variant?: DialogVariant }) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-overlay duration-(--dur-5) ease-out-strong data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:duration-(--dur-4) data-[state=closed]:ease-out",
        variant === "calm" && "duration-(--dur-3) data-[state=closed]:duration-(--dur-3-out)",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Radix focuses the first focusable element on open. A tooltip button there opens its tooltip uninvited, and a
 * field in a phone sheet opens the keyboard. So focus goes to the control marked `data-autofocus`, else to the
 * content, unless the caller's handler prevented it. React's `autoFocus` focuses before the focus trap starts, so a
 * Select that closes as the dialog opens takes focus back out of the dialog.
 */
function focusContentOnOpen(onOpenAutoFocus?: (event: Event) => void) {
  return (event: Event) => {
    onOpenAutoFocus?.(event);
    if (event.defaultPrevented) return;
    event.preventDefault();
    const content = event.currentTarget as HTMLElement;
    const target = content.querySelector<HTMLElement>("[data-autofocus]") ?? content;
    target.focus();
    if (target instanceof HTMLInputElement) target.select();
  };
}

/**
 * Radix gives focus back to a `DialogTrigger` on close, and leaves it on the body for a dialog opened another way. So
 * close gives focus back to the element that had it when the dialog opened, unless the caller's handler prevented it.
 * Radix focuses the trigger after this handler runs, so a dialog with a trigger still ends on its trigger.
 */
function DialogContent({
  className,
  children,
  variant = "default",
  showCloseButton = variant === "default",
  onOpenAutoFocus,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & { variant?: DialogVariant; showCloseButton?: boolean }) {
  const opener = React.useRef<Element | null>(null);
  const focusOnOpen = focusContentOnOpen(onOpenAutoFocus);
  return (
    <DialogPortal>
      <DialogOverlay variant={variant} />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        data-variant={variant}
        onOpenAutoFocus={(event) => {
          opener.current = document.activeElement;
          focusOnOpen(event);
        }}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          if (event.defaultPrevented || (document.activeElement && document.activeElement !== document.body)) return;
          if (opener.current instanceof HTMLElement && opener.current.isConnected) opener.current.focus();
        }}
        className={cn(
          "fixed top-1/2 left-1/2 z-50 grid w-full grid-cols-1 -translate-x-1/2 -translate-y-1/2 rounded-xl bg-card text-card-foreground shadow-float outline-none duration-(--dur-5) ease-out-strong data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-96 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-96 data-[state=closed]:duration-(--dur-4) data-[state=closed]:ease-out",
          variant === "calm"
            ? "max-h-[calc(100dvh-2rem)] w-[min(25rem,100vw-2rem)] overflow-y-auto px-5 pt-5 pb-4 duration-(--dur-3) data-[state=closed]:duration-(--dur-3-out)"
            : "max-w-[calc(100%-2rem)] gap-4 p-6 sm:max-w-lg",
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close data-slot="dialog-close" className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "absolute top-[1.125rem] right-3")}>
            <XIcon weight="bold" className="size-4" />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-header" className={cn("flex flex-col gap-1.5 text-left", className)} {...props} />;
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn("flex flex-wrap items-center justify-end gap-2 in-data-[variant=calm]:mt-5", className)}
      {...props}
    />
  );
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-dialog font-title text-foreground in-data-[variant=calm]:text-confirm", className)}
      {...props}
    />
  );
}

function DialogDescription({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
  focusContentOnOpen,
};
