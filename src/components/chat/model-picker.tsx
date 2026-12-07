"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { useDesktop } from "@/components/use-desktop";
import { listOf, loadedList, useModelLists, type ModelLists } from "@/components/use-model-lists";
import type { PickableConnection } from "@/lib/connections";
import type { Effort } from "@/lib/effort";
import type { ModelChoice } from "@/lib/model-choice";
import { choiceLabel, modelLevels, SEARCH_AFTER_ROWS, shownModels } from "@/lib/model-picker";
import { UNKNOWN_CAPS, type Caps } from "@/lib/file-chips";
import { FeatureBoundary, lazyFeature } from "@/components/lazy-feature";
import { Skeleton } from "@/components/ui/skeleton";

// The model list, effort grid and search load the first time the picker opens.
const pickerPanel = lazyFeature(() => import("./model-picker-panel").then((module) => module.PickerPanel));

export type Picker = {
  choice: ModelChoice | null;
  choose: (choice: ModelChoice) => void;
  connections: PickableConnection[];
  canManageConnections: boolean;
  lists: ModelLists;
  load: (connectionId: string) => void;
  known: KnownLevels | null;
  open: boolean;
  setOpen: (open: boolean) => void;
};

// The levels the server knew for the choice it resolved, so the chip reads right before the list loads.
type KnownLevels = { connectionId: string; model: string; levels: Effort[] | null };

export type Layout = "popover" | "sheet";

const PickerContext = createContext<Picker | null>(null);

export function usePicker() {
  const picker = useContext(PickerContext);
  if (!picker) throw new Error("The model picker needs a ModelChoiceProvider with a choice");
  return picker;
}

/** The chat's pending choice. It starts from the chat's pinned choice or the defaults, and every send carries it.
 * It is null when neither resolves, and the chip still opens the picker so the user can pick a model. */
export function ModelChoiceProvider({
  choice,
  onChoose,
  connections,
  canManageConnections,
  known,
  children,
}: {
  choice: ModelChoice | null;
  onChoose: (choice: ModelChoice) => void;
  connections: PickableConnection[];
  canManageConnections: boolean;
  known: KnownLevels | null;
  children: ReactNode;
}) {
  const { lists, load } = useModelLists();
  // Held here, so a file chip's Choose model opens the same picker as the chip.
  const [open, setOpen] = useState(false);
  const knownConnection = known?.connectionId;
  // The route knows a model's levels only after its list loads once since the server started.
  useEffect(() => {
    if (knownConnection) load(knownConnection);
  }, [knownConnection, load]);
  return <PickerContext.Provider value={{ choice, choose: onChoose, connections, canManageConnections, lists, load, known, open, setOpen }}>{children}</PickerContext.Provider>;
}

/** What the chosen model reads, from its loaded list. A custom model, or a list that has not loaded, reads as unknown. */
export function useChoiceCaps(): Caps {
  const picker = useContext(PickerContext);
  const choice = picker?.choice;
  if (!picker || !choice) return UNKNOWN_CAPS;
  const list = loadedList(listOf(picker.lists, choice.connectionId));
  const caps = list?.models.find((model) => model.id === choice.model)?.caps;
  return caps ? { images: caps.images, pdf: caps.pdf } : UNKNOWN_CAPS;
}

/** Opens the composer's model picker, or null outside a chat. */
export function useOpenModelPicker(): (() => void) | null {
  const picker = useContext(PickerContext);
  if (!picker) return null;
  return () => {
    picker.setOpen(true);
    for (const item of picker.connections) picker.load(item.id);
  };
}

export function choiceLevels({ choice, connections, lists, known }: Picker): Effort[] | null {
  if (!choice) return [];
  const connection = connections.find((item) => item.id === choice.connectionId);
  const list = loadedList(listOf(lists, choice.connectionId));
  if (connection && list) return modelLevels(connection.kind, list, choice.model);
  return known?.connectionId === choice.connectionId && known.model === choice.model ? known.levels : null;
}

