"use client";

import { memo, useEffect, useRef, useState } from "react";
import Link, { type LinkProps } from "next/link";
import { DotsThreeIcon, PencilSimpleIcon, TrashIcon } from "@phosphor-icons/react";
import { afterPaint } from "@/lib/after-paint";
import type { listChats } from "@/lib/messages";
import { cn } from "@/lib/utils";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle, SheetTrigger, useSheetClose } from "@/components/ui/sheet";
import { useLeaving } from "@/components/shell/leaving";
import { useCoarsePointer } from "@/components/use-coarse-pointer";

export type ChatSummary = ReturnType<typeof listChats>[number];

// The stored default title would repeat the New chat button label.
export function chatLabel(title: string) {
  return title === "New chat" ? "Untitled" : title;
}

// The input holds 120 characters, the PATCH limit.
const TITLE_MAX = 120;

type ChatAction = "rename" | "delete";

export type DeleteInput = "keyboard" | "pointer";

// The dropdown and the sheet list the same actions.
const CHAT_ACTIONS = [
  { action: "rename", label: "Rename", Icon: PencilSimpleIcon, className: "" },
  { action: "delete", label: "Delete", Icon: TrashIcon, className: "text-destructive focus:text-destructive" },
] as const satisfies readonly { action: ChatAction; label: string; Icon: typeof TrashIcon; className: string }[];

/** The title a rename sends, or null when the trimmed text is blank or unchanged, so nothing is sent. */
export function renameTitle(current: string, typed: string): string | null {
  const title = typed.trim();
  return title && title !== current ? title : null;
}

/** Focuses a chat's row link in whichever sidebar is on screen: the desktop column or the open drawer. */
export function focusChatRow(id: string) {
  for (const link of document.querySelectorAll<HTMLElement>("[data-chat-link]")) {
    if (link.dataset.chatLink !== id || link.offsetParent === null) continue;
    link.focus();
    return;
  }
}

function RowTrigger({ className, ...props }: React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "mr-0.5 size-7 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-card hover:text-foreground data-[state=open]:grid data-[state=open]:text-foreground pointer-coarse:mr-0 pointer-coarse:grid pointer-coarse:size-11",
        className,
      )}
    >
      <DotsThreeIcon weight="regular" className="size-3.5" />
    </button>
  );
}

export type NavigateEvent = Parameters<NonNullable<LinkProps["onNavigate"]>>[0];

/**
 * The phone menu. Rename and Delete each unmount the sheet, and its history entry must go with it, or Back would stop
 * once more on the chat. Rename waits until the entry is gone. Delete must queue in the click, so a page hidden right
 * after it still sends it. Deleting the open chat opens a draft, and going back would cancel that, so its entry stays.
 */
function SheetActions({ label, active, onChoose, choose, run, noteInput }: {
  label: string;
  active: boolean;
  onChoose: (action: ChatAction) => void;
  choose: (action: ChatAction) => void;
  run: (action: ChatAction) => void;
  noteInput: React.HTMLAttributes<HTMLElement>;
}) {
  const { closeThen, closeNow } = useSheetClose();
  return (
    <div role="menu" aria-label={label} {...noteInput} className="flex flex-col p-2">
      {CHAT_ACTIONS.map(({ action, label: actionLabel, Icon, className }) => (
        <button
          key={action}
          type="button"
          role="menuitem"
          onClick={() => {
            onChoose(action);
            if (action === "rename") closeThen(() => run(action));
            else if (active) choose(action);
            else closeNow(() => choose(action));
          }}
          className={cn(
            "flex min-h-touch cursor-pointer items-center gap-3 rounded-md px-3 text-sm hover:bg-fill-hover focus-visible:bg-fill-selected focus-visible:outline-offset-[-2px]",
            className,
          )}
        >
          <Icon weight="bold" className="size-[18px] shrink-0" />
          {actionLabel}
        </button>
      ))}
    </div>
  );
}

