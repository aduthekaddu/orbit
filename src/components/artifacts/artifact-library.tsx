"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { z } from "zod";
import { ArrowLeftIcon } from "@phosphor-icons/react";
import type { Artifact, ArtifactKind } from "@/lib/artifacts/detect";
import type { ArtifactDetail, ArtifactListItem, ArtifactPage, ArtifactVersionSummary } from "@/lib/artifacts/store";
import { requestJson, useLatestRequest } from "@/lib/request-json";
import { PageFrame } from "@/components/page/page-frame";
import { updateListItems, useCursorList } from "@/components/use-cursor-list";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollFade } from "@/components/ui/scroll-fade";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { rememberArtifactCode } from "./artifact-diff";
import { ArtifactList } from "./artifact-list";
import { ArtifactPanel, type RenameResult } from "./artifact-panel";
import { ErrorLine, PanelBar, TOUCH_ICON } from "./panel-chrome";
import { versionSummary } from "./artifact-versions";

const WIDE_SCREEN = "(min-width: 1024px)";

const kind = z.enum(["html", "svg", "react"]);
const language = z.enum(["html", "svg", "jsx", "tsx"]);

const listItem = z.object({
  id: z.string(),
  lineageId: z.string(),
  kind,
  language,
  title: z.string(),
  derivedTitle: z.string(),
  userTitle: z.string().nullable(),
  chatId: z.string(),
  chatTitle: z.string(),
  messageId: z.string(),
  key: z.string(),
  versionCount: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
}) satisfies z.ZodType<ArtifactListItem>;

const artifactPage = z.object({ items: z.array(listItem), nextCursor: z.string().nullable() }) satisfies z.ZodType<ArtifactPage>;

const artifactDetail = z.object({
  id: z.string(),
  chatId: z.string(),
  chatTitle: z.string(),
  messageId: z.string(),
  textOrdinal: z.number(),
  blockIndex: z.number(),
  key: z.string(),
  kind,
  language,
  code: z.string(),
  title: z.string(),
  derivedTitle: z.string(),
  userTitle: z.string().nullable(),
  lineageId: z.string(),
  number: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  versions: z.array(versionSummary),
}) satisfies z.ZodType<ArtifactDetail>;

const detailBody = z.object({ artifact: artifactDetail });

type KindFilter = ArtifactKind | "all";
type Filter = { q: string; kind: KindFilter };

const KIND_FILTERS: { value: KindFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "html", label: "HTML" },
  { value: "svg", label: "SVG" },
  { value: "react", label: "React" },
];

/**
 * The right pane. While another version of the same lineage loads, `previous` keeps the open one on screen, so stepping
 * through versions never flashes. `lineageId` marks the row at once, before the detail arrives. A version loaded
 * before shows at once as `refreshing` while it loads again, since another tab may have edited or renamed it.
 */
type DetailState =
  | { status: "ready"; detail: ArtifactDetail }
  | { status: "refreshing"; detail: ArtifactDetail }
  | { status: "loading"; id: string; lineageId: string | null; previous: ArtifactDetail | null }
  | { status: "failed"; id: string }
  | { status: "missing"; id: string };

/** A phone shows one pane: the list, or the detail an explicit `?id=` asks for. */
type Selection = { detail: DetailState | null; explicit: boolean };

function isFiltered(filter: Filter) {
  return filter.q.trim() !== "" || filter.kind !== "all";
}

function listUrl(filter: Filter, cursor?: string) {
  const params = new URLSearchParams();
  const q = filter.q.trim();
  if (q) params.set("q", q);
  if (filter.kind !== "all") params.set("kind", filter.kind);
  if (cursor) params.set("cursor", cursor);
  const search = params.toString();
  return search ? `/api/artifacts?${search}` : "/api/artifacts";
}

function artifactKey(item: ArtifactListItem) {
  return item.lineageId;
}

function selectionFrom(requestedId: string | null, initialDetail: ArtifactDetail | null): Selection {
  if (requestedId !== null) return { detail: initialDetail ? { status: "ready", detail: initialDetail } : { status: "missing", id: requestedId }, explicit: true };
  return { detail: initialDetail ? { status: "ready", detail: initialDetail } : null, explicit: false };
}

