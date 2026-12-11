"use client";

import { Fragment, memo, useEffect, useLayoutEffect, useRef } from "react";
import { z } from "zod";
import { cn } from "@/lib/utils";
import { Command, defaultFilter } from "cmdk";
import { BooksIcon, BrainIcon, ChatCircleIcon, CubeIcon, GearSixIcon, NotePencilIcon, ShieldCheckIcon, SlidersHorizontalIcon } from "@phosphor-icons/react";
import { ScrollFade } from "@/components/ui/scroll-fade";
import { chatLabel, type ChatSummary } from "@/components/chat/chat-row-menu";
import { ShortcutKbd } from "./shortcuts";
import { useLoaded } from "@/lib/request-json";
import type { Role } from "@/lib/session";
import { enterReady, paletteSearchNotice } from "./palette-search";
import { SearchRow, searchField } from "./command-palette";

// cmdk keeps DOM focus on the search field and marks the highlighted row, so :focus-visible never reaches a row. A row the
// keyboard highlights (data-input on <html>, from InputModality) draws the accent outline inside itself.
const keyboardMark = "in-data-[input=keyboard]:data-[selected=true]:outline-2 in-data-[input=keyboard]:data-[selected=true]:-outline-offset-2 in-data-[input=keyboard]:data-[selected=true]:outline-brand";
// proto/core/css/overlays.css .pal-row and .pal-label: 40px rows (44 on touch) in ink with secondary icons, 12/16 labels.
const itemClass =
  "flex h-10 cursor-pointer items-center gap-3 rounded-md px-2.5 text-sm text-foreground select-none pointer-coarse:h-11 data-[selected=true]:bg-fill-selected [&_svg]:text-muted-foreground " + keyboardMark;
const groupClass = "[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[length:max(0.75rem,12px)] [&_[cmdk-group-heading]]:leading-4 [&_[cmdk-group-heading]]:font-label [&_[cmdk-group-heading]]:text-tertiary";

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
      className={cn(itemClass, "[content-visibility:auto] [contain-intrinsic-block-size:auto_--spacing(10)]")}
    >
      <ChatCircleIcon weight="bold" className="size-4 shrink-0" />
      <span className="min-w-0 truncate">{chatLabel(chat.title)}</span>
    </Command.Item>
  );
});

/** The palette's commands, chats and message search. The shell around it keeps the search text and the dialog. */
export function PaletteList({ open, search, onSearch, enterQueued, onEnterHandled, chats, role, hiddenChatIds, run }: {
  open: boolean;
  search: string;
  onSearch: (search: string) => void;
  /** Enter was pressed in the plain search field the palette showed while this list downloaded. */
  enterQueued: boolean;
  onEnterHandled: () => void;
  chats: ChatSummary[];
  role: Role;
  hiddenChatIds: ReadonlySet<string>;
  run: (href: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [messageSearch, loadSearch, , resetSearch] = useLoaded<MessageHit[]>({ status: "idle" });
  const hits = messageSearch.status === "done" ? messageSearch.data.filter((hit) => !hiddenChatIds.has(hit.chatId)) : [];
  const notice = paletteSearchNotice(messageSearch.status);

  // This list can replace the plain search field the palette opened with while its code downloaded. That field's focus
  // falls to the page or the dialog when it goes, so it moves here with the caret after the text typed so far.
  useLayoutEffect(() => {
    const field = input.current;
    const active = document.activeElement;
    if (!field || !(active === null || active === document.body || active === field.closest('[role="dialog"]'))) return;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, []);

  // That Enter picks the top row, as it would have, once the list has drawn and selected it and the typed query has its
  // results. cmdk reads Enter on its root.
  const replay = enterReady({ queued: enterQueued, open, query: search, search: messageSearch.status });
  useEffect(() => {
    if (!replay) return;
    const frame = requestAnimationFrame(() => {
      onEnterHandled();
      input.current?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    return () => cancelAnimationFrame(frame);
  }, [replay, onEnterHandled]);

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

  return (
    <Command filter={filter} loop className="flex min-h-0 min-w-0 flex-1 flex-col">
      <SearchRow>
        <Command.Input ref={input} data-autofocus value={search} onValueChange={onSearch} placeholder="Search" className={searchField} />
      </SearchRow>
      <ScrollFade axis="y" fade="var(--bg-raised)" className="flex min-h-0 flex-1 flex-col" scrollerClassName="min-h-0 flex-1 scroll-py-2">
        <Command.List className="px-2 pt-1 pb-2">
          {(notice === "empty") && (
            <Command.Empty className="px-2.5 py-5 text-sm text-tertiary">No results</Command.Empty>
          )}
          <Command.Group heading="Actions" className={groupClass}>
            <Command.Item value="New chat" onSelect={() => run("/new")} className={itemClass}>
              <NotePencilIcon weight="bold" className="size-4" />
              <span className="flex-1">New chat</span>
              <ShortcutKbd name="newChat" className="in-data-[selected=true]:text-muted-foreground" />
            </Command.Item>
            <Command.Item value="Settings" onSelect={() => run("/settings")} className={itemClass}>
              <GearSixIcon weight="bold" className="size-4" />
              Settings
            </Command.Item>
            <Command.Item value="Memory" onSelect={() => run("/memory")} className={itemClass}>
              <BrainIcon weight="bold" className="size-4" />
              Memory
            </Command.Item>
            <Command.Item value="Tools" onSelect={() => run("/tools")} className={itemClass}>
              <SlidersHorizontalIcon weight="bold" className="size-4" />
              Tools
            </Command.Item>
            <Command.Item value="Artifacts" onSelect={() => run("/artifacts")} className={itemClass}>
              <CubeIcon weight="bold" className="size-4" />
              Artifacts
            </Command.Item>
            <Command.Item value="Files" onSelect={() => run("/files")} className={itemClass}>
              <BooksIcon weight="bold" className="size-4" />
              Files
            </Command.Item>
            {role === "admin" ? (
              <Command.Item value="Admin" onSelect={() => run("/admin")} className={itemClass}>
                <ShieldCheckIcon weight="bold" className="size-4" />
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
                  className={"flex cursor-pointer items-start gap-3 rounded-md px-2.5 py-2.5 text-sm text-foreground select-none data-[selected=true]:bg-fill-selected [&_svg]:text-muted-foreground " + keyboardMark}
                >
                  <ChatCircleIcon weight="bold" className="mt-0.5 size-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{chatLabel(hit.chatTitle)}</span>
                    <span className="block truncate text-muted-foreground">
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
          {notice === "failed" && <p className="px-2.5 py-5 text-sm text-destructive">Could not search</p>}
        </Command.List>
      </ScrollFade>
    </Command>
  );
}
