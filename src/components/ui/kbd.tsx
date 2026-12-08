import * as React from "react";
import { cn } from "@/lib/utils";

function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "inline-flex items-center justify-center gap-0.5 rounded-sm px-1.5 py-px font-sans text-meta font-ui text-tertiary tabular-nums inset-ring inset-ring-line select-none",
        className,
      )}
      {...props}
    />
  );
}

export { Kbd };