/**
 * What the picker shows while its code downloads: a group per connection with the rows of its list when that list has
 * loaded, or the panel's own loading rows when it has not, and the space of its search field, effort grid and footer,
 * so the popover, which opens above the chip, does not grow upward when the code arrives. All of that is known without
 * the panel's code.
 */
function PickerLoading({ connections, lists, layout }: { connections: PickableConnection[]; lists: ModelLists; layout: Layout }) {
  const row = layout === "sheet" ? "min-h-touch" : "min-h-8";
  const loaded = connections.map((connection) => loadedList(listOf(lists, connection.id)));
  const rowCount = loaded.reduce((count, list) => count + (list ? shownModels(list).length : 0), 0);
  return (
    <>
      {rowCount > SEARCH_AFTER_ROWS ? <div className="h-[55px] border-b" /> : null}
      <div role="status" aria-label="Loading" className="min-h-0 flex-1 overflow-hidden p-1.5">
        {connections.map((connection, index) => {
          const list = loaded[index];
          return (
            <section key={connection.id} aria-hidden className="py-1">
              <h3 className="truncate px-2 pt-1 pb-1.5 text-meta text-muted-foreground">{connection.label}</h3>
              {list ? (
                shownModels(list).length === 0 ? (
                  <p className="invisible px-2 py-1.5 text-meta">No models</p>
                ) : (
                  <div>
                    {shownModels(list).map((model) => (
                      <div key={model.id} className={row} />
                    ))}
                  </div>
                )
              ) : (
                <div className="flex flex-col gap-2 px-2 py-1.5">
                  <Skeleton className="h-4 w-3/5" />
                  <Skeleton className="h-4 w-2/5" />
                </div>
              )}
            </section>
          );
        })}
      </div>
      {/* Two rows of three effort buttons, 32px tall or 44px on a sheet, with a 6px gap. */}
      <div className="border-t p-2">
        <div className={layout === "sheet" ? "h-[94px]" : "h-[70px]"} />
      </div>
      <div className="border-t px-2 py-1.5">
        <div className="h-7" />
      </div>
    </>
  );
}

const chipClass =
  "min-w-0 cursor-pointer rounded-full border px-2 py-0.5 font-mono text-meta text-muted-foreground transition-colors duration-150 ease-orbit outline-none hover:border-border-strong hover:text-foreground focus-visible:ring-focus focus-visible:ring-ring/50 data-[state=open]:border-border-strong data-[state=open]:text-foreground";

export function ModelChip() {
  const picker = useContext(PickerContext);
  const desktop = useDesktop();
  if (!picker) return <span />;
  const { choice, connections, lists, load, open, setOpen } = picker;
  const levels = choiceLevels(picker);
  const label = choice ? choiceLabel(choice.model, levels?.length === 0 ? null : choice.effort) : "Model";

  function openChange(next: boolean) {
    setOpen(next);
    if (next) for (const item of connections) load(item.id);
  }

  const chip = (
    <button type="button" data-model-chip onPointerEnter={pickerPanel.preload} onFocus={pickerPanel.preload} className={chipClass}>
      <span className="block truncate">{label}</span>
    </button>
  );

  if (desktop) {
    return (
      <Popover open={open} onOpenChange={openChange}>
        <PopoverTrigger asChild>{chip}</PopoverTrigger>
        <PopoverContent side="top" align="start" collisionPadding={8} data-model-picker="popover" className="flex max-h-[min(var(--spacing-picker-height),var(--radix-popover-content-available-height))] w-picker flex-col overflow-hidden">
          <FeatureBoundary loading={<PickerLoading connections={connections} lists={lists} layout="popover" />}>
            <pickerPanel.Feature layout="popover" />
          </FeatureBoundary>
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <Sheet open={open} onOpenChange={openChange}>
      <SheetTrigger asChild>{chip}</SheetTrigger>
      <SheetContent data-model-picker="sheet">
        <SheetTitle className="sr-only">Model</SheetTitle>
        <FeatureBoundary loading={<PickerLoading connections={connections} lists={lists} layout="sheet" />}>
          <pickerPanel.Feature layout="sheet" />
        </FeatureBoundary>
      </SheetContent>
    </Sheet>
  );
}
