"use client";

import type { ToolCallMessagePartProps } from "@assistant-ui/react";
import { useEffect, useRef, useState } from "react";
import { figureState, newFigureMemo, type FigureMemo, type FigureState } from "@/lib/genui/figure-state";

/** How often the streamed arguments are read while the head is still open. */
const THROTTLE_MS = 50;

/**
 * The state of one render_ui part, held in the part's own component: nothing above the thread changes while it
 * streams. The arguments are read at most once per 50 ms until the head is known; after that each chunk only checks
 * that the head's text is unchanged.
 */
export function useFigureState(props: Pick<ToolCallMessagePartProps, "argsText" | "args" | "status" | "result" | "isError" | "toolName">): FigureState {
  const memo = useRef<FigureMemo | null>(null);
  memo.current ??= newFigureMemo();
  const lastRead = useRef(0);
  const [, wake] = useState(0);
  const running = props.status.type === "running" && props.result === undefined;
  const open = running && !memo.current.closed && !memo.current.stopped;
  const now = typeof performance === "undefined" ? 0 : performance.now();
  const due = !open || lastRead.current === 0 || now - lastRead.current >= THROTTLE_MS;
  if (open && due) lastRead.current = now;
  const state = figureState(props, memo.current, due);
  const throttled = open && !due;
  // A chunk that arrives inside the throttle window is read when the window ends, so the last chunk of a head that then
  // pauses is never left unread. The timer is dropped as soon as the part leaves the stream.
  useEffect(() => {
    if (!throttled) return;
    const timer = setTimeout(() => wake((count) => count + 1), THROTTLE_MS);
    return () => clearTimeout(timer);
  });
  return state;
}
