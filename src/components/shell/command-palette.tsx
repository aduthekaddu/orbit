"use client";

import { Fragment, memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import { cn } from "@/lib/utils";
import { Command, defaultFilter } from "cmdk";
import { BrainIcon, ChatCircleIcon, CubeIcon, GearSixIcon, PaperclipIcon, MagnifyingGlassIcon, NotePencilIcon, ShieldCheckIcon, WrenchIcon } from "@phosphor-icons/react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { ScrollFade } from "@/components/ui/scroll-fade";
import { chatLabel, type ChatSummary } from "@/components/chat/chat-row-menu";
import { ShortcutKbd } from "./shortcuts";
import { useLoaded } from "@/lib/request-json";
import type { Role } from "@/lib/session";
import { paletteSearchNotice } from "./palette-search";

// cmdk keeps DOM focus on the search field and marks the highlighted row, so :focus-visible never reaches a row. A row the
// keyboard highlights (data-input on <html>, from InputModality) draws the accent outline inside itself.
const keyboardMark = "in-data-[input=keyboard]:data-[selected=true]:outline-2 in-data-[input=keyboard]:data-[selected=true]:-outline-offset-2 in-data-[input=keyboard]:data-[selected=true]:outline-brand";
const itemClass =
  "flex h-9 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-sm text-muted-foreground select-none data-[selected=true]:bg-fill-selected data-[selected=true]:text-foreground " + keyboardMark;
const groupClass = "[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-meta [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground";

// Chat items use the id as their cmdk value so duplicate titles stay distinct; match on the title alone.
function filter(value: string, search: string, keywords?: string[]) {
  return defaultFilter(keywords?.length ? keywords.join(" ") : value, search);
}

// A snippet arrives as plain text split into parts; `match` marks the words the query found.
const messageHit = z.object({
  chatId: z.string(),
  chatTitle: z.string(),
  messageId: z.string(),
  snippet: z.array(z.object({ text: z.string(), match: z.boolean() })),
});
type MessageHit = z.infer<typeof messageHit>;

// A hit that does not parse is left out instead of failing the whole search.
const searchHits = z.object({ hits: z.array(z.unknown()) }).transform(({ hits }) =>
  hits.flatMap((hit) => {
    const parsed = messageHit.safeParse(hit);
    return parsed.success ? [parsed.data] : [];
  }),
);

function snippetText(snippet: MessageHit["snippet"]) {
  return snippet.map((part) => part.text).join("");
}

// Memoized, so a pick re-renders the palette without its whole chat list, and the page it opens shows its wait at once.
const ChatItem = memo(function ChatItem({ chat, onPick }: { chat: ChatSummary; onPick: (href: string) => void }) {
  return (
    <Command.Item
      value={chat.id}
      keywords={[chatLabel(chat.title)]}
      onSelect={() => onPick(`/c/${chat.id}`)}
      className={cn(itemClass, "[content-visibility:auto] [contain-intrinsic-block-size:auto_--spacing(9)]")}
    >
      <ChatCircleIcon weight="light" className="size-4 shrink-0" />
      <span className="min-w-0 truncate">{chatLabel(chat.title)}</span>
    </Command.Item>
  );
});

export function CommandPalette({
  open,
  onOpenChange,
  chats,
  role,
  hiddenChatIds,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  chats: ChatSummary[];
  role: Role;
  /** Chats deleted or waiting for Undo. Their message hits stay out of the list. */
  hiddenChatIds: ReadonlySet<string>;
  /** Opens a picked page. The palette has closed by then. */
  onPick: (href: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [messageSearch, loadSearch, , resetSearch] = useLoaded<MessageHit[]>({ status: "idle" });
  const hits = messageSearch.status === "done" ? messageSearch.data.filter((hit) => !hiddenChatIds.has(hit.chatId)) : [];
  const notice = paletteSearchNotice(messageSearch.status);

  // The search clears as the palette opens. Clearing it as the palette closes would put every row back while it fades,
  // in the frame that should show a pick's wait.
  const [shown, setShown] = useState(open);
  if (open !== shown) {
    setShown(open);
    if (open) setSearch("");
  }

  useEffect(() => {
    if (!open) return;
    const query = search.trim();
    if (!query) {
      resetSearch();
      return;
    }
    resetSearch({ status: "pending" });
    const timer = window.setTimeout(() => {
      loadSearch(`/api/search?q=${encodeURIComponent(query)}`, {}, searchHits);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [open, search, loadSearch, resetSearch]);

  // Every chat item gets this same function. It calls the latest props, which an item reads only from its events.
  const latest = useRef({ onOpenChange, onPick });
  useLayoutEffect(() => {
    latest.current = { onOpenChange, onPick };
  });
  const [run] = useState(() => (href: string) => {
    latest.current.onOpenChange(false);
    latest.current.onPick(href);
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        variant="calm"
        aria-describedby={undefined}
        className="top-[15vh] w-full max-w-[calc(100%-2rem)] translate-y-0 gap-0 overflow-hidden bg-popover p-0 sm:max-w-xl"
      >
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <Command filter={filter} loop className="min-w-0">
          <div className="flex items-center gap-2.5 border-b px-3.5">
            <MagnifyingGlassIcon weight="light" className="size-4 shrink-0 text-muted-foreground" />
            <Command.Input data-autofocus value={search} onValueChange={setSearch} placeholder="Search" className="h-12 flex-1 bg-transparent text-field outline-none placeholder:text-muted-foreground" />
          </div>
          <ScrollFade axis="y" fade="var(--bg-raised)" scrollerClassName="max-h-[min(24rem,60vh)]">
            <Command.List className="p-1.5">
              {(notice === "empty") && (
                <Command.Empty className="py-8 text-center text-sm text-muted-foreground">No results</Command.Empty>
              )}
              <Command.Group className={groupClass}>
                <Command.Item value="New chat" onSelect={() => run("/new")} className={itemClass}>
                  <NotePencilIcon weight="light" className="size-4" />
                  <span className="flex-1">New chat</span>
                  <ShortcutKbd name="newChat" />
                </Command.Item>
                <Command.Item value="Settings" onSelect={() => run("/settings")} className={itemClass}>
                  <GearSixIcon weight="light" className="size-4" />
                  Settings
                </Command.Item>
                <Command.Item value="Memory" onSelect={() => run("/memory")} className={itemClass}>
                  <BrainIcon weight="light" className="size-4" />
                  Memory
                </Command.Item>
                <Command.Item value="Tools" onSelect={() => run("/tools")} className={itemClass}>
                  <WrenchIcon weight="light" className="size-4" />
                  Tools
                </Command.Item>
                <Command.Item value="Artifacts" onSelect={() => run("/artifacts")} className={itemClass}>
                  <CubeIcon weight="light" className="size-4" />
                  Artifacts
                </Command.Item>
                <Command.Item value="Files" onSelect={() => run("/files")} className={itemClass}>
                  <PaperclipIcon weight="light" className="size-4" />
                  Files
                </Command.Item>
                {role === "admin" ? (
                  <Command.Item value="Admin" onSelect={() => run("/admin")} className={itemClass}>
                    <ShieldCheckIcon weight="light" className="size-4" />
                    Admin
                  </Command.Item>
                ) : null}
              </Command.Group>
              {chats.length > 0 && (
                <Command.Group heading="Chats" className={groupClass}>
                  {chats.map((chat) => (
                    <ChatItem key={chat.id} chat={chat} onPick={run} />
                  ))}
                </Command.Group>
              )}
              {hits.length > 0 && (
                <Command.Group heading="Messages" className={groupClass}>
                  {hits.map((hit) => (
                    <Command.Item
                      key={hit.messageId}
                      value={hit.messageId}
                      keywords={[chatLabel(hit.chatTitle), snippetText(hit.snippet), search]}
                      onSelect={() => run(`/c/${hit.chatId}?m=${encodeURIComponent(hit.messageId)}`)}
                      className={"flex cursor-pointer items-start gap-2.5 rounded-md px-2.5 py-1.5 text-sm text-muted-foreground select-none data-[selected=true]:bg-fill-selected data-[selected=true]:text-foreground " + keyboardMark}
                    >
                      <ChatCircleIcon weight="light" className="mt-0.5 size-4 shrink-0" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{chatLabel(hit.chatTitle)}</span>
                        <span className="block truncate">
                          {hit.snippet.map((part, index) =>
                            part.match ? (
                              <mark key={index} className="bg-transparent font-medium text-foreground">
                                {part.text}
                              </mark>
                            ) : (
                              <Fragment key={index}>{part.text}</Fragment>
                            ),
                          )}
                        </span>
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {notice === "failed" && <p className="py-8 text-center text-sm text-destructive">Could not search</p>}
            </Command.List>
          </ScrollFade>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
