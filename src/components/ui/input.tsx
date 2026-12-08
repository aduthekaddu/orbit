import * as React from "react";
import { cn } from "@/lib/utils";

// The prototype's select look for a field (proto/core/css/settings.css .sel): 32 high, the hover fill with a hairline
// ring. Typed text is the field size (the prototype's person size, 15.5/24), with a 16px floor on touch.
function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "flex h-8 w-full min-w-0 rounded-md bg-fill-hover px-3 text-field text-foreground inset-ring inset-ring-line transition-colors duration-(--dur-1) placeholder:text-muted-foreground disabled:cursor-default disabled:text-tertiary disabled:opacity-50",
        "aria-invalid:border-destructive aria-invalid:outline-2 aria-invalid:outline-offset-2 aria-invalid:outline-destructive",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
