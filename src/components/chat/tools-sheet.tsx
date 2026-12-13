"use client";

import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react";
import { z } from "zod";
import { SlidersHorizontalIcon } from "@phosphor-icons/react";
import { composerButtonClass } from "@/components/files/draft-attachments";
import { WordTip } from "./icon-action";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { useDesktop } from "@/components/use-desktop";
import { createMcpServers } from "@/components/tools/mcp-servers-store";
import { mcpSheetTools, type McpFailure } from "@/components/tools/mcp-view";
import { toolListSchema } from "@/components/tools/tool-status";
import { requestJson } from "@/lib/request-json";
import type { ToolView } from "@/lib/tools/status";
import { ToolsPanel } from "./tools-panel";

export type AvailableTool = { id: string; label: string; view?: ToolView; failure?: McpFailure };

type ToolsState = {
  // draft: no chats row yet, so a switch changes only `committed`. creating: the first send is making the row, so the
  // switches lock until its reply id proves the row exists. checking: that send ended without a reply id, and the
  // switches stay locked until a read says whether the server saved the row. saved: each change goes out as
  // PATCH /api/chats/[id].
  phase: "draft" | "creating" | "checking" | "saved";
  // Tools this chat turned off, as the server holds them, or as a draft will send them.
  committed: ReadonlySet<string>;
  // id to off: what the PATCH in flight changes, and the clicks made since.
  inFlight: ReadonlyMap<string, boolean> | null;
  pending: ReadonlyMap<string, boolean>;
  failed: boolean;
};

export type ToolsStore = ReturnType<typeof createToolsStore>;

type ToolViews = { byId: ReadonlyMap<string, ToolView>; failed: boolean };

/**
 * The tools' status as the server reads it now, kept for as long as the chat is open, since the sheet that shows it
 * mounts and unmounts. A read takes its place in line when it is asked, and a Test result when it arrives, and an answer
 * older than what is shown is ignored, so a slow read cannot bring back a status a Test already changed.
 */
function createToolViews() {
  let views: ToolViews = { byId: new Map(), failed: false };
  let issued = 0;
  let shown = 0;
  const listeners = new Set<() => void>();
  function show(order: number, change: (current: ToolViews) => ToolViews) {
    if (order < shown) return;
    shown = order;
    views = change(views);
    for (const listener of listeners) listener();
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => views,
    refresh() {
      const order = ++issued;
      return requestJson("/api/tools", {}, {
        parse: toolListSchema,
        onOk: (list) => show(order, () => ({ byId: new Map(list.map((view) => [view.id, view])), failed: false })),
        onFailed: () => show(order, (current) => ({ ...current, failed: true })),
      });
    },
    /** A Test's answer, which is newer than every read asked before it arrived. */
    tested(view: ToolView) {
      show(++issued, (current) => ({ byId: new Map(current.byId).set(view.id, view), failed: false }));
    },
  };
}

const savedChat = z.object({ disabledTools: z.array(z.string()) });

export const locked = (state: ToolsState) => state.phase === "creating" || state.phase === "checking";

export function isOff(state: ToolsState, id: string) {
  return state.pending.get(id) ?? state.inFlight?.get(id) ?? state.committed.has(id);
}

// Clicks that end where the server already is send nothing.
function unsaved(changes: Iterable<[string, boolean]>, committed: ReadonlySet<string>) {
  return new Map([...changes].filter(([id, off]) => off !== committed.has(id)));
}

// Only the switches that moved, so the server keeps what another tab changed meanwhile.
function switches(changes: ReadonlyMap<string, boolean>) {
  const ids = (off: boolean) => [...changes].filter(([, value]) => value === off).map(([id]) => id).sort();
  return { toolsOff: ids(true), toolsOn: ids(false) };
}

