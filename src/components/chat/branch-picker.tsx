"use client";

import { createContext, useContext, useLayoutEffect, useRef, type MouseEvent, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { BranchPickerPrimitive, useAui, useAuiState } from "@assistant-ui/react";
import { CaretLeftIcon, CaretRightIcon } from "@phosphor-icons/react";
import { iconActionClass } from "./icon-action";
import { useReplyLink } from "./reply-link";

type Arrow = "previous" | "next";
type Switch = { parentId: string | null; arrow: Arrow };

const LastSwitch = createContext<RefObject<Switch | null> | null>(null);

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

  useLayoutEffect(() => {
    const pressed = last?.current;
    if (!last || !pressed || pressed.parentId !== parentId) return;
    last.current = null;
    const [same, other] = pressed.arrow === "previous" ? [previous.current, next.current] : [next.current, previous.current];
    (same && !same.disabled ? same : other)?.focus();
  }, [last, parentId]);

  // assistant-ui keys messages by id, so a switch mounts a new picker in this one's place, and the primitive switches
  // only after this handler. Switching here inside flushSync lets that picker read the pressed arrow during the press.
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
      <span className="tabular-nums"><BranchPickerPrimitive.Number /> / <BranchPickerPrimitive.Count /></span>
      <BranchPickerPrimitive.Next ref={next} aria-label="Next" disabled={busy} onClick={press("next")} className={iconActionClass}>
        <CaretRightIcon />
      </BranchPickerPrimitive.Next>
    </BranchPickerPrimitive.Root>
  );
}
