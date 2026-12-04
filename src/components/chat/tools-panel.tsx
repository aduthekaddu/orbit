"use client";

import { useContext, useId } from "react";
import Link from "next/link";
import { WarningCircleIcon } from "@phosphor-icons/react";
import { toolIcon } from "@/components/tools/tool-icon";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { useOpeningFocus } from "@/components/lazy-feature";
import { isOff, locked, ToolsContext, useToolsState, type AvailableTool } from "./tools-sheet";

export function ToolsPanel({ layout }: { layout: "popover" | "sheet" }) {
  const tools = useContext(ToolsContext);
  if (!tools) throw new Error("ToolsPanel needs a ToolsProvider");
  const { store, availableTools } = tools;
  const state = useToolsState(store);
  const panel = useOpeningFocus<HTMLDivElement>(layout === "popover");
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
                tool={tool}
                on={!isOff(state, tool.id)}
                locked={locked(state)}
                layout={layout}
                onChange={(on) => store.toggle(tool.id, on)}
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
      </div>
      <div className="flex justify-end border-t px-2 py-1.5">
        <Button asChild variant="ghost" size="xs" className="text-muted-foreground hover:text-foreground max-sm:min-h-touch">
          <Link href="/tools">Tools</Link>
        </Button>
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
}: {
  tool: AvailableTool;
  on: boolean;
  locked: boolean;
  layout: "popover" | "sheet";
  onChange: (on: boolean) => void;
}) {
  const id = useId();
  const Icon = toolIcon(tool.id);
  return (
    <li className={cn("flex items-center gap-3 rounded-md px-2", layout === "sheet" ? "min-h-touch" : "min-h-9 pointer-coarse:min-h-touch")}>
      <label htmlFor={id} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-sm text-foreground">
        <Icon weight="regular" className="size-4 shrink-0 text-muted-foreground" />
        <span id={`${id}-label`} className="truncate">{tool.label}</span>
      </label>
      <Switch id={id} aria-labelledby={`${id}-label`} checked={on} disabled={locked} onCheckedChange={onChange} />
    </li>
  );
}
