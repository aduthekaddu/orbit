"use client";

import { z } from "zod";
import type { ArtifactVersionSummary } from "@/lib/artifacts/store";
import { Button } from "@/components/ui/button";
import { ScrollFade } from "@/components/ui/scroll-fade";
import { cn } from "@/lib/utils";
import { PANEL_FADE, ROW_RULE } from "./panel-chrome";

export const versionSummary = z.object({
  id: z.string(),
  number: z.number(),
  messageId: z.string(),
  key: z.string(),
  language: z.enum(["html", "svg", "jsx", "tsx"]),
  derivedTitle: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
}) satisfies z.ZodType<ArtifactVersionSummary>;

/** `v1`, `v2`, `v3`, always on screen while a lineage has more than one version. The open one is on the selected fill. */
export function ArtifactVersions({ versions, currentId, onSelect }: {
  versions: ArtifactVersionSummary[];
  currentId: string;
  onSelect?: (version: ArtifactVersionSummary) => void;
}) {
  if (versions.length < 2) return null;
  return (
    <ScrollFade axis="x" fade={PANEL_FADE} className={cn("h-9 shrink-0 pointer-coarse:h-11", ROW_RULE)} scrollerClassName="h-full">
      <div role="group" aria-label="Versions" className="flex h-full w-max items-center gap-1 px-3">
        {versions.map((version) => {
          const current = version.id === currentId;
          return (
            <Button
              key={version.id}
              variant="ghost"
              size="xs"
              aria-current={current ? "true" : undefined}
              onClick={() => { if (!current) onSelect?.(version); }}
              className={cn("tabular-nums pointer-coarse:min-w-11", current && "bg-fill-selected text-foreground hover:not-disabled:bg-fill-selected")}
            >
              {`v${version.number}`}
            </Button>
          );
        })}
      </div>
    </ScrollFade>
  );
}
