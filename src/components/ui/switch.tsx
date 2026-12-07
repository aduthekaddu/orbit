"use client";

import * as React from "react";

// The prototype's switch (proto/core/css/base.css .switch): the one round control, a 14px knob that travels 12px. Its
// look and motion are CSS (`[data-slot="switch"]` in globals.css), keyed by data-state.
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
      className={className}
      {...props}
    >
      <span />
    </button>
  );
}

export { Switch };
