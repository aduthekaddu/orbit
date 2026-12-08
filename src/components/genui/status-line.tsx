"use client";

import type { ReactNode } from "react";

/**
 * The status line: what a figure says about the mark under the hand takes the caption's place, so at rest a figure
 * carries one message. Every line it can say sits, unseen, in the same grid cell, so the line keeps the height of the
 * longest at the current width and picking never moves what is below (proto/figures/js/figure.js statusLine()).
 */
export function StatusLine({ current, every }: { current: ReactNode | null; every: ReactNode[] }) {
  return (
    <>
      <p data-fig-status aria-live="polite" className="fig-status">{current}</p>
      <span aria-hidden data-fig-skip className="fig-status-sizer">
        {every.map((line, index) => <p key={index} className="fig-status">{line}</p>)}
      </span>
    </>
  );
}
