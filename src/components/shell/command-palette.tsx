"use client";

import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import type { ChatSummary } from "@/components/chat/chat-row-menu";
import { FeatureBoundary, FeatureLoading, lazyFeature } from "@/components/lazy-feature";
import type { Role } from "@/lib/session";

// The list, its search and cmdk (8 KB gzip) load the first time the palette opens, or when the Search button is hovered
// or focused. It opens from the keyboard, where no hover starts the download first, so what is typed before the list
// arrives is kept.
const paletteList = lazyFeature(() => import("./palette-list").then((module) => module.PaletteList));
export const preloadPalette = paletteList.preload;

// proto/core/css/overlays.css .pal-input: the field fills a 56px row, with the accent caret and a tertiary placeholder.
export const searchField = "h-full min-w-0 flex-1 bg-transparent text-field text-foreground caret-brand outline-none placeholder:text-tertiary";

export function SearchRow({ children }: { children: ReactNode }) {
  return (
    <div data-slot="palette-search" className="flex h-14 shrink-0 items-center gap-3 px-4 shadow-[inset_0_-1px_0_var(--line)]">
      <MagnifyingGlassIcon weight="bold" className="size-[1.125rem] shrink-0 text-tertiary" />
      {children}
      <Kbd className="max-md:hidden pointer-coarse:hidden">Esc</Kbd>
    </div>
  );
}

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
  // The search text lives here, so what is typed while the list's code downloads is kept, and so is an Enter.
  const [search, setSearch] = useState("");
  const [enterQueued, setEnterQueued] = useState(false);
  const clearEnter = useCallback(() => setEnterQueued(false), []);

  // The search clears as the palette opens. Clearing it as the palette closes would put every row back while it fades,
  // in the frame that should show a pick's wait.
  const [shown, setShown] = useState(open);
  if (open !== shown) {
    setShown(open);
    // A key pressed for a palette that has closed is dropped with it.
    setEnterQueued(false);
    if (open) setSearch("");
  }
  // Typing after the Enter means the reader is not done with the query it was pressed for.
  const changeSearch = useCallback((next: string) => {
    setSearch(next);
    setEnterQueued(false);
  }, []);

  // Every chat item gets this same function. It calls the latest props, which an item reads only from its events.
  const latest = useRef({ onOpenChange, onPick });
  useLayoutEffect(() => {
    latest.current = { onOpenChange, onPick };
  });
  const [run] = useState(() => (href: string) => {
    latest.current.onOpenChange(false);
    latest.current.onPick(href);
  });

  const loading = (
    <>
      <SearchRow>
        <input
          data-autofocus
          value={search}
          onChange={(event) => changeSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            setEnterQueued(true);
          }}
          placeholder="Search"
          aria-label="Search"
          className={searchField}
        />
      </SearchRow>
      <FeatureLoading />
    </>
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        variant="calm"
        aria-describedby={undefined}
        // 640 wide and 14dvh from the top (8px on a phone), so the field never moves while the list grows; it opens from
        // 0.98 (proto/core/css/overlays.css .palette).
        className="top-[14dvh] flex max-h-[min(30rem,86dvh-1rem)] w-[min(40rem,100vw-2rem)] translate-y-0 flex-col gap-0 overflow-hidden bg-popover p-0 data-[state=closed]:zoom-out-98 data-[state=open]:zoom-in-98 max-md:top-2 max-md:max-h-[min(30rem,100dvh-1.5rem)]"
      >
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <FeatureBoundary loading={loading}>
          <paletteList.Feature
            open={open}
            search={search}
            onSearch={changeSearch}
            enterQueued={enterQueued}
            onEnterHandled={clearEnter}
            chats={chats}
            role={role}
            hiddenChatIds={hiddenChatIds}
            run={run}
          />
        </FeatureBoundary>
      </DialogContent>
    </Dialog>
  );
}
