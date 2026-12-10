"use client";

import { useRef, useState, type ReactElement } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

// The prototype's 28px icon button in the thread (reply.css .reply-foot .icon-btn): radius 6, a 16px icon, 40px on touch.
export const replyActionClass =
  "flex size-7 items-center justify-center rounded-sm text-muted-foreground transition-press hover:bg-fill-hover hover:text-foreground active:bg-fill-press motion-safe:active:scale-(--press-scale) disabled:pointer-events-none disabled:text-tertiary disabled:opacity-50 pointer-coarse:size-[max(2.5rem,40px)] max-[45rem]:size-[max(2.5rem,40px)] [&_svg]:size-4";

// The artifact panel's icon buttons keep their look until stage 30 restyles the panel.
export const iconActionClass =
  "flex size-7 pointer-coarse:size-11 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 ease-out hover:bg-fill-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4";

export function IconAction({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild aria-label={label}>
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** A composer button that shows its name as a word while its composer is wide, and as a tooltip once the word is hidden. */
export function WordTip({ label, children }: { label: string; children: ReactElement }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Tooltip open={open} onOpenChange={(next) => setOpen(next && trigger.current?.querySelector(".cmp-word")?.checkVisibility() !== true)}>
      <TooltipTrigger asChild ref={trigger}>
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
