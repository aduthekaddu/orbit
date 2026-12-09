"use client";

import { useState } from "react";
import { z } from "zod";
import { ModelBadges } from "@/components/model-badges";
import { Alert } from "@/components/page/failure";
import { RowControls, RowShell, RowText } from "@/components/page/row";
import { Section } from "@/components/page/section";
import { Status, type StatusTone } from "@/components/page/status";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { listOf, loadedList, type ModelLists } from "@/components/use-model-lists";
import type { PickableConnection } from "@/lib/connections";
import type { ListedModel } from "@/lib/model-list";
import { SEARCH_AFTER_ROWS, searchModels, type ModelList } from "@/lib/model-picker";
import { requestJson, type Loaded } from "@/lib/request-json";

const hiddenBody = z.object({ hidden: z.array(z.string()) });

export function ModelListSettings({
  connections,
  lists,
  onRetry,
  onHidden,
}: {
  connections: PickableConnection[];
  lists: ModelLists;
  onRetry: (connectionId: string) => void;
  onHidden: (connectionId: string, hidden: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const rows = connections.reduce((count, connection) => count + (loadedList(listOf(lists, connection.id))?.models.length ?? 0), 0);
  if (connections.length === 0) return null;
  return (
    <Section
      id="models"
      heading="Models"
      headingId="models-heading"
      action={
        rows > SEARCH_AFTER_ROWS ? (
          <Input type="search" aria-label="Search models" placeholder="Search" value={query} onChange={(event) => setQuery(event.target.value)} autoComplete="off" className="w-56 max-w-full" />
        ) : null
      }
    >
      {connections.map((connection) => (
        <ConnectionModels
          key={connection.id}
          connection={connection}
          list={listOf(lists, connection.id)}
          query={query}
          onRetry={() => onRetry(connection.id)}
          onHidden={(hidden) => onHidden(connection.id, hidden)}
        />
      ))}
    </Section>
  );
}

function ConnectionModels({
  connection,
  list,
  query,
  onRetry,
  onHidden,
}: {
  connection: PickableConnection;
  list: Loaded<ModelList>;
  query: string;
  onRetry: () => void;
  onHidden: (hidden: string[]) => void;
}) {
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loaded = loadedList(list);
  const hidden = new Set(loaded?.hidden ?? []);
  const models = loaded ? searchModels(loaded.models, query) : [];

  function toggle(model: ListedModel, show: boolean) {
    if (saving) return;
    setSaving(model.id);
    setError(null);
    void requestJson(
      `/api/connections/${encodeURIComponent(connection.id)}/hidden-models`,
      { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ modelId: model.id, hidden: !show }) },
      {
        parse: hiddenBody,
        onOk: (body) => {
          setSaving(null);
          onHidden(body.hidden);
        },
        onFailed: (failure) => {
          setSaving(null);
          setError((failure.kind === "http" && failure.error) || "Could not save.");
        },
      },
    );
  }

  return (
    <div data-connection-models={connection.id} className="pt-3 first:pt-0">
      <div className="flex items-center justify-between gap-3 pb-1.5">
        <h3 className="min-w-0 wrap-anywhere text-meta font-label text-tertiary">{connection.label}</h3>
        <ListStatus list={list} />
      </div>
      {list.status === "failed" ? (
        <Alert text={(list.failure.kind === "http" && list.failure.error) || "Could not load models."} onRetry={onRetry} className="mt-0 pb-2" />
      ) : !loaded ? (
        <div role="status" aria-label="Loading models" className="flex flex-col gap-2 py-1.5">
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-1/3" />
        </div>
      ) : models.length === 0 ? (
        <p className="py-1.5 text-sm text-muted-foreground">No models</p>
      ) : (
        <ul className="-mx-1 max-h-picker-height overflow-y-auto px-1 scrollbar-thin">
          {models.map((model) => (
            <RowShell as="li" key={model.id}>
              <RowText title={model.id} />
              <RowControls>
                <ModelBadges caps={model.caps} />
                <Switch
                  aria-label={model.id}
                  data-model-shown={model.id}
                  checked={!hidden.has(model.id)}
                  disabled={saving !== null}
                  onCheckedChange={(show) => toggle(model, show)}
                />
              </RowControls>
            </RowShell>
          ))}
        </ul>
      )}
      {error ? <Alert text={error} /> : null}
    </div>
  );
}

const STATUS_TONE: Record<Loaded<ModelList>["status"], StatusTone> = {
  idle: "idle",
  pending: "idle",
  revalidating: "working",
  done: "working",
  failed: "unreachable",
};

// A list that is still loading shows a neutral dot that breathes.
function ListStatus({ list }: { list: Loaded<ModelList> }) {
  const loaded = loadedList(list);
  return (
    <Status data-list-status={list.status} aria-live="polite" tone={STATUS_TONE[list.status]} busy={list.status === "idle" || list.status === "pending"} className="shrink-0 text-meta">
      {list.status === "failed" ? "Failed" : loaded ? (
        <span>
          <span className="tabular-nums text-foreground">{loaded.models.length}</span> {loaded.models.length === 1 ? "model" : "models"}
        </span>
      ) : "Checking"}
    </Status>
  );
}
