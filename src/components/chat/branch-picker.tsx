"use client";

import { createContext, useContext, useLayoutEffect, useRef, type MouseEvent, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { BranchPickerPrimitive, useAui, useAuiState } from "@assistant-ui/react";
import { CaretLeftIcon, CaretRightIcon } from "@phosphor-icons/react";
import { iconActionClass } from "./icon-action";
import { useReplyLink } from "./reply-link";

type Arrow = "previous" | "next";
// The thread keys each message by its id, so a switch mounts another message, with its own picker, in this one's
// place. Branches of one message share its parent, which names the place.
type Switch = { parentId: string | null; arrow: Arrow };

const LastSwitch = createContext<RefObject<Switch | null> | null>(null);

/** Wraps the thread's messages, so the picker that a switch mounts takes focus from the pressed one. */
export function BranchFocus({ children }: { children: ReactNode }) {
  const last = useRef<Switch | null>(null);
  return <LastSwitch.Provider value={last}>{children}</LastSwitch.Provider>;
}

export function BranchPicker() {
  const { kind } = useReplyLink();
  const busy = kind === "reconnecting" || kind === "stopping";
  const aui = useAui();
  const parentId = useAuiState((s) => s.message.parentId);
  const last = useContext(LastSwitch);
  const previous = useRef<HTMLButtonElement>(null);
  const next = useRef<HTMLButtonElement>(null);

  // Focus stays on the pressed arrow, or moves to the other one when the switch reached the end.
  useLayoutEffect(() => {
    const pressed = last?.current;
    if (!last || !pressed || pressed.parentId !== parentId) return;
    last.current = null;
    const [same, other] = pressed.arrow === "previous" ? [previous.current, next.current] : [next.current, previous.current];
    (same && !same.disabled ? same : other)?.focus();
  }, [last, parentId]);

  // The switch runs here instead of in the primitive, inside flushSync, so the picker it mounts reads the pressed arrow
  // and the record never outlives the press, even when the runtime declines the switch.
  const press = (arrow: Arrow) => (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (last) last.current = { parentId, arrow };
    flushSync(() => aui.message.switchToBranch({ position: arrow }));
    if (last) last.current = null;
  };

  return (
    <BranchPickerPrimitive.Root hideWhenSingleBranch data-branch-picker className="flex items-center gap-1 text-meta text-muted-foreground">
      <BranchPickerPrimitive.Previous ref={previous} aria-label="Previous" disabled={busy} onClick={press("previous")} className={iconActionClass}>
        <CaretLeftIcon />
      </BranchPickerPrimitive.Previous>
      <span className="num"><BranchPickerPrimitive.Number /> / <BranchPickerPrimitive.Count /></span>
      <BranchPickerPrimitive.Next ref={next} aria-label="Next" disabled={busy} onClick={press("next")} className={iconActionClass}>
        <CaretRightIcon />
      </BranchPickerPrimitive.Next>
    </BranchPickerPrimitive.Root>
  );
}