/** One chat's tool switches. A saved chat sends one PATCH at a time and folds clicks made meanwhile into the next. */
export function createToolsStore({ chatId, initialDisabledTools, draft }: { chatId: string; initialDisabledTools: readonly string[]; draft: boolean }) {
  let state: ToolsState = { phase: draft ? "draft" : "saved", committed: new Set(initialDisabledTools), inFlight: null, pending: new Map(), failed: false };
  const listeners = new Set<() => void>();
  const views = createToolViews();
  let flushes: (() => void)[] = [];
  const url = `/api/chats/${encodeURIComponent(chatId)}`;

  function set(next: ToolsState) {
    state = next;
    for (const listener of listeners) listener();
    if (state.phase === "checking" || state.inFlight !== null || state.pending.size > 0) return;
    const done = flushes;
    flushes = [];
    for (const resolve of done) resolve();
  }

  function send() {
    if (state.phase !== "saved" || state.inFlight !== null || state.pending.size === 0) return;
    const carried = state.pending;
    // Clicks made while the PATCH was out still save, unless the server already holds them.
    const settle = (committed: ReadonlySet<string>, failed: boolean) => {
      set({ ...state, committed, inFlight: null, pending: unsaved(state.pending, committed), failed });
      send();
    };
    set({ ...state, inFlight: carried, pending: new Map() });
    void requestJson(
      url,
      { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(switches(carried)) },
      {
        parse: savedChat,
        onOk: (body) => settle(new Set(body.disabledTools), false),
        // The PATCH may have saved before its answer was lost, so the switches take the list the server holds now.
        // Only when that read fails too does what the PATCH carried go back.
        onFailed: () => {
          void requestJson(url, { method: "GET" }, {
            parse: savedChat,
            onOk: (body) => {
              const committed = new Set(body.disabledTools);
              settle(committed, unsaved(carried, committed).size > 0);
            },
            onFailed: () => settle(state.committed, true),
          });
        },
      },
    );
  }

  // `stored` is the row's list when the page or a read finds the chat saved after a send that lost its reply id.
  // Switches changed since then save on top of it.
  function chatCreated(stored?: readonly string[]) {
    if (state.phase === "saved") return;
    const local = state.committed;
    const committed = stored ? new Set(stored) : local;
    const ids = new Set([...local, ...committed]);
    set({ ...state, phase: "saved", committed, pending: unsaved([...ids].map((id) => [id, local.has(id)]), committed) });
    send();
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => state,
    toggle(id: string, on: boolean) {
      if (locked(state) || isOff(state, id) === !on) return;
      if (state.phase === "draft") {
        const committed = new Set(state.committed);
        if (on) committed.delete(id);
        else committed.add(id);
        set({ ...state, committed });
        return;
      }
      set({ ...state, pending: new Map(state.pending).set(id, !on) });
      send();
    },
    /** Settles once no read or PATCH is out or queued, whether the last one saved or failed. */
    flush() {
      if (state.phase !== "checking" && state.inFlight === null && state.pending.size === 0) return Promise.resolve();
      return new Promise<void>((resolve) => flushes.push(resolve));
    },
    /** The list a draft's first send carries. A saved chat's send carries none, since the server reads its row. */
    draftDisabledTools: () => (state.phase === "saved" ? undefined : [...state.committed].sort()),
    sendStarted() {
      if (state.phase === "draft") set({ ...state, phase: "creating" });
    },
    // A send can fail after the server saved the row, and then the row's list, not this one, drives later replies.
    sendFinished() {
      if (state.phase !== "creating") return;
      set({ ...state, phase: "checking" });
      void requestJson(url, { method: "GET" }, {
        parse: savedChat,
        onOk: (body) => chatCreated(body.disabledTools),
        // No row, or no answer: the send's own error is on screen, and the switches stay a draft's.
        onFailed: () => {
          if (state.phase === "checking") set({ ...state, phase: "draft" });
        },
      });
    },
    chatCreated,
    views,
    mcp: createMcpServers(),
  };
}

type Tools = { store: ToolsStore; availableTools: AvailableTool[] };

export const ToolsContext = createContext<Tools | null>(null);

export function ToolsProvider({ store, availableTools, children }: Tools & { children: ReactNode }) {
  const mcp = useSyncExternalStore(store.mcp.subscribe, store.mcp.getSnapshot, store.mcp.getSnapshot);
  if (mcp.loaded) {
    availableTools = [...availableTools.filter((tool) => !tool.id.startsWith("mcp:")), ...mcpSheetTools(mcp.rows.map((row) => row.server))];
  }
  return <ToolsContext.Provider value={{ store, availableTools }}>{children}</ToolsContext.Provider>;
}

export function useToolsState(store: ToolsStore) {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/** The composer's Tools button. It opens a popover on desktop and a bottom sheet on phones. */
export function ToolsTrigger() {
  const tools = useContext(ToolsContext);
  return tools ? <Trigger {...tools} /> : null;
}

function Trigger({ store, availableTools }: Tools) {
  const state = useToolsState(store);
  const desktop = useDesktop();
  const [open, setOpen] = useState(false);
  const offCount = availableTools.filter((tool) => isOff(state, tool.id)).length;

  const label = offCount > 0 ? `Tools (${offCount} off)` : "Tools";
  const button = (
    <button type="button" data-tools-trigger aria-label={label} className={composerButtonClass}>
      <SlidersHorizontalIcon weight="bold" aria-hidden />
      <span className="cmp-word">Tools</span>
      {offCount > 0 ? <span className="cmp-count tabular-nums">{offCount} off</span> : null}
    </button>
  );

  if (desktop) {
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <WordTip label={label}>
          <PopoverTrigger asChild>{button}</PopoverTrigger>
        </WordTip>
        <PopoverContent
          side="top"
          align="start"
          collisionPadding={8}
          aria-label="Tools"
          data-tools-sheet="popover"
          className="flex max-h-[min(var(--spacing-picker-height),var(--radix-popover-content-available-height))] w-64 flex-col overflow-hidden"
        >
          <ToolsPanel layout="popover" />
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <WordTip label={label}>
        <SheetTrigger asChild>{button}</SheetTrigger>
      </WordTip>
      <SheetContent data-tools-sheet="sheet">
        <SheetTitle className="border-b px-4 py-3">Tools</SheetTitle>
        <ToolsPanel layout="sheet" />
      </SheetContent>
    </Sheet>
  );
}
