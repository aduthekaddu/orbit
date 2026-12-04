"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { useDesktop } from "@/components/use-desktop";
import { listOf, loadedList, useModelLists, type ModelLists } from "@/components/use-model-lists";
import type { PickableConnection } from "@/lib/connections";
import type { Effort } from "@/lib/effort";
import type { ModelChoice } from "@/lib/model-choice";
import { choiceLabel, modelLevels } from "@/lib/model-picker";
import { UNKNOWN_CAPS, type Caps } from "@/lib/file-chips";
import { FeatureBoundary, lazyFeature, preloadAfterFirstUse } from "@/components/lazy-feature";

// The model list, effort grid and search load the first time the picker opens.
const pickerPanel = lazyFeature(() => import("./model-picker-panel").then((module) => module.PickerPanel));
preloadAfterFirstUse(pickerPanel.preload);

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

const chipClass =
  "min-w-0 cursor-pointer rounded-full border px-2 py-0.5 font-mono text-meta text-muted-foreground transition-colors duration-150 ease-orbit outline-none hover:border-border-strong hover:text-foreground focus-visible:ring-focus focus-visible:ring-ring/50 data-[state=open]:border-border-strong data-[state=open]:text-foreground";

export function ModelChip() {
  const picker = useContext(PickerContext);
  const desktop = useDesktop();
  if (!picker) return <span />;
  const { choice, connections, load, open, setOpen } = picker;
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
          <FeatureBoundary>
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
        <FeatureBoundary>
          <pickerPanel.Feature layout="sheet" />
        </FeatureBoundary>
      </SheetContent>
    </Sheet>
  );
}
