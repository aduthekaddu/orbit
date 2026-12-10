"use client";

import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

/**
 * The composer's dock (proto/core/css/composer.css .composer-dock): over the thread's pane, outside its scroller, 20px
 * above the bottom edge (12px on a phone) and as wide as the reading column. It publishes `--dock-h` on the pane, the
 * composer's height and that gap, which the thread uses for its end padding and scroll padding. An empty chat lifts the
 * same dock to the middle of the pane with the recent chats under it (empty.css), and the first send drops the lift.
 */
export function ComposerDock({ empty, scroller, below, children }: { empty: boolean; scroller: RefObject<HTMLElement | null>; below?: ReactNode; children: ReactNode }) {
  const dock = useRef<HTMLDivElement>(null);
  // A dock that leaves the empty phase plays its move once; under reduced motion that is a fade.
  const [wasEmpty, setWasEmpty] = useState(empty);
  const [moved, setMoved] = useState(false);
  // The recent chats fade where they are while the composer moves, then leave the page.
  const [leaving, setLeaving] = useState(false);
  if (wasEmpty !== empty) {
    setWasEmpty(empty);
    setMoved(!empty);
    setLeaving(!empty);
  }
  useLayoutEffect(() => {
    const element = dock.current;
    const pane = element?.parentElement;
    const form = element?.querySelector("form");
    if (!element || !pane || !form) return;
    const measure = () => {
      pane.style.setProperty("--dock-h", `${Math.round(form.offsetHeight + parseFloat(getComputedStyle(element).paddingBottom))}px`);
      const view = scroller.current;
      if (view) pane.style.setProperty("--scroll-gutter", `${Math.max(0, (view.offsetWidth - view.clientWidth) / 2)}px`);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(form);
    if (scroller.current) observer.observe(scroller.current);
    return () => {
      observer.disconnect();
      pane.style.removeProperty("--dock-h");
      pane.style.removeProperty("--scroll-gutter");
    };
  }, [scroller]);
  return (
    <div
      ref={dock}
      data-composer-dock=""
      data-phase={empty ? "empty" : "chat"}
      data-empty-chat={empty ? "" : undefined}
      data-moved={moved ? "" : undefined}
      className="composer-dock"
    >
      <div data-pane-move="half" className="dock-col">
        {children}
        {below && (empty || leaving) ? (
          <div className="dock-recents" data-off={empty ? undefined : ""} inert={!empty} onTransitionEnd={() => setLeaving(false)} onTransitionCancel={() => setLeaving(false)}>
            {below}
          </div>
        ) : null}
      </div>
    </div>
  );
}
