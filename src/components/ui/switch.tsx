"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

// The prototype's switch (proto/core/css/base.css .switch): the one round control, a 14px knob that travels 12px.
function Switch({
  checked,
  onCheckedChange,
  className,
  ...props
}: Omit<React.ComponentProps<"button">, "onChange" | "role"> & { checked: boolean; onCheckedChange: (checked: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      data-slot="switch"
      data-state={checked ? "checked" : "unchecked"}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        "group/switch inline-flex h-[1.125rem] w-[1.875rem] shrink-0 cursor-pointer items-center rounded-[0.5625rem] bg-(--switch-off) p-0.5 [transition:background-color_var(--dur-3)_var(--ease-out),scale_var(--dur-2)_var(--ease-out)] hover:not-disabled:bg-(--line-focus) motion-safe:active:not-disabled:scale-(--press-scale) disabled:cursor-default disabled:opacity-50 data-[state=checked]:bg-foreground data-[state=checked]:hover:not-disabled:bg-[color-mix(in_srgb,var(--ink)_86%,var(--bg-page))]",
        className,
      )}
      {...props}
    >
      <span className="size-3.5 rounded-full bg-(--switch-knob-off) shadow-[0_1px_2px_rgb(0_0_0/0.25)] transition-[translate,background-color] duration-(--dur-3) group-data-[state=checked]/switch:translate-x-3 group-data-[state=checked]/switch:bg-card" />
    </button>
  );
}

export { Switch };
