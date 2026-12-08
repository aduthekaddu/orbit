"use client";

import { WarningCircleIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

function pretty(value: unknown) {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? "";
  } catch {
    return String(value);
  }
}

/** What Show data opens: every error line, then the raw JSON, as text. */
export function RefusedSource({ error, raw }: { error: string; raw: unknown }) {
  return (
    <div className="grid min-h-0 gap-3">
      <p className="text-sm whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">{error}</p>
      <pre className="fig-source">{pretty(raw)}</pre>
    </div>
  );
}

/** The first line of an error as a sentence: the field path it starts with stays for Show data. */
function readable(line: string) {
  const text = line.replace(/^[\w.$[\]-]+: (?=\S)/, "").trim();
  // A word starts a sentence; a field name such as y in "y 'revenue' is not a column" keeps its case.
  return /^[a-z][a-z]/.test(text) ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/**
 * A spec that cannot be drawn: one quiet line, never red and never an alert. The noun is the figure's, or "view"; the
 * first line of the error follows, and Show data opens every line of it with the raw JSON. A shared copy shows the
 * sentence alone.
 */
export function RefusedLine({ noun, error, raw, shared }: { noun: string; error: string; raw: unknown; shared: boolean }) {
  const [open, setOpen] = useState(false);
  const first = shared ? "" : readable(error.split("\n")[0]);
  return (
    <div data-genui-fallback className="fig-refused">
      <p className="fig-refused-text">
        <WarningCircleIcon weight="regular" aria-hidden className="size-3.5" />
        <span>{`Could not draw this ${noun}.`}{first ? ` ${first}` : ""}</span>
      </p>
      {shared ? null : (
        <>
          <div className="fig-refused-actions">
            <Button type="button" variant="ghost" size="xs" className="pointer-coarse:h-10" onClick={() => setOpen(true)}>Show data</Button>
          </div>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)] overflow-y-auto sm:max-w-2xl">
              <DialogTitle>Data</DialogTitle>
              <RefusedSource error={error} raw={raw} />
            </DialogContent>
          </Dialog>
        </>
      )}
    </div>
  );
}
