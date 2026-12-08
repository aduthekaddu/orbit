"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { FolderSimpleIcon, XIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { headerButton, headerIcon, useHeaderSlot } from "@/components/shell/header-slot";
import { useDesktop } from "@/components/use-desktop";
import { useShareAction } from "@/components/share/share-dialog";
import { FeatureBoundary, lazyFeature } from "@/components/lazy-feature";

// The file list and its delete dialog load the first time Files opens.
const filesPanel = lazyFeature(() => import("@/components/files/chat-files-panel").then((module) => module.ChatFilesPanel));

/**
 * The actions of a saved chat. It renders for a chat with no files too, and `children` holds the actions other slices
 * add beside Files, such as Share. It needs no provider and loads nothing until a panel opens.
 */
export function ChatActions({ chatId, children }: { chatId: string; children?: ReactNode }) {
  return (
    <div role="toolbar" aria-label="Chat actions" className="flex items-center gap-0.5">
      {children}
      <FilesAction chatId={chatId} />
    </div>
  );
}

/** Puts ChatActions in the shell header. The server renders nothing here, because the header slot exists only in the browser. */
export function ChatActionsMount({ chatId, savedIds }: { chatId: string; savedIds: ReadonlySet<string> }) {
  const headerSlot = useHeaderSlot();
  // The toolbar's own box leads the slot, so it keeps its place before Prompts however the two mount.
  const [box, setBox] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!headerSlot) return;
    const element = document.createElement("div");
    element.className = "contents";
    headerSlot.prepend(element);
    setBox(element);
    return () => {
      element.remove();
      setBox(null);
    };
  }, [headerSlot]);
  const share = useShareAction(chatId, savedIds);
  // The session sits beside the toolbar, not in it, so a remount of the toolbar never remounts an open dialog or its write.
  return (
    <>
      {box ? createPortal(<ChatActions chatId={chatId}>{share.button}</ChatActions>, box) : null}
      {share.session}
    </>
  );
}

function FilesAction({ chatId }: { chatId: string }) {
  const desktop = useDesktop();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const button = (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button ref={trigger} variant="ghost" size="icon" aria-label="Files" aria-haspopup="dialog" aria-expanded={open} onPointerEnter={filesPanel.preload} onFocus={filesPanel.preload} onClick={() => setOpen(true)} className={headerButton}>
          <FolderSimpleIcon weight="bold" className={headerIcon} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">Files in this chat</TooltipContent>
    </Tooltip>
  );
  const panel = open ? (
    <FeatureBoundary>
      <filesPanel.Feature chatId={chatId} onNavigate={() => setOpen(false)} />
    </FeatureBoundary>
  ) : null;
  if (!desktop) {
    return (
      <>
        {button}
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent onCloseAutoFocus={(event) => { event.preventDefault(); trigger.current?.focus(); }}>
            <SheetTitle className="px-4 pt-4 pb-2">Files</SheetTitle>
            {panel}
          </SheetContent>
        </Sheet>
      </>
    );
  }
  return (
    <>
      {button}
      <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
        <DialogPortal>
          {/* The panel sits beside the chat, so the chat, an open artifact, and the prompt stay readable behind it. */}
          <DialogOverlay className="bg-transparent backdrop-blur-none" />
          <DialogPrimitive.Content
            aria-describedby={undefined}
            onCloseAutoFocus={(event) => { event.preventDefault(); trigger.current?.focus(); }}
            className="fixed inset-y-0 right-0 z-50 flex w-[min(24rem,100vw)] flex-col border-l bg-popover text-popover-foreground shadow-float outline-none duration-200 ease-out data-[state=closed]:animate-out data-[state=closed]:slide-out-to-right data-[state=open]:animate-in data-[state=open]:slide-in-from-right"
          >
            <div className="flex shrink-0 items-center gap-2 border-b px-4 py-2.5">
              <DialogPrimitive.Title className="min-w-0 flex-1 text-sm font-medium">Files</DialogPrimitive.Title>
              <DialogPrimitive.Close asChild>
                <Button variant="ghost" size="icon" aria-label="Close">
                  <XIcon weight="bold" className="size-4" />
                </Button>
              </DialogPrimitive.Close>
            </div>
            {panel}
          </DialogPrimitive.Content>
        </DialogPortal>
      </DialogPrimitive.Root>
    </>
  );
}
