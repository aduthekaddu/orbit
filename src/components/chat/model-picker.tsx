"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { CaretDownIcon } from "@phosphor-icons/react";
import { buttonVariants } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { useDesktop } from "@/components/use-desktop";
import { listOf, loadedList, useModelLists, type ModelLists } from "@/components/use-model-lists";
import type { PickableConnection } from "@/lib/connections";
import type { ModelChoice } from "@/lib/model-choice";
import { EFFORT_LABELS, type Effort } from "@/lib/effort";
import { choiceLabel, modelLevels } from "@/lib/model-picker";
import { UNKNOWN_CAPS, type Caps } from "@/lib/file-chips";
import { cn } from "@/lib/utils";
import { PickerPanel } from "./model-picker-panel";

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

/** The chip's words for the pending choice, or null with none. The chat header shows them under the title. */
export function useChoiceLabel(): string | null {
  const picker = useContext(PickerContext);
  if (!picker?.choice) return null;
  const levels = choiceLevels(picker);
  return choiceLabel(picker.choice.model, levels?.length === 0 ? null : picker.choice.effort);
}

export function choiceLevels({ choice, connections, lists, known }: Picker): Effort[] | null {
  if (!choice) return [];
  const connection = connections.find((item) => item.id === choice.connectionId);
  const list = loadedList(listOf(lists, choice.connectionId));
  if (connection && list) return modelLevels(connection.kind, list, choice.model);
  return known?.connectionId === choice.connectionId && known.model === choice.model ? known.levels : null;
}

// The quiet model control (proto/core/css/composer.css .cmp-model): the ghost button's look, the name, ` · ` and the
// effort, then a caret. Only it gives way in the row: the effort hides under 400px of composer, then the name ends in an
// ellipsis. The text stays `model · Effort`, so the label reads the same as the reply's.
const chipClass = cn(
  buttonVariants({ variant: "ghost" }),
  "cmp-btn cmp-model h-[var(--cmp-ctl,2rem)] min-w-0 shrink gap-1 pr-2 pl-2.5 font-ui",
);

export function ModelChip() {
  const picker = useContext(PickerContext);
  const desktop = useDesktop();
  if (!picker) return <span />;
  const { choice, connections, load, open, setOpen } = picker;
  const levels = choiceLevels(picker);
  const effort = choice && levels?.length !== 0 ? choice.effort : null;

  function openChange(next: boolean) {
    setOpen(next);
    if (next) for (const item of connections) load(item.id);
  }

  const chip = (
    <button type="button" data-model-chip className={chipClass}>
      {/* One inline label, so the text and innerText read `model · Effort`; it ends in an ellipsis when narrow. */}
      <span className="model-label">
        {choice ? choice.model : "Model"}
        {effort ? (
          <>
            <span className="model-dot">{" · "}</span>
            <span className="model-effort">{EFFORT_LABELS[effort]}</span>
          </>
        ) : null}
      </span>
      <CaretDownIcon weight="bold" aria-hidden className="size-3.5" />
    </button>
  );

  if (desktop) {
    return (
      <Popover open={open} onOpenChange={openChange}>
        <PopoverTrigger asChild>{chip}</PopoverTrigger>
        <PopoverContent side="top" align="end" collisionPadding={8} data-model-picker="popover" className="flex max-h-[min(var(--spacing-picker-height),var(--radix-popover-content-available-height))] w-picker flex-col overflow-hidden">
          <PickerPanel layout="popover" />
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <Sheet open={open} onOpenChange={openChange}>
      <SheetTrigger asChild>{chip}</SheetTrigger>
      <SheetContent data-model-picker="sheet">
        <SheetTitle className="sr-only">Model</SheetTitle>
        <PickerPanel layout="sheet" />
      </SheetContent>
    </Sheet>
  );
}