/** Whether `state` still waits for the answer to a request for `id`. A newer selection or a refresh replaces it. */
function awaits(state: DetailState | null, id: string) {
  return (state?.status === "loading" && state.id === id) || (state?.status === "refreshing" && state.detail.id === id);
}

function shownDetail(state: DetailState | null) {
  if (state?.status === "ready" || state?.status === "refreshing") return state.detail;
  if (state?.status === "loading") return state.previous;
  return null;
}

/** The state of a history entry that `openRow` pushed. A reload, Back and Forward keep it with the entry. */
const pushedEntry = z.object({ artifactPushed: z.literal(true) });
const isPushed = (state: unknown) => pushedEntry.safeParse(state).success;
type Entry = "replaced" | "pushed" | "leaving";
const entryOf = (state: unknown): Entry => (isPushed(state) ? "pushed" : "replaced");
// Next copies its own fields into the state it is given, so each write gets a new object.
const pushedState = () => ({ artifactPushed: true }) satisfies z.input<typeof pushedEntry>;

function urlWithId(id: string | null) {
  const url = new URL(window.location.href);
  if (id === null) url.searchParams.delete("id");
  else url.searchParams.set("id", id);
  return url;
}

/** A rename made here shows on every row and version of the lineage, also in results loaded before it. */
function withRename<T extends { lineageId: string; derivedTitle: string; title: string; userTitle: string | null }>(row: T, renames: ReadonlyMap<string, string | null>): T {
  if (!renames.has(row.lineageId)) return row;
  const userTitle = renames.get(row.lineageId) ?? null;
  return { ...row, userTitle, title: userTitle ?? row.derivedTitle };
}

function openedRow(root: HTMLElement | null) {
  return root?.querySelector<HTMLElement>('[data-artifact-row][aria-current="true"]') ?? null;
}

function BackBar({ onBack }: { onBack: () => void }) {
  return (
    <PanelBar className="lg:hidden">
      <Button variant="ghost" size="icon" aria-label="Back" onClick={onBack} className={cn("shrink-0 max-[720px]:size-10", TOUCH_ICON)}><ArrowLeftIcon weight="bold" className="size-4.5" /></Button>
    </PanelBar>
  );
}

function DetailPane({ state, renames, onBack, onRetry, onSelectVersion, onRenamed }: {
  state: DetailState | null;
  renames: ReadonlyMap<string, string | null>;
  onBack: () => void;
  onRetry: (id: string) => void;
  onSelectVersion: (version: ArtifactVersionSummary) => void;
  onRenamed: (result: RenameResult) => void;
}) {
  const shown = shownDetail(state);
  const detail = shown && withRename(shown, renames);
  const artifact = useMemo<Artifact | null>(
    () => (shown ? { key: shown.key, kind: shown.kind, language: shown.language, code: shown.code } : null),
    [shown],
  );
  if (detail && artifact) {
    return (
      <ArtifactPanel
        key={detail.lineageId}
        artifact={artifact}
        stored={detail}
        onSelectVersion={onSelectVersion}
        onRenamed={onRenamed}
        openInChatHref={`/c/${detail.chatId}?m=${encodeURIComponent(detail.messageId)}&artifact=${encodeURIComponent(detail.key)}`}
        onBack={onBack}
      />
    );
  }
  if (state?.status === "loading") {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <BackBar onBack={onBack} />
        <span role="status" className="sr-only">Loading artifact</span>
        <div className="flex flex-col gap-3 p-4">
          <Skeleton className="h-5 w-1/3" />
          <Skeleton className="h-40 w-full" />
        </div>
      </div>
    );
  }
  if (state?.status === "failed") {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <BackBar onBack={onBack} />
        <ErrorLine action={<Button onClick={() => onRetry(state.id)}>Retry</Button>}>Could not load artifact</ErrorLine>
      </div>
    );
  }
  if (state?.status === "missing") {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <BackBar onBack={onBack} />
        <p className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">Artifact not found</p>
      </div>
    );
  }
  return null;
}

