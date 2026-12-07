"use client";

import { useEffect, useId, useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { z } from "zod";
import { CaretRightIcon } from "@phosphor-icons/react";
import { SyntaxHighlighter } from "@/components/chat/code-block";
import { OrbitMark } from "@/components/orbit-mark";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { nextReload, requestJson, type Loaded, type RequestFailure } from "@/lib/request-json";
import { TOOL_IDS, type ToolId } from "@/lib/tools/metadata";
import type { ToolInspection, ToolView } from "@/lib/tools/status";
import { cn } from "@/lib/utils";
import { toolIcon } from "./tool-icon";
import { Alert, canTest, checkSchema, FixLink, setupSchema, StatusWord, toolListSchema } from "./tool-status";

const inspectionSchema: z.ZodType<ToolInspection> = z.object({
  id: z.enum(TOOL_IDS),
  setup: setupSchema,
  instruction: z.string().nullable(),
  tools: z.array(z.object({ name: z.string(), description: z.string(), inputSchema: z.record(z.string(), z.unknown()) })),
  error: z.string().optional(),
});

type TestRun =
  | { status: "idle" }
  | { status: "pending" }
  | { status: "passed"; summary: string; ms: number }
  | { status: "failed"; error: string };

type ToolRow = { tool: ToolView; open: boolean; details: Loaded<ToolInspection>; test: TestRun };

type ToolsListStore = ReturnType<typeof createToolsList>;

const failureText = (failure: RequestFailure, fallback: string) => (failure.kind === "http" && failure.error) || fallback;

// A load that failed, or answered with the tool's own error, runs again when the row opens.
const needsLoad = (details: Loaded<ToolInspection>) =>
  details.status === "idle" || details.status === "failed" || (details.status === "done" && details.data.error !== undefined);

// What a status says and when, so a view that differs from another one is a later look at the tool.
const stampOf = ({ status }: ToolView) =>
  [status.state, "setup" in status ? status.setup.state : "", "lastGoodAt" in status ? status.lastGoodAt : "", "failedAt" in status ? status.failedAt : ""].join("|");

/**
 * The /tools rows. `toggle`, `test`, and `retry` each settle once their request has. `onTested` runs after a Test
 * answers, so the page can refresh what other places show. `adopt` and `refresh` take the views of a later read and drop a
 * Test result they replace. A read takes its place in line when it is asked, a render or a Test result when it arrives,
 * and an answer older than what the rows show is ignored.
 */
export function createToolsList(initial: ToolView[], onTested?: () => void) {
  let rows: readonly ToolRow[] = initial.map((tool) => ({ tool, open: false, details: { status: "idle" }, test: { status: "idle" } }));
  const listeners = new Set<() => void>();
  const loads = new Map<ToolId, AbortController>();
  let issued = 0;
  let shown = 0;
  let readFailed = false;

  const rowOf = (id: ToolId) => rows.find((row) => row.tool.id === id);

  function notify() {
    for (const listener of listeners) listener();
  }

  function update(id: ToolId, change: (row: ToolRow) => ToolRow) {
    rows = rows.map((row) => (row.tool.id === id ? change(row) : row));
    notify();
  }

  function show(order: number, views: ToolView[]) {
    if (order < shown) return;
    shown = order;
    for (const view of views) {
      const row = rowOf(view.id);
      if (!row || row.tool === view) continue;
      // A Test result older than the status shown no longer says what the row shows.
      const older = stampOf(row.tool) !== stampOf(view);
      update(view.id, (current) => ({ ...current, tool: view, test: older && current.test.status !== "pending" ? { status: "idle" } : current.test }));
      reloadAfter(view.id, row.tool, view);
    }
  }

  function load(id: ToolId, from: (details: Loaded<ToolInspection>) => Loaded<ToolInspection> = () => ({ status: "pending" })) {
    loads.get(id)?.abort();
    const controller = new AbortController();
    loads.set(id, controller);
    update(id, (row) => ({ ...row, details: from(row.details) }));
    return requestJson(`/api/tools/${id}`, { signal: controller.signal }, {
      parse: inspectionSchema,
      onOk: (data) => update(id, (row) => ({ ...row, details: { status: "done", data } })),
      onFailed: (failure) => update(id, (row) => ({ ...row, details: { status: "failed", failure } })),
    });
  }

  // A status that moves, a setup included, can change what the model gets, so the definitions load again.
  function reloadAfter(id: ToolId, before: ToolView, after: ToolView) {
    const state = ({ status }: ToolView) => (status.state === "off" ? `off:${status.setup.state}` : status.state);
    if (state(before) === state(after)) return;
    if (rowOf(id)?.open) {
      void load(id, nextReload);
      return;
    }
    loads.get(id)?.abort();
    update(id, (row) => ({ ...row, details: { status: "idle" } }));
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => rows,
    getReadFailed: () => readFailed,
    async toggle(id: ToolId) {
      const row = rowOf(id);
      if (!row) return;
      update(id, (current) => ({ ...current, open: !current.open }));
      if (!row.open && needsLoad(row.details)) await load(id);
    },
    async test(id: ToolId) {
      const row = rowOf(id);
      if (!row || row.test.status === "pending") return;
      update(id, (current) => ({ ...current, test: { status: "pending" } }));
      await requestJson(`/api/tools/${id}/test`, { method: "POST" }, {
        parse: checkSchema,
        onOk: (body) => {
          shown = ++issued;
          update(id, (current) => ({
            ...current,
            tool: body.tool,
            test: body.ok ? { status: "passed", summary: body.summary, ms: body.ms } : { status: "failed", error: body.error },
          }));
          reloadAfter(id, row.tool, body.tool);
          onTested?.();
        },
        onFailed: (failure) => update(id, (current) => ({ ...current, test: { status: "failed", error: failureText(failure, "Could not test.") } })),
      });
    },
    retry: (id: ToolId) => load(id),
    adopt(views: ToolView[]) {
      show(++issued, views);
    },
    /** Reads the tools' status again, as when the tab is shown. */
    refresh() {
      const order = ++issued;
      return requestJson("/api/tools", {}, {
        parse: toolListSchema,
        onOk: (views) => {
          if (order < shown) return;
          readFailed = false;
          show(order, views);
          notify();
        },
        onFailed: () => {
          if (order < shown) return;
          readFailed = true;
          notify();
        },
      });
    },
  };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago `iso` was. A server clock a little ahead of the reader's still reads `now`. */
export function relativeTime(iso: string, nowMs: number) {
  const elapsed = nowMs - Date.parse(iso);
  if (elapsed < MINUTE) return "now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} hr ago`;
  return `${Math.floor(elapsed / DAY)} d ago`;
}

// The reader's clock, read only in the browser so the server never prints its own. It ticks while the page is
// open, so `now` turns into `1 min ago`.
let clock: number | null = null;
let ticker: ReturnType<typeof setInterval> | undefined;
const clockListeners = new Set<() => void>();

export function subscribeClock(listener: () => void) {
  clockListeners.add(listener);
  ticker ??= setInterval(() => {
    clock = Date.now();
    for (const notify of clockListeners) notify();
  }, 30_000);
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size > 0) return;
    clearInterval(ticker);
    ticker = undefined;
    clock = null;
  };
}

