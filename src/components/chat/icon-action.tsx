"use client";

import type { ReactElement } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

// The prototype's 28px icon button (reply.css .reply-foot .icon-btn): radius 6, a 16px icon, 40px on touch.
export const iconActionClass =
  "flex size-7 items-center justify-center rounded-sm text-muted-foreground transition-press hover:bg-fill-hover hover:text-foreground active:bg-fill-press motion-safe:active:scale-(--press-scale) disabled:pointer-events-none disabled:text-tertiary disabled:opacity-50 pointer-coarse:size-10 max-[45rem]:size-10 [&_svg]:size-4";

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
