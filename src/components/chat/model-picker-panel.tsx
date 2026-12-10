"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { CheckIcon, MagnifyingGlassIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { EffortGrid } from "@/components/effort-grid";
import { ModelBadges } from "@/components/model-badges";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { menuLabel } from "@/components/ui/menu-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { listOf, loadedList } from "@/components/use-model-lists";
import type { PickableConnection } from "@/lib/connections";
import { DEFAULT_EFFORT, effortLevels } from "@/lib/effort";
import type { ModelChoice } from "@/lib/model-choice";
import type { ListedModel } from "@/lib/model-list";
import { SEARCH_AFTER_ROWS, shownModels, switchModel, type ModelList } from "@/lib/model-picker";
import type { Loaded } from "@/lib/request-json";
import { cn } from "@/lib/utils";
import { choiceLevels, usePicker, type Layout } from "./model-picker";

export function PickerPanel({ layout }: { layout: Layout }) {
  const picker = usePicker();
  const { choice, choose, connections, canManageConnections, lists, load } = picker;
  const [query, setQuery] = useState("");
  const rowCount = connections.reduce((count, connection) => {
    const list = loadedList(listOf(lists, connection.id));
    return count + (list ? shownModels(list).length : 0);
  }, 0);
  const levels = choiceLevels(picker);

  return (
    <>
      {rowCount > SEARCH_AFTER_ROWS ? (
        <div className="relative p-1 pb-0">
          <MagnifyingGlassIcon weight="bold" aria-hidden className="pointer-events-none absolute top-1/2 left-3.5 size-3.5 -translate-y-1/2 text-tertiary" />
          <Input
            type="search"
            data-model-search
            aria-label="Search models"
            placeholder="Search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            autoComplete="off"
            className="pl-8"
          />
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto p-1 scrollbar-thin">
        {connections.length === 0 ? (
          <div className="flex justify-center p-3">
            {canManageConnections ? (
              <Button asChild variant="outline" size="sm">
                <Link href="/settings#connections">Add connection</Link>
              </Button>
            ) : <p className="text-meta text-muted-foreground">No shared connections</p>}
          </div>
        ) : null}
        {connections.map((connection) => (
          <ConnectionGroup
            key={connection.id}
            connection={connection}
            list={listOf(lists, connection.id)}
            query={query}
            choice={choice}
            layout={layout}
            onRetry={() => load(connection.id)}
            onPick={(model) => choose(switchModel(choice?.effort ?? DEFAULT_EFFORT, connection.id, model.id, effortLevels(connection.kind, model.caps)))}
          />
        ))}
      </div>
      <div className="border-t border-border p-1">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 py-1.5 pr-1 pl-2.5">
          <span aria-hidden className="text-sm text-foreground">Effort</span>
          <EffortGrid aria-label="Effort" value={choice?.effort ?? DEFAULT_EFFORT} levels={levels} onChange={(effort) => choice && choose({ ...choice, effort })} className={layout === "sheet" ? "[&>button]:h-touch" : undefined} />
        </div>
      </div>
      <div className="flex justify-end border-t border-border p-1">
        <Button asChild variant="ghost" size="xs" className="pointer-coarse:h-10">
          <Link href="/settings#models">Manage</Link>
        </Button>
      </div>
    </>
  );
}

function ConnectionGroup({
  connection,
  list,
  query,
  choice,
  layout,
  onPick,
  onRetry,
}: {
  connection: PickableConnection;
  list: Loaded<ModelList>;
  query: string;
  choice: ModelChoice | null;
  layout: Layout;
  onPick: (model: ListedModel) => void;
  onRetry: () => void;
}) {
  const headingId = useId();
  const loaded = loadedList(list);
  const models = loaded ? shownModels(loaded, query) : [];
  return (
    <section aria-labelledby={headingId} data-connection-group={connection.id} className="py-1">
      <h3 id={headingId} className={cn(menuLabel, "truncate")}>
        {connection.label}
      </h3>
      {list.status === "failed" ? (
        <div role="alert" className="flex items-center gap-2 px-2.5 py-1.5 text-meta text-destructive">
          <WarningCircleIcon weight="bold" className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{(list.failure.kind === "http" && list.failure.error) || "Could not load models."}</span>
          <Button size="xs" onClick={onRetry}>
            Retry
          </Button>
        </div>
      ) : !loaded ? (
        <div role="status" aria-label="Loading models" className="flex flex-col gap-2 px-2.5 py-2">
          <Skeleton className="h-4 w-3/5" />
          <Skeleton className="h-4 w-2/5" />
        </div>
      ) : models.length === 0 ? (
        <p className="px-2.5 py-1.5 text-meta text-muted-foreground">No models</p>
      ) : (
        <ul>
          {models.map((model) => (
            <li key={model.id}>
              <ModelRow model={model} current={choice?.connectionId === connection.id && choice?.model === model.id} layout={layout} onPick={() => onPick(model)} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ModelRow({ model, current, layout, onPick }: { model: ListedModel; current: boolean; layout: Layout; onPick: () => void }) {
  const badgesId = useId();
  return (
    <button
      type="button"
      data-model-option={model.id}
      aria-pressed={current}
      aria-label={model.id}
      aria-describedby={badgesId}
      onClick={onPick}
      className={cn(
        "group/row flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm text-foreground hover:bg-fill-selected focus-visible:bg-fill-selected focus-visible:-outline-offset-2",
        layout === "sheet" ? "min-h-touch" : "min-h-8",
      )}
    >
      <span className="min-w-0 flex-1 truncate">{model.id}</span>
      <ModelBadges caps={model.caps} id={badgesId} weight="bold" className="text-tertiary group-hover/row:text-muted-foreground group-focus-visible/row:text-muted-foreground" />
      <CheckIcon weight="bold" aria-hidden className={cn("size-4 shrink-0", current ? "text-foreground" : "invisible")} />
    </button>
  );
}