export const readClock = () => (clock ??= Date.now());
export const noClock = () => null;

export function formatMs(ms: number) {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

const UNREADABLE: Partial<Record<ToolId, string>> = { web_search: "Key unreadable", github: "Token unreadable" };

export function ToolsListView({ list }: { list: ToolsListStore }) {
  const rows = useSyncExternalStore(list.subscribe, list.getSnapshot, list.getSnapshot);
  const readFailed = useSyncExternalStore(list.subscribe, list.getReadFailed, list.getReadFailed);
  return (
    <>
      {readFailed ? <Alert text="Could not read tools." /> : null}
      <ul className="divide-y rounded-xl border bg-card shadow-card">
        {rows.map((row) => (
          <ToolRowItem key={row.tool.id} row={row} list={list} />
        ))}
      </ul>
    </>
  );
}

export function ToolsList({ initial }: { initial: ToolView[] }) {
  const router = useRouter();
  const [list] = useState(() => createToolsList(initial, () => router.refresh()));
  useEffect(() => list.adopt(initial), [list, initial]);
  // A Test in another tab shows here once this tab is shown again.
  useEffect(() => {
    const shown = () => {
      if (document.visibilityState === "visible") void list.refresh();
    };
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  }, [list]);
  return <ToolsListView list={list} />;
}

function ToolRowItem({ row, list }: { row: ToolRow; list: ToolsListStore }) {
  const { tool, open, test } = row;
  const id = useId();
  const triggerId = `${id}trigger`;
  const panelId = `${id}panel`;
  const now = useSyncExternalStore(subscribeClock, readClock, noClock);
  const Icon = toolIcon(tool.id);
  const lastGoodAt = "lastGoodAt" in tool.status ? tool.status.lastGoodAt : null;
  const pending = test.status === "pending";
  const failing = tool.status.state === "failing" ? tool.status : null;
  const error = test.status === "failed" ? test.error : failing?.error ?? null;
  // The next step beside a failure, or the setup steps beside Text search only.
  const fix = failing || tool.status.state === "limited" ? <FixLink tool={tool} className="-ml-2.5 self-start" /> : null;
  const off = tool.status.state === "off" ? tool.status : null;
  const unreadable = off?.setup.state === "unreadable" ? UNREADABLE[tool.id] : undefined;

  let action: ReactNode = null;
  if (canTest(tool.status)) {
    action = (
      <Button variant="outline" size="sm" aria-disabled={pending || undefined} aria-busy={pending || undefined} onClick={() => void list.test(tool.id)} className="ml-auto aria-disabled:cursor-default aria-disabled:opacity-50 max-sm:min-h-touch">
        {pending ? <OrbitMark busy tone="mono" className="size-3.5" /> : null}
        {pending ? "Testing" : "Test"}
      </Button>
    );
  } else if (off && tool.configureHref) {
    action = (
      <Button asChild variant="outline" size="sm" className="ml-auto max-sm:min-h-touch">
        <Link href={tool.configureHref}>Set up</Link>
      </Button>
    );
  }
  const time = lastGoodAt && now !== null ? (
    <time dateTime={lastGoodAt} className="num text-meta text-muted-foreground">
      {relativeTime(lastGoodAt, now)}
    </time>
  ) : null;

  return (
    <li data-tool-row={tool.id}>
      <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3 sm:px-5 sm:py-3.5">
        <button
          type="button"
          id={triggerId}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => void list.toggle(tool.id)}
          className="group flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md text-left outline-none focus-visible:ring-focus focus-visible:ring-ring/50 max-sm:min-h-touch max-sm:w-full"
        >
          <CaretRightIcon
            weight="regular"
            className={cn("size-3.5 shrink-0 text-muted-foreground transition-[rotate,color] duration-200 ease-orbit group-hover:text-foreground", open && "rotate-90")}
          />
          <Icon weight="regular" className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate text-sm font-medium text-foreground">{tool.label}</span>
          <StatusWord status={tool.status} className="max-sm:ml-auto" />
        </button>
        {time || action ? (
          <div className="flex shrink-0 items-center gap-3">
            {time}
            {action}
          </div>
        ) : null}
      </div>
      {unreadable || error || fix || test.status === "passed" ? (
        <div className="-mt-1 flex flex-col gap-1 px-4 pb-3 sm:pr-5 sm:pb-3.5 sm:pl-17.5">
          {unreadable ? <p className="text-meta text-destructive">{unreadable}</p> : null}
          {error ? <Alert text={error} /> : null}
          {fix}
          {test.status === "passed" ? (
            <p role="status" className="num text-meta text-muted-foreground">
              {test.summary} · {formatMs(test.ms)}
            </p>
          ) : null}
        </div>
      ) : null}
      {open ? (
        <div id={panelId} role="region" aria-labelledby={triggerId} className="px-4 pb-4 sm:pr-5 sm:pl-17.5">
          <ToolDetails row={row} list={list} />
        </div>
      ) : null}
    </li>
  );
}

