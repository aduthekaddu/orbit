"use client";

import type { ComponentProps } from "react";
import { FeatureBoundary, lazyFeature } from "@/components/lazy-feature";

// Only a chat with no provider to answer it shows this form, so its code loads only then.
const firstRun = lazyFeature(() => import("./first-run").then((module) => module.FirstRun));

export function FirstRun(props: ComponentProps<typeof firstRun.Feature>) {
  return (
    <FeatureBoundary>
      <firstRun.Feature {...props} />
    </FeatureBoundary>
  );
}
