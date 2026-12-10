"use client";

import type { MouseEvent } from "react";
import type { ArtifactListItem } from "@/lib/artifacts/store";
import { ARTIFACT_KIND_LABEL } from "@/lib/artifacts/title";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { KIND_ICON } from "@/components/chat/artifact-card";
import { chatLabel } from "@/components/chat/chat-row-menu";
import { cn } from "@/lib/utils";
import { formatDay, useInBrowser } from "@/components/browser-date";
import { ErrorLine } from "./panel-chrome";
import type { CursorList } from "@/components/use-cursor-list";

function KindLine({ item }: { item: ArtifactListItem }) {
  const kind = ARTIFACT_KIND_LABEL[item.kind];
  if (item.versionCount < 2) return kind;
  return <>{kind} · <span className="tabular-nums">{item.versionCount}</span> versions</>;
}

function plainClick(event: MouseEvent) {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

function ArtifactRow({ item, selected, inBrowser, onOpen }: { item: ArtifactListItem; selected: boolean; inBrowser: boolean; onOpen: (item: ArtifactListItem) => void }) {
  const KindIcon = KIND_ICON[item.kind];
  return (
    <li>
      {/* A link, so a middle click or a copied address opens this artifact. A plain click opens it in place. */}
      <a
        href={`/artifacts?id=${encodeURIComponent(item.id)}`}
        data-artifact-row={item.lineageId}
        aria-current={selected ? "true" : undefined}
        onClick={(event) => {
          if (!plainClick(event)) return;
          event.preventDefault();
          onOpen(item);
        }}
        onKeyDown={(event) => {
          if (event.key !== " ") return;
          event.preventDefault();
          onOpen(item);
        }}
        className={cn(
          "group flex min-h-14 items-center gap-3 rounded-md px-2 transition-colors duration-(--dur-1) ease-out",
          selected ? "bg-fill-selected text-foreground" : "text-muted-foreground hover:bg-fill-hover hover:text-foreground",
        )}
      >
        <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-md bg-fill-hover text-muted-foreground">
          <KindIcon weight="bold" className="size-4.5" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-baseline gap-2">
            <span className={cn("min-w-0 flex-1 truncate text-sm text-foreground", selected ? "font-ui-strong" : "font-ui")}>{item.title}</span>
            <span className={cn("tabular-nums shrink-0 text-meta transition-colors duration-(--dur-1) ease-out group-hover:text-muted-foreground", selected ? "text-muted-foreground" : "text-tertiary")}>{inBrowser ? formatDay(item.updatedAt) : null}</span>
          </span>
          <span className="flex min-w-0 gap-1 text-meta text-muted-foreground">
            <span className="shrink-0"><KindLine item={item} /></span>
            <span aria-hidden className="shrink-0">·</span>
            <span className="min-w-0 truncate">{chatLabel(item.chatTitle)}</span>
          </span>
        </span>
      </a>
    </li>
  );
}

export function ArtifactList({ list, filtered, selectedLineageId, onOpen, onRetry, onShowMore }: {
  list: CursorList<ArtifactListItem>;
  filtered: boolean;
  selectedLineageId: string | null;
  onOpen: (item: ArtifactListItem) => void;
  onRetry: () => void;
  onShowMore: () => void;
}) {
  const inBrowser = useInBrowser();
  if (list.status === "failed") {
    return (
      <ErrorLine action={<Button onClick={onRetry}>Retry</Button>}>Could not load artifacts</ErrorLine>
    );
  }
  const items = list.status === "done" || list.status === "revalidating" ? list.data.items : [];
  if (list.status !== "done" && items.length === 0) {
    return (
      <div aria-busy="true" className="flex flex-col gap-px px-2">
        <span role="status" className="sr-only">Loading artifacts</span>
        {[0, 1, 2].map((index) => (
          <div key={index} className="flex h-14 items-center gap-3 px-2">
            <Skeleton className="size-8 shrink-0" />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <Skeleton className="h-3.5 w-2/3" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          </div>
        ))}
      </div>
    );
  }
  if (list.status === "done" && items.length === 0) {
    return <p className="px-4 py-2 text-sm text-muted-foreground">{filtered ? "No matching artifacts" : "No artifacts"}</p>;
  }
  return (
    <>
      <ul aria-busy={list.status === "revalidating"} className={cn("flex flex-col gap-px px-2 transition-opacity duration-(--dur-2) ease-out", list.status === "revalidating" && "opacity-60")}>
        {items.map((item) => (
          <ArtifactRow key={item.lineageId} item={item} selected={item.lineageId === selectedLineageId} inBrowser={inBrowser} onOpen={onOpen} />
        ))}
      </ul>
      {list.status === "done" && list.data.more === "failed" ? (
        <ErrorLine action={<Button onClick={onShowMore}>Retry</Button>}>Could not load artifacts</ErrorLine>
      ) : list.status === "done" && list.data.nextCursor !== null ? (
        <div className="px-2 py-2">
          <Button variant="ghost" size="xs" disabled={list.data.more === "loading"} onClick={onShowMore} className="w-full">Show more</Button>
        </div>
      ) : null}
    </>
  );
}
