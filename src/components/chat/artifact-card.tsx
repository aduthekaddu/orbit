"use client";

import { AtomIcon, BrowserIcon, FileSvgIcon, type Icon } from "@phosphor-icons/react";
import type { MouseEvent, Ref } from "react";
import type { ArtifactKind } from "@/lib/artifacts/detect";
import { KindLine } from "@/components/artifacts/panel-chrome";
import { Button } from "@/components/ui/button";

export const KIND_ICON: Record<ArtifactKind, Icon> = { html: BrowserIcon, svg: FileSvgIcon, react: AtomIcon };

/**
 * An artifact in the thread: its kind, title, and type, with Open, and Edit when the reply can be edited. It is the
 * prototype's code block (reply.css .code): a sunken surface with a 5% ink ring and no shadow.
 * `version` is its place in a lineage of several versions. `onPreload` starts loading what Open shows.
 */
export function ArtifactCard({ kind, title, openerKey, version, streaming, onOpen, onPreload, onEdit, editRef }: {
  kind: ArtifactKind;
  title: string;
  openerKey?: string;
  version?: number;
  streaming: boolean;
  onOpen: (event: MouseEvent<HTMLButtonElement>) => void;
  onPreload?: () => void;
  onEdit?: () => void;
  editRef?: Ref<HTMLButtonElement>;
}) {
  const KindIcon = KIND_ICON[kind];
  return (
    <div
      data-artifact-card=""
      data-streaming={streaming ? "true" : undefined}
      className="my-4 flex h-14 max-w-chat items-center gap-3 rounded-lg bg-sunken py-2.5 pr-2.5 pl-3 font-sans inset-ring inset-ring-foreground/5"
    >
      <div aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-md bg-fill-hover text-muted-foreground">
        <KindIcon weight="bold" className="size-4.5" />
      </div>
      <div className="min-w-0 flex-1">
        {/* While the reply streams, the light of the running label (the activity line's shimmer) crosses the title. The light is a copy of the title that assistive technology skips, so the title is read once. */}
        <p className="relative truncate text-sm font-ui-strong text-foreground">
          {title}
          {streaming ? <span aria-hidden className="pointer-events-none absolute inset-0 truncate select-none shimmer-text">{title}</span> : null}
        </p>
        <p className="truncate text-meta text-tertiary"><KindLine kind={kind} version={version} /></p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {onEdit ? (
          <Button ref={editRef} variant="ghost" size="xs" aria-label="Edit code" onClick={onEdit}>
            Edit
          </Button>
        ) : null}
        <Button data-artifact-opener={openerKey} aria-label={`Open ${title}`} disabled={streaming} onClick={onOpen} onPointerEnter={onPreload} onFocus={onPreload}>
          Open
        </Button>
      </div>
    </div>
  );
}
