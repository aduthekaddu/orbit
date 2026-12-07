"use client";

import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { WarningCircleIcon } from "@phosphor-icons/react";
import { toolIcon } from "@/components/tools/tool-icon";
import { Alert, canTest, FixLink, movesFocus, StatusWord, TestButton, useToolTest } from "@/components/tools/tool-status";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { ToolView } from "@/lib/tools/status";
import { cn } from "@/lib/utils";
import { useOpeningFocus } from "@/components/lazy-feature";
import { isOff, locked, ToolsContext, useToolsState, type AvailableTool, type ToolsStore } from "./tools-sheet";

/** Reads the status when the sheet opens, which mounts this panel, and again when the tab is shown. */
function useCurrentViews(store: ToolsStore) {
  const current = useSyncExternalStore(store.views.subscribe, store.views.getSnapshot, store.views.getSnapshot);
  useEffect(() => {
    void store.views.refresh();
    const shown = () => {
      if (document.visibilityState === "visible") void store.views.refresh();
    };
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  }, [store]);
  return current;
}

export function ToolsPanel({ layout }: { layout: "popover" | "sheet" }) {
  const tools = useContext(ToolsContext);
  if (!tools) throw new Error("ToolsPanel needs a ToolsProvider");
  const { store, availableTools } = tools;
  const state = useToolsState(store);
  const current = useCurrentViews(store);
  const panel = useOpeningFocus<HTMLDivElement>(layout === "popover");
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
      <div ref={panel} className="min-h-0 flex-1 overflow-y-auto p-1.5 scrollbar-thin">
        {availableTools.length === 0 ? (
          <p className="px-3 py-3 text-meta text-muted-foreground">No tools available</p>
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
              />
            ))}
          </ul>
        )}
        {state.failed ? (
          <div role="alert" className="flex items-center gap-2 px-2 py-1.5 text-meta text-destructive">
            <WarningCircleIcon weight="regular" className="size-3.5 shrink-0" />
            Could not save tools.
          </div>
        ) : null}
        {current.failed ? <Alert text="Could not read tools." /> : null}
      </div>
      <div className="flex justify-end border-t px-2 py-1.5">
        <Button asChild variant="ghost" size="xs" className="text-muted-foreground hover:text-foreground max-sm:min-h-touch">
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
}: {
  tool: AvailableTool;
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
  // Every tool keeps its switch. Under it, a problem shows its word, its reason when it failed, Test, and the next step,
  // always in the same order, so Test stays the same button, with focus, when Text search only turns into Failing.
  const attention = tool.view && needsAttention(tool.view) ? tool.view : null;
  return (
    <li className={cn("flex flex-col rounded-md px-2", attention && "gap-1.5 pb-2")}>
      <div className={cn("flex items-center gap-3", layout === "sheet" ? "min-h-touch" : "min-h-9 pointer-coarse:min-h-touch")}>
        <label htmlFor={id} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-sm text-foreground">
          <Icon weight="regular" className="size-4 shrink-0 text-muted-foreground" />
          <span id={`${id}-label`} className="truncate">{tool.label}</span>
        </label>
        <Switch ref={toggle} id={id} aria-labelledby={`${id}-label`} checked={on} disabled={locked} onCheckedChange={onChange} />
      </div>
      {attention ? (
        <div className="flex min-w-0 flex-col gap-1.5 pl-6.5">
          <StatusWord status={attention.status} />
          {attention.status.state === "failing" ? <Alert text={attention.status.error} /> : null}
          <ToolChecks view={attention} onTested={onTested} />
        </div>
      ) : null}
    </li>
  );
}
