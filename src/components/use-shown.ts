"use client";

import { useState } from "react";

/** The value a dialog shows while it is open: the newest one that was set, kept after it clears so the content outlives `open`. */
export function nextShown<T>(shown: T | null, value: T | null): T | null {
  return value ?? shown;
}

/**
 * A dialog that picks its content by a value (the connection to delete, the file to remove) renders from this and
 * lets `open` alone drive `Dialog`. Rendering the content only while the value is set unmounts it in the render that
 * closes the dialog, so Radix has no element left to play the exit animation on (issue 469). Radix removes the
 * content itself once the exit has played.
 */
export function useShown<T>(value: T | null): T | null {
  const [shown, setShown] = useState<T | null>(value);
  const next = nextShown(shown, value);
  if (next !== shown) setShown(next);
  return next;
}
