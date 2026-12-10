"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/**
 * The composer's dock (proto/core/css/composer.css .composer-dock): over the thread's pane, outside its scroller, 20px
 * above the bottom edge (12px on a phone) and as wide as the reading column. It publishes `--dock-h` on the pane, the
 * composer's height and that gap, which the thread uses for its end padding and scroll padding. An empty chat lifts the
 * same dock to the middle of the pane with the recent chats under it (empty.css), and the first send drops the lift.
 */
export function ComposerDock({ empty, below, children }: { empty: boolean; below?: ReactNode; children: ReactNode }) {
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
    const layer = element?.firstElementChild;
    const form = element?.querySelector("form");
    if (!element || !pane || !layer || !form) return;
    let published = "";
    const publish = () => {
      const next = `${Math.round(form.offsetHeight + parseFloat(getComputedStyle(layer).paddingBottom))}px`;
      if (next === published) return;
      published = next;
      pane.style.setProperty("--dock-h", next);
    };
    // The layer's box holds the gap under the form, so a change of the gap alone is seen too.
    const observer = new ResizeObserver(publish);
    observer.observe(form);
    observer.observe(layer, { box: "border-box" });
    return () => {
      observer.disconnect();
      pane.style.removeProperty("--dock-h");
    };
  }, []);
  return (
    <div
      ref={dock}
      data-composer-dock=""
      data-phase={empty ? "empty" : "chat"}
      data-empty-chat={empty ? "" : undefined}
      data-moved={moved ? "" : undefined}
      className="composer-dock"
    >
      <div className="dock-layer">
        <div data-pane-move="half" className="dock-col">
          {children}
          {below && (empty || leaving) ? (
            <div className="dock-recents" data-off={empty ? undefined : ""} inert={!empty} onTransitionEnd={() => setLeaving(false)} onTransitionCancel={() => setLeaving(false)}>
              {below}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