// Memoized, and each row reads its own pending state, so a tap re-renders that row and not the whole list. The handlers
// take the chat, so the sidebar can pass the same functions to every row.
export const ChatRow = memo(function ChatRow({
  chat,
  active,
  onNavigate,
  onRename,
  onDelete,
}: {
  chat: ChatSummary;
  active: boolean;
  onNavigate?: (href: string, event: NavigateEvent) => void;
  onRename: (chat: ChatSummary, title: string) => void;
  onDelete: (chat: ChatSummary, active: boolean, input: DeleteInput) => void;
}) {
  const coarse = useCoarsePointer();
  const [menuOpen, setMenuOpen] = useState(false);
  // A menu closed without an action hands focus back to its button, which must still be on screen by then.
  const [returning, setReturning] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const link = useRef<HTMLAnchorElement>(null);
  // The action picked in the menu, read when the menu returns focus.
  const chosen = useRef<ChatAction | null>(null);
  const chosenBy = useRef<DeleteInput>("pointer");
  // Capture, because a menu item runs its action from its own key handler, before the key bubbles to the menu.
  const noteInput = {
    onKeyDownCapture: () => {
      chosenBy.current = "keyboard";
    },
    onPointerDownCapture: () => {
      chosenBy.current = "pointer";
    },
  };
  // Enter, Escape and blur all end a rename; only the first one counts.
  const ended = useRef(false);
  const refocusLink = useRef(false);
  const label = chatLabel(chat.title);
  const href = `/c/${chat.id}`;
  // The chat is on its way after a tap on this row.
  const pending = useLeaving(href);

  // The menu traps focus while open, so the field takes it once the menu has closed.
  useEffect(() => {
    if (!renaming || menuOpen) return;
    input.current?.focus();
    input.current?.select();
  }, [renaming, menuOpen]);

  useEffect(() => {
    if (renaming || !refocusLink.current) return;
    refocusLink.current = false;
    link.current?.focus();
  }, [renaming]);

  function choose(action: ChatAction) {
    chosen.current = action;
    run(action);
    // Deleting the open chat shows its wait first. The menu closes, and the row with it, after that frame.
    if (action === "delete" && active) afterPaint(() => setMenuOpen(false));
    else setMenuOpen(false);
  }

  function run(action: ChatAction) {
    if (action === "rename") {
      ended.current = false;
      setRenaming(true);
    } else {
      onDelete(chat, active, chosenBy.current);
    }
  }

  function setMenu(open: boolean) {
    if (open) chosenBy.current = "pointer";
    setMenuOpen(open);
    if (!open && chosen.current === null) setReturning(true);
  }

  // Radix returns focus to the trigger. Rename keeps it in the field, and a deleted row has no trigger left.
  function closeAutoFocus(event: Event) {
    // The button stays shown until Radix has focused it, and then focus keeps it shown.
    setReturning(false);
    if (chosen.current === null) return;
    chosen.current = null;
    event.preventDefault();
  }

  function endRename(commit: boolean, refocus: boolean) {
    if (ended.current) return;
    ended.current = true;
    const title = commit ? renameTitle(chat.title, input.current?.value ?? "") : null;
    if (title !== null) onRename(chat, title);
    refocusLink.current = refocus;
    setRenaming(false);
  }

  const trigger = <RowTrigger aria-label={`Actions for ${label}`} className={cn(active || returning ? "grid" : "hidden group-hover/row:grid group-focus-within/row:grid")} />;

  return (
    <div
      data-chat-row={chat.id}
      className={cn(
        "group/row relative flex shrink-0 items-center rounded-md transition-colors",
        // A dialog that closes over the phone drawer restyles every row under it. Rows off screen skip that, so the
        // wait after a palette pick or a delete shows as quickly with hundreds of chats as with a few. The sizes are
        // the link's padding plus its line, and the clip margin keeps the focus ring.
        "[content-visibility:auto] [contain-intrinsic-block-size:auto_--spacing(8)] pointer-coarse:[contain-intrinsic-block-size:auto_--spacing(11)] [overflow-clip-margin:var(--focus-reach)]",
        active
          ? "bg-fill-selected text-foreground before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-brand"
          : cn("text-muted-foreground hover:bg-fill-hover hover:text-foreground", (menuOpen || pending) && "bg-fill-selected text-foreground", pending && "transition-none"),
      )}
    >
      {renaming ? (
        <input
          ref={input}
          aria-label="Chat title"
          data-chat-rename=""
          defaultValue={chat.title === "New chat" ? "" : chat.title}
          placeholder="Untitled"
          maxLength={TITLE_MAX}
          autoComplete="off"
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              endRename(true, true);
            } else if (event.key === "Escape") {
              event.preventDefault();
              endRename(false, true);
            }
          }}
          onBlur={() => endRename(true, false)}
          className="mx-0.5 h-8 min-w-0 flex-1 rounded-md border bg-sunken px-2 text-field text-foreground placeholder:text-muted-foreground pointer-coarse:h-11"
        />
      ) : (
        <Link
          ref={link}
          href={href}
          onNavigate={onNavigate && ((event) => onNavigate(href, event))}
          data-chat-link={chat.id}
          aria-current={active ? "page" : undefined}
          aria-busy={pending || undefined}
          className="min-w-0 flex-1 truncate rounded-md px-2.5 py-1.5 text-sm pointer-coarse:py-3"
        >
          {label}
        </Link>
      )}
      {renaming ? null : coarse ? (
        <Sheet open={menuOpen} onOpenChange={setMenu}>
          <SheetTrigger asChild>{trigger}</SheetTrigger>
          <SheetContent onCloseAutoFocus={closeAutoFocus}>
            <SheetTitle className="truncate px-5 pt-4 pb-1 text-muted-foreground">{label}</SheetTitle>
            <SheetActions label={label} active={active} onChoose={(action) => { chosen.current = action; }} choose={choose} run={run} noteInput={noteInput} />
          </SheetContent>
        </Sheet>
      ) : (
        <DropdownMenu open={menuOpen} onOpenChange={setMenu}>
          <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
          <DropdownMenuContent align="start" onCloseAutoFocus={closeAutoFocus} {...noteInput}>
            {CHAT_ACTIONS.map(({ action, label: actionLabel, Icon }) => (
              <DropdownMenuItem
                key={action}
                onSelect={(event) => {
                  // Radix closes the menu when an item is selected. Deleting the open chat shows its wait first, and `choose` closes the menu after that frame.
                  if (action === "delete" && active) event.preventDefault();
                  choose(action);
                }}
                variant={action === "delete" ? "destructive" : "default"}
              >
                <Icon weight="bold" className="size-4" />
                {actionLabel}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
});