function ToolDetails({ row, list }: { row: ToolRow; list: ToolsListStore }) {
  const { tool, details } = row;
  if (details.status === "idle" || details.status === "pending") {
    return (
      <div role="status" aria-label="Loading tool details" className="flex flex-col gap-2">
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }
  const configureLink = tool.status.state !== "off" && tool.configureHref ? (
    <div className="flex justify-end">
      <Button asChild variant="ghost" size="xs" className="text-muted-foreground hover:text-foreground max-sm:min-h-touch">
        <Link href={tool.configureHref}>Configure</Link>
      </Button>
    </div>
  ) : null;
  const failed = (text: string) => (
    <div className="flex flex-col gap-2">
      <Alert text={text} onRetry={() => void list.retry(tool.id)} />
      {configureLink}
    </div>
  );
  if (details.status === "failed") return failed(failureText(details.failure, "Could not load tool details."));
  if (details.data.error !== undefined) return failed(details.data.error);
  const { instruction, tools } = details.data;
  if (tools.length === 0) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-meta text-muted-foreground">Not sent to the model</p>
        {configureLink}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {tools.map((modelTool) => (
        <div key={modelTool.name} className="flex min-w-0 flex-col gap-1.5">
          <p className="font-mono text-sm font-medium break-all">{modelTool.name}</p>
          {modelTool.description ? <p className="text-meta text-muted-foreground">{modelTool.description}</p> : null}
          <SyntaxHighlighter standalone language="json" code={JSON.stringify(modelTool.inputSchema, null, 2)} />
        </div>
      ))}
      {instruction !== null ? (
        <div className="flex flex-col gap-1.5">
          <h3 className="text-meta font-medium text-muted-foreground">System instruction</h3>
          <p className="rounded-lg border bg-surface-sunken px-3 py-2 text-meta whitespace-pre-wrap break-words">{instruction}</p>
        </div>
      ) : null}
      {configureLink}
    </div>
  );
}
