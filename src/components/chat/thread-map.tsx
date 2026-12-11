"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useAuiState } from "@assistant-ui/react";
import { ListBulletsIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { currentTurnIndex, MIN_TURNS, samePosition, shortcutTarget, turnsFromKey, turnsKey, visibleTurns, type MapPosition, type Turn } from "@/lib/thread-map";
import { useHeaderSlot } from "@/components/shell/header-slot";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";


/** Where the prompt list opens from: the tick rail, or a Prompts button in the header or the Jump to latest strip. */
export type PromptsPlace = "rail" | "header" | "strip";

/**
 * Exactly one control shows. The rail needs 52rem beside the sidebar, a container query on that room, so ThreadMap reads
 * whether the rail is displayed instead of repeating that width. Without the rail, the button goes in the header while
 * the header shows. From 768px with the sidebar open the header is hidden, so the button goes in the strip.
 */
export function promptsPlace(railShown: boolean, headerShown: boolean): PromptsPlace {
  if (railShown) return "rail";
  return headerShown ? "header" : "strip";
}

const displayed = (element: Element | null) => element !== null && element.getClientRects().length > 0;

export function ThreadMap({ viewport, stripSlot, reveal }: {
  viewport: RefObject<HTMLElement | null>;
  stripSlot: HTMLElement | null;
  /** Mounts a prompt that sits above the messages the thread has mounted. */
  reveal: (messageId: string) => void;
}) {
  // A string, so this component does not render again on each streamed token: the effects below would otherwise
  // rebuild their observers and measure every prompt per token.
  const key = useAuiState((state) => turnsKey(state.thread.messages));
  const turns = useMemo(() => turnsFromKey(key), [key]);
  const [position, setPosition] = useState<MapPosition>({ current: 0, visible: [] });
  const current = position.current;
  const [open, setOpen] = useState(false);
  const [hoverDismissed, setHoverDismissed] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheetPick = useRef<number | null>(null);
  const sheetList = useRef<HTMLUListElement>(null);
  const headerSlot = useHeaderSlot();
  const trigger = useRef<HTMLButtonElement>(null);
  const rail = useRef<HTMLOListElement>(null);
  const nav = useRef<HTMLElement>(null);
  const panelId = useId();
  // Unknown until measured, so the first render, on the server too, has no button. The layout effect measures before
  // the first paint, and the observer fires when the rail or the header starts or stops displaying.
  const [place, setPlace] = useState<PromptsPlace | null>(null);
  const mapped = turns.length >= MIN_TURNS;

  useLayoutEffect(() => {
    const railElement = nav.current;
    if (!mapped || !railElement) return;
    const header = headerSlot?.parentElement ?? null;
    const measure = () => setPlace(promptsPlace(displayed(railElement), displayed(header)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(railElement);
    if (header) observer.observe(header);
    return () => observer.disconnect();
  }, [mapped, headerSlot]);
  const buttonSlot = place === "header" ? headerSlot : place === "strip" ? stripSlot : null;

  useEffect(() => {
    const root = viewport.current;
    if (!root) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const rootTop = root.getBoundingClientRect().top;
      // One query for every prompt. A query per prompt walks the whole thread once for each of them.
      const prompts = new Map<string, HTMLElement>();
      for (const element of root.querySelectorAll<HTMLElement>("[data-turn-id]")) prompts.set(element.dataset.turnId ?? "", element);
      // Prompts above the first mounted one are above everything on screen.
      const firstMounted = turns.findIndex((turn) => prompts.has(turn.id));
      const tops = turns.map((turn, index) => {
        const element = prompts.get(turn.id);
        if (element) return element.getBoundingClientRect().top - rootTop + root.scrollTop;
        return index < firstMounted ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
      });
      const viewTop = root.scrollTop;
      const viewBottom = viewTop + root.clientHeight;
      const atEnd = viewBottom >= root.scrollHeight - 2;
      const measured = {
        current: atEnd ? turns.length - 1 : currentTurnIndex(tops, viewTop + root.clientHeight * 0.3),
        visible: visibleTurns(tops, root.scrollHeight, viewTop, viewBottom),
      };
      setPosition((shown) => (samePosition(shown, measured) ? shown : measured));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    schedule();
    root.addEventListener("scroll", schedule, { passive: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(root);
    if (root.firstElementChild) resize.observe(root.firstElementChild);
    return () => {
      cancelAnimationFrame(frame);
      root.removeEventListener("scroll", schedule);
      resize.disconnect();
    };
  }, [turns, viewport]);

  useEffect(() => {
    const list = rail.current;
    if (!list) return;
    const keep = () => {
      const tick = list.children[current];
      if (!(tick instanceof HTMLElement)) return;
      const listBox = list.getBoundingClientRect();
      const tickBox = tick.getBoundingClientRect();
      if (tickBox.top < listBox.top) list.scrollTop += tickBox.top - listBox.top;
      else if (tickBox.bottom > listBox.bottom) list.scrollTop += tickBox.bottom - listBox.bottom;
    };
    keep();
    const resize = new ResizeObserver(keep);
    resize.observe(list);
    return () => resize.disconnect();
  }, [current, turns.length]);

  function jump(index: number) {
    const turn = turns[Math.max(0, Math.min(turns.length - 1, index))];
    if (!turn) return;
    const find = () => viewport.current?.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(turn.id)}"]`);
    let target = find();
    if (!target) {
      reveal(turn.id);
      target = find();
    }
    if (!target) return;
    setOpen(false);
    target.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    target.focus({ preventScroll: true });
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (sheetOpen) return;
      if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.matches("input, textarea, select"))) return;
      const target = shortcutTarget(event, current, turns.length);
      if (target === null) return;
      event.preventDefault();
      jump(target);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  if (!mapped) return null;

  return (
    <>
      {/* The rail measures the room beside the shell's sidebar: the thread spans the pane under it. */}
      <div className="pointer-events-none absolute inset-y-0 right-0 left-(--offset) @container/room">
        <nav
          ref={nav}
          aria-label="Prompts in this chat"
          className="group/map pointer-events-auto absolute top-1/2 right-2 z-10 hidden -translate-y-1/2 @[52rem]/room:block"
          onFocus={(event) => {
            // Keyboard focus that arrives from outside the map opens the list, on the trigger or on a row. A row that
            // gets focus again after a blur would otherwise sit in a closed list and lose focus once it has hidden.
            if (!event.currentTarget.contains(event.relatedTarget) && event.target.matches(":focus-visible")) setOpen(true);
          }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
          }}
          onPointerLeave={() => setHoverDismissed(false)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            const hovering = event.currentTarget.matches(":hover");
            if (!open && (!hovering || hoverDismissed)) return;
            event.preventDefault();
            setHoverDismissed(hovering);
            setOpen(false);
            trigger.current?.focus();
          }}
        >
          <button
            ref={trigger}
            type="button"
            aria-label="Prompts"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={(event) => setOpen(event.detail === 0 || !open)}
            className="absolute -top-4 right-0 h-4 w-5 rounded-md"
          />
          <ol
            ref={rail}
            tabIndex={-1}
            className="flex max-h-[60vh] flex-col items-end gap-2 overflow-y-auto py-2 pr-1 pl-4 scrollbar-none"
          >
            {turns.map((turn, index) => (
              <li key={turn.id} className="flex h-0.5 items-center">
                <span
                  className={cn(
                    "block h-0.5 rounded-full transition-[width,background-color] duration-(--dur-3) ease-out",
                    index === position.current
                      ? "w-5 bg-foreground"
                      : position.visible[index]
                        ? "w-4 bg-muted-foreground"
                        : "w-3 bg-tertiary",
                  )}
                />
              </li>
            ))}
          </ol>
          <div
            id={panelId}
            className={cn(
              "absolute top-1/2 right-full w-72 -translate-y-1/2 pr-2 transition-[opacity,translate,visibility] duration-(--dur-3) ease-out-strong",
              open
                ? "visible translate-x-0 opacity-100"
                : cn(
                    "pointer-events-none invisible translate-x-1 opacity-0",
                    !hoverDismissed &&
                      "group-hover/map:pointer-events-auto group-hover/map:visible group-hover/map:translate-x-0 group-hover/map:opacity-100",
                  ),
            )}
          >
            <PromptList
              turns={turns}
              current={position.current}
              onPick={jump}
              tabbable={open}
              className="max-h-[60vh] overflow-y-auto rounded-lg bg-popover p-1 shadow-float scrollbar-thin"
            />
          </div>
        </nav>
      </div>
      {/* A thread too narrow for the rail gets a button that opens the same list in a bottom sheet. A pick closes the
          sheet first and jumps once focus is free to leave it, so the prompt keeps focus instead of the button. */}
      <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
        {buttonSlot
          ? createPortal(
              <SheetTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="Prompts" className="text-muted-foreground hover:text-foreground">
                  <ListBulletsIcon weight="bold" className="size-[18px]" />
                </Button>
              </SheetTrigger>,
              buttonSlot,
            )
          : null}
        <SheetContent
          onOpenAutoFocus={() => {
            // Scroll only the list, so a long chat opens on the current prompt.
            const list = sheetList.current;
            const row = list?.querySelector<HTMLElement>('[aria-current="location"]');
            if (!list || !row) return;
            const listBox = list.getBoundingClientRect();
            const rowBox = row.getBoundingClientRect();
            list.scrollTop += rowBox.top - listBox.top - (listBox.height - rowBox.height) / 2;
          }}
          onCloseAutoFocus={(event) => {
            const index = sheetPick.current;
            if (index === null) return;
            sheetPick.current = null;
            event.preventDefault();
            jump(index);
          }}
        >
          <SheetTitle className="px-4 pt-4 pb-2">Prompts</SheetTitle>
          <PromptList
            turns={turns}
            current={position.current}
            onPick={(index) => {
              sheetPick.current = index;
              setSheetOpen(false);
            }}
            listRef={sheetList}
            className="min-h-0 overflow-y-auto px-2 pb-2 scrollbar-thin"
            rowClassName="min-h-touch"
          />
        </SheetContent>
      </Sheet>
    </>
  );
}

function PromptList({
  turns,
  current,
  onPick,
  listRef,
  tabbable = true,
  className,
  rowClassName,
}: {
  turns: Turn[];
  current: number;
  onPick: (index: number) => void;
  listRef?: RefObject<HTMLUListElement | null>;
  /** False while the list is closed, so Tab skips rows that are still fading out. A pointer still reaches them. */
  tabbable?: boolean;
  className: string;
  rowClassName?: string;
}) {
  return (
    <ul ref={listRef} className={className}>
      {turns.map((turn, index) => (
        <li key={turn.id}>
          <button
            type="button"
            tabIndex={tabbable ? undefined : -1}
            onClick={() => onPick(index)}
            aria-current={index === current ? "location" : undefined}
            className={cn(
              "flex min-h-8 w-full items-center rounded-md px-2.5 py-1.5 text-left text-sm transition-colors duration-(--dur-1) ease-out hover:bg-fill-selected hover:text-foreground focus-visible:bg-fill-selected focus-visible:outline-offset-[-2px]",
              index === current ? "font-ui-strong text-foreground" : "text-muted-foreground",
              rowClassName,
            )}
          >
            <span className="truncate">{turn.text || "Untitled"}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