export function ArtifactLibrary({ initial, requestedId, initialDetail }: {
  initial: ArtifactPage;
  requestedId: string | null;
  initialDetail: ArtifactDetail | null;
}) {
  const [filter, setFilter] = useState<Filter>({ q: "", kind: "all" });
  const { list, load, showMore, replacePage } = useCursorList({ initial, url: listUrl, parse: artifactPage, keyOf: artifactKey });
  const [selection, setSelection] = useState<Selection>(() => selectionFrom(requestedId, initialDetail));
  const [renames, setRenames] = useState<ReadonlyMap<string, string | null>>(() => new Map());
  // A refresh, such as the one after a chat delete, sends a new list and detail, and they replace what this page holds.
  const [server, setServer] = useState({ initial, requestedId, initialDetail });
  if (server.initial !== initial || server.requestedId !== requestedId || server.initialDetail !== initialDetail) {
    setServer({ initial, requestedId, initialDetail });
    setSelection(selectionFrom(requestedId, initialDetail));
    setRenames(new Map());
  }
  const latestDetail = useLatestRequest();
  const filterNow = useRef(filter);
  // Versions already loaded, so stepping back and forth between them shows them at once while they load again.
  const details = useRef(new Map<string, ArtifactDetail>());
  // A pushed detail stays visible while Back waits for popstate.
  const entry = useRef<Entry>("replaced");
  const root = useRef<HTMLDivElement>(null);
  const detailPane = useRef<HTMLElement>(null);

  const remember = useCallback((detail: ArtifactDetail) => {
    details.current.set(detail.id, detail);
    rememberArtifactCode(detail.id, detail.updatedAt, detail.code);
  }, []);

  // The server's first page holds the unfiltered list. A search or a kind filter still open after a refresh runs again.
  // A detail still loading belongs to the page before the refresh, so it is dropped with the versions loaded so far.
  useEffect(() => {
    latestDetail();
    details.current = new Map();
    if (initialDetail) remember(initialDetail);
    if (isFiltered(filterNow.current)) load(filterNow.current, { rows: "unchanged" });
    else replacePage(initial);
  }, [initial, initialDetail, load, replacePage, latestDetail, remember]);

  function applyFilter(next: Filter, delay: "search" | 0) {
    setFilter(next);
    filterNow.current = next;
    if (isFiltered(next)) load(next, { delay });
    else replacePage(initial);
  }

  const showDetail = useCallback((id: string, explicit: boolean, lineageId: string | null) => {
    const known = details.current.get(id);
    setSelection((current) => {
      if (known) return { detail: { status: "refreshing", detail: known }, explicit };
      const shown = shownDetail(current.detail);
      const previous = shown && lineageId !== null && shown.lineageId === lineageId ? shown : null;
      return { detail: { status: "loading", id, lineageId, previous }, explicit };
    });
    const signal = latestDetail();
    void requestJson(`/api/artifacts/${encodeURIComponent(id)}`, { signal }, {
      parse: detailBody,
      onOk: ({ artifact }) => {
        remember(artifact);
        setSelection((current) => {
          if (!awaits(current.detail, id)) return current;
          // An unchanged answer keeps the shown object, so the panel does not render again.
          const shown = shownDetail(current.detail);
          const detail = shown && JSON.stringify(shown) === JSON.stringify(artifact) ? shown : artifact;
          return { ...current, detail: { status: "ready", detail } };
        });
      },
      onFailed: (failure) => setSelection((current) => (awaits(current.detail, id) ? {
        ...current,
        detail: failure.kind === "http" && failure.status === 404 ? { status: "missing", id } : { status: "failed", id },
      } : current)),
    });
  }, [latestDetail, remember]);

  // Rendered at once, so under 1024px the list is on screen again before its row takes focus.
  const showList = useCallback(() => {
    flushSync(() => setSelection((current) => ({ ...current, explicit: false })));
    openedRow(root.current)?.focus();
  }, []);

  // Browser Back and Forward move between the list and a detail the page pushed.
  useEffect(() => {
    entry.current = entryOf(window.history.state);
    function onPopState(event: PopStateEvent) {
      entry.current = entryOf(event.state);
      const id = new URL(window.location.href).searchParams.get("id");
      if (id === null) {
        showList();
      } else {
        showDetail(id, true, null);
      }
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [showDetail, showList]);

  // A refresh, such as the one after a chat rename, writes the entry's state without the mark. Next writes a state
  // that holds its own fields as given, so the mark goes back without a router update.
  useEffect(() => {
    if (entry.current === "pushed" && !isPushed(window.history.state)) window.history.replaceState({ ...window.history.state, ...pushedState() }, "");
  }, [server]);

  // Focus moves to the detail, so the next Tab reaches its first control instead of the rows below.
  function openRow(item: ArtifactListItem) {
    if (window.matchMedia(WIDE_SCREEN).matches) window.history.replaceState(null, "", urlWithId(item.id));
    else {
      window.history.pushState(pushedState(), "", urlWithId(item.id));
      entry.current = "pushed";
    }
    flushSync(() => showDetail(item.id, true, item.lineageId));
    detailPane.current?.focus();
  }

  function selectVersion(version: ArtifactVersionSummary) {
    window.history.replaceState(entry.current === "replaced" ? null : pushedState(), "", urlWithId(version.id));
    showDetail(version.id, true, shownDetail(selection.detail)?.lineageId ?? null);
  }

  function back() {
    switch (entry.current) {
      case "leaving":
        return;
      case "pushed":
        entry.current = "leaving";
        window.history.back();
        return;
      case "replaced":
        window.history.replaceState(null, "", urlWithId(null));
        showList();
    }
  }

  // Radix marks an Escape that already closed one of its layers, such as a tooltip or the Compare with list.
  function leaveDetail(event: KeyboardEvent) {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (window.matchMedia(WIDE_SCREEN).matches) openedRow(root.current)?.focus();
    else back();
  }

  function renamed(result: RenameResult) {
    setRenames((current) => new Map(current).set(result.lineageId, result.userTitle));
  }

  const filtered = isFiltered(filter);
  const listed = useMemo(() => renames.size === 0
    ? list
    : updateListItems(list, (items) => items.map((item) => withRename(item, renames))), [list, renames]);
  const selectedLineageId = selection.detail?.status === "loading" ? selection.detail.lineageId : shownDetail(selection.detail)?.lineageId ?? null;

  if (list.status === "done" && list.data.items.length === 0 && !filtered && !selection.explicit) {
    return (
      <PageFrame title="Artifacts">
        <p className="mt-3 text-sm text-muted-foreground">No artifacts</p>
      </PageFrame>
    );
  }

  const view = selection.explicit ? "detail" : "list";
  return (
    <div ref={root} data-view={view} className="flex h-full min-h-0 min-w-0 flex-1">
      {/* An open artifact hides the list pane and its title from 721 to 1023 wide. The phone's title is the shell's, and two panes show their own. */}
      {view === "detail" ? <h1 className="sr-only max-md:hidden lg:hidden">Artifacts</h1> : null}
      <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col lg:w-80 lg:flex-none lg:shrink-0 lg:border-r", view === "detail" && "max-lg:hidden")}>
        <div className="flex shrink-0 flex-col px-4 pt-7 pb-3 max-md:pt-3">
          <h1 className="text-h1 text-foreground max-md:hidden">Artifacts</h1>
          <Input
            type="search"
            className="mt-4 max-md:mt-0"
            aria-label="Search artifacts"
            placeholder="Search"
            value={filter.q}
            onChange={(event) => applyFilter({ ...filter, q: event.target.value }, "search")}
          />
          <ToggleGroup
            type="single"
            aria-label="Kind"
            className="mt-3"
            value={filter.kind}
            // Radix's single ToggleGroup sends "" when the chosen pill is pressed again.
            onValueChange={(value) => { if (value) applyFilter({ ...filter, kind: value as KindFilter }, 0); }}
          >
            {KIND_FILTERS.map((option) => (
              <ToggleGroupItem key={option.value} value={option.value}>
                {option.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <ScrollFade axis="y" fade="var(--bg-page)" className="flex min-h-0 flex-1 flex-col" scrollerClassName="min-h-0 flex-1 pb-3">
          <ArtifactList
            list={listed}
            filtered={filtered}
            selectedLineageId={selectedLineageId}
            onOpen={openRow}
            onRetry={() => applyFilter(filterNow.current, 0)}
            onShowMore={() => showMore(filterNow.current)}
          />
        </ScrollFade>
      </div>
      <section ref={detailPane} aria-label="Artifact" tabIndex={-1} onKeyDown={leaveDetail} className={cn("flex min-h-0 min-w-0 flex-1 flex-col outline-none", view === "list" && "max-lg:hidden")}>
        <DetailPane
          state={selection.detail}
          renames={renames}
          onBack={back}
          onRetry={(id) => showDetail(id, selection.explicit, null)}
          onSelectVersion={selectVersion}
          onRenamed={renamed}
        />
      </section>
    </div>
  );
}
