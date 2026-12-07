"use client";

import { FeatureBoundary, lazyFeature } from "@/components/lazy-feature";
import type { FigureName } from "./figure";

// A chat draws a figure only when it is empty or has no provider, so the figure's code loads only then. Until it
// runs, the box keeps the figure's 5:4 size, so nothing moves.
const figure = lazyFeature(() => import("./figure").then((module) => module.Figure));

export function LazyFigure({ name, className }: { name: FigureName; className?: string }) {
  return (
    <FeatureBoundary loading={<div className={className} style={{ aspectRatio: "5 / 4", width: "100%" }} />}>
      <figure.Feature name={name} className={className} />
    </FeatureBoundary>
  );
}
