"use client";

import { useLayoutEffect, useRef } from "react";
import { dish, padlock, plug, stack } from "@lucasmarkes/hairline";
import { cn } from "@/lib/utils";

// @lucasmarkes/hairline/react defines all 33 figures when it loads, so importing one component ships every figure.
// The plain figures are separate exports, so only these four reach the browser.
const figures = { dish, padlock, plug, stack };

export type FigureName = keyof typeof figures;

/** The same box the package's React components render: empty and 5:4 on the server, drawn into once the page runs. */
export function Figure({ name, className }: { name: FigureName; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!box.current) return;
    const figure = figures[name](box.current);
    return () => figure.destroy();
  }, [name]);
  return <div ref={box} data-figure={name} className={cn("w-full", className)} style={{ aspectRatio: "5 / 4" }} />;
}
