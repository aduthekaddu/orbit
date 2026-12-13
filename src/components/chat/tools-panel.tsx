"use client";

import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { toolIcon } from "@/components/tools/tool-icon";
import { Alert } from "@/components/page/failure";
import { ComposerNotice } from "@/components/files/draft-attachments";
import { canTest, FixLink, movesFocus, StatusWord, TestButton, useToolTest } from "@/components/tools/tool-status";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { ToolView } from "@/lib/tools/status";
import { cn } from "@/lib/utils";
import { isOff, locked, ToolsContext, useToolsState, type AvailableTool, type ToolsStore } from "./tools-sheet";

/** Reads the status when the sheet opens, which mounts this panel, and again when the tab is shown. */
function useCurrentViews(store: ToolsStore, hasMcp: boolean) {
  const current = useSyncExternalStore(store.views.subscribe, store.views.getSnapshot, store.views.getSnapshot);
  useEffect(() => {
    const refresh = () => {
      void store.views.refresh();
      if (hasMcp) void store.mcp.reload();
    };
    refresh();
    const shown = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  }, [store, hasMcp]);
  return current;
}

export function ToolsPanel({ layout }: { layout: "popover" | "sheet" }) {
  const tools = useContext(ToolsContext);
  if (!tools) throw new Error("ToolsPanel needs a ToolsProvider");
  const { store, availableTools } = tools;
  const state = useToolsState(store);
  const mcp = store.mcp.getSnapshot();
  // A changed catalog hides its switch until review. Keep checking when the sheet reopens, even if it hid the last one.
  const current = useCurrentViews(store, mcp.loaded || availableTools.some((tool) => tool.id.startsWith("mcp:")));
  // A Test that leaves the tool with nothing to fix takes its Test button away, so the tool's switch takes focus,
  // unless the person moved focus elsewhere while it ran.
  const [focusId, setFocusId] = useState<string | null>(null);
  const afterTest = (after: ToolView, focused: boolean) => {
    // The store outlives this panel, so a Test that ends after the sheet closed still shows when it opens again.
    store.views.tested(after);
    void store.views.refresh();
    if (focused && !needsAttention(after)) setFocusId(after.id);
  };
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto p-1 scrollbar-thin">
        {availableTools.length === 0 ? (
          <p className="px-2.5 py-1.5 text-meta text-muted-foreground">No tools available</p>
        ) : (
          <ul>
            {availableTools.map((tool) => (
              <ToolSwitch
                key={tool.id}
                tool={{ ...tool, view: current.byId.get(tool.id) ?? tool.view }}
                on={!isOff(state, tool.id)}
                locked={locked(state)}
                layout={layout}
                onChange={(on) => store.toggle(tool.id, on)}
                focus={focusId === tool.id}
                onFocused={() => setFocusId(null)}
                onTested={afterTest}
                mcp={store.mcp}
              />
            ))}
          </ul>
        )}
        {state.failed ? <ComposerNotice kind="error">Could not save tools.</ComposerNotice> : null}
        {mcp.loadError ? <ComposerNotice kind="error">{mcp.loadError}</ComposerNotice> : null}
        {current.failed ? <ComposerNotice kind="error">Could not read tools.</ComposerNotice> : null}
      </div>
      <div className="flex justify-end border-t border-border p-1">
        <Button asChild variant="ghost" size="xs" className="pointer-coarse:h-10 max-sm:min-h-touch">
          <Link href="/tools">Tools</Link>
        </Button>
      </div>
    </>
  );
}

// A tool that reads Text search only or Failing shows its status, Test, and the next step under its switch.
const needsAttention = (view: ToolView) => view.status.state === "limited" || view.status.state === "failing";

/** Test, its own error, and the link that fixes the tool's problem, under the tool's row. */
function ToolChecks({ view, onTested }: { view: ToolView; onTested?: (after: ToolView, focused: boolean) => void }) {
  const button = useRef<HTMLButtonElement | null>(null);
  const removedWhileFocused = useRef(false);
  // React detaches a ref before it takes the element out of the page, so the cleanup sees whether it held focus.
  const holdButton = useCallback((element: HTMLButtonElement | null) => {
    button.current = element;
    if (!element) return;
    return () => {
      if (document.activeElement === element) removedWhileFocused.current = true;
    };
  }, []);
  const { testing, error, test } = useToolTest(view.id, (after) => {
    onTested?.(after, movesFocus({ active: document.activeElement, body: document.body, button: button.current, removedWhileFocused: removedWhileFocused.current }));
  });
  return (
    <>
      {error ? <Alert text={error} /> : null}
      <div className="flex flex-wrap items-center gap-2">
        {canTest(view.status) ? (
          <TestButton
            ref={holdButton}
            testing={testing}
            onClick={() => {
              removedWhileFocused.current = false;
              test();
            }}
          />
        ) : null}
        <FixLink tool={view} />
      </div>
    </>
  );
}

function ToolSwitch({
  tool,
  on,
  locked,
  layout,
  onChange,
  focus,
  onFocused,
  onTested,
  mcp,
}: {
  tool: AvailableTool;
  mcp: ToolsStore["mcp"];
  on: boolean;
  locked: boolean;
  layout: "popover" | "sheet";
  onChange: (on: boolean) => void;
  focus: boolean;
  onFocused: () => void;
  onTested?: (after: ToolView, focused: boolean) => void;
}) {
  const id = useId();
  const Icon = toolIcon(tool.id);
  const toggle = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!focus) return;
    toggle.current?.focus();
    onFocused();
  }, [focus, onFocused]);
  // A successful MCP test removes its button. Move focus only if the button still holds it.
  const returnFocus = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (document.activeElement === button) toggle.current?.focus();
    };
  }, []);
  const failure = tool.failure;
  const row = failure && mcp.getSnapshot().rows.find((entry) => entry.server.id === failure.serverId);
  const attention = tool.view && needsAttention(tool.view) ? tool.view : null;
  const status = attention?.status ?? failure;
  return (
    <li className={cn("flex flex-col rounded-md px-2.5 transition-colors duration-(--dur-1) hover:bg-fill-selected", status && "gap-1.5 pb-2")}>
      <div className={cn("flex items-center gap-3", layout === "sheet" ? "min-h-touch" : "min-h-8 pointer-coarse:min-h-10")}>
        <label htmlFor={id} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-sm text-foreground">
          <Icon weight="bold" className="size-4 shrink-0 text-muted-foreground" />
          <span id={`${id}-label`} className="truncate">{tool.label}</span>
        </label>
        <Switch ref={toggle} id={id} aria-labelledby={`${id}-label`} checked={on} disabled={locked} onCheckedChange={onChange} />
      </div>
      {status ? (
        <div className="flex min-w-0 flex-col gap-1.5 pl-6.5 text-meta">
          <StatusWord status={status} />
          {status.state === "failing" ? <Alert text={status.error} /> : null}
          {attention ? <ToolChecks view={attention} onTested={onTested} /> : null}
          {row?.result.kind === "failed" ? <Alert text={row.result.error} /> : null}
          {failure ? (
            <div>
              <TestButton ref={returnFocus} label="Test connection" testing={row?.action === "testing"} onClick={() => void mcp.test(failure.serverId)} />
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
