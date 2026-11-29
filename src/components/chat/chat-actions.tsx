"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { PaperclipIcon, XIcon } from "@phosphor-icons/react";
import type { ListedFile } from "@/lib/files/store";
import { Button } from "@/components/ui/button";
import { DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useHeaderSlot } from "@/components/shell/header-slot";
import { useDesktop } from "@/components/use-desktop";
import { useChatFilesStore } from "@/components/files/chat-files";
import { DeleteFileDialog, FileListView, useFileList } from "@/components/files/file-list";
import { useShareAction } from "@/components/share/share-dialog";

const headerButton = "text-muted-foreground hover:text-foreground";

/**
 * The actions of a saved chat. It renders for a chat with no files too, and `children` holds the actions other slices
 * add beside Files, such as Share. It needs no provider and loads nothing until a panel opens.
 */
export function ChatActions({ chatId, children }: { chatId: string; children?: ReactNode }) {
  return (
    <div role="toolbar" aria-label="Chat actions" className="flex items-center gap-1">
      <FilesAction chatId={chatId} />
      {children}
    </div>
  );
}

const displayed = (element: Element | null) => element !== null && element.getClientRects().length > 0;

/**
 * Puts ChatActions in the shell header while it shows, and over the thread's top edge, outside the scrolling messages,
 * when the desktop sidebar hides the header. Unknown until measured, so the server renders nothing here.
 */
export function ChatActionsMount({ chatId, savedIds }: { chatId: string; savedIds: ReadonlySet<string> }) {
  const headerSlot = useHeaderSlot();
  const [place, setPlace] = useState<"header" | "thread" | null>(null);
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
  useLayoutEffect(() => {
    const header = headerSlot?.parentElement ?? null;
    const measure = () => setPlace(headerSlot && displayed(header) ? "header" : "thread");
    measure();
    if (!header) return;
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, [headerSlot]);
  const share = useShareAction(chatId, savedIds);
  const toolbar = <ChatActions chatId={chatId}>{share.button}</ChatActions>;
  let placed: ReactNode = null;
  if (place === "header") placed = box ? createPortal(toolbar, box) : null;
  else if (place === "thread") placed = <div className="absolute top-1.5 right-3 z-10 rounded-lg bg-background">{toolbar}</div>;
  // The session sits beside the toolbar, not in it, so moving the toolbar never remounts an open dialog or its write.
  return (
    <>
      {placed}
      {share.session}
    </>
  );
}

function FilesAction({ chatId }: { chatId: string }) {
  const desktop = useDesktop();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const button = (
    <Button ref={trigger} variant="ghost" size="icon-sm" aria-label="Files" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)} className={headerButton}>
      <PaperclipIcon weight="light" className="size-[18px]" />
    </Button>
  );
  const panel = open ? <FilesPanel chatId={chatId} onNavigate={() => setOpen(false)} /> : null;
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
            className="fixed inset-y-0 right-0 z-50 flex w-[min(24rem,100vw)] flex-col border-l bg-popover text-popover-foreground shadow-float outline-none duration-200 ease-orbit data-[state=closed]:animate-out data-[state=closed]:slide-out-to-right data-[state=open]:animate-in data-[state=open]:slide-in-from-right"
          >
            <div className="flex shrink-0 items-center gap-2 border-b px-4 py-2.5">
              <DialogPrimitive.Title className="min-w-0 flex-1 text-sm font-medium">Files</DialogPrimitive.Title>
              <DialogPrimitive.Close asChild>
                <Button variant="ghost" size="icon-sm" aria-label="Close" className={headerButton}>
                  <XIcon weight="light" className="size-4" />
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

/** The chat's sent files on every branch, newest first. Delete marks every chip of the file as deleted at once. */
function FilesPanel({ chatId, onNavigate }: { chatId: string; onNavigate: () => void }) {
  const files = useChatFilesStore();
  const query = { chat: chatId };
  const { list, load, showMore, drop } = useFileList({ status: "loading", previous: [] });
  const [deleting, setDeleting] = useState<ListedFile | null>(null);
  useEffect(() => load({ chat: chatId }), [chatId, load]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 scrollbar-thin">
      <FileListView
        list={list}
        emptyText="No files"
        filtered={false}
        showChat={false}
        onRetry={() => load(query)}
        onShowMore={() => showMore(query)}
        onDelete={setDeleting}
        onNavigate={onNavigate}
      />
      <DeleteFileDialog
        file={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={(id) => {
          setDeleting(null);
          drop(id);
          files?.markDeleted(id);
        }}
      />
    </div>
  );
}
