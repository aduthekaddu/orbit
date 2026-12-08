"use client";

import { useStateValue } from "@json-render/react";
import { NOTE_PATH } from "@/lib/genui/note";
import { cn } from "@/lib/utils";

type CalloutTone = "info" | "warning" | "success";

// A 2 px rule and the tone as a word for a screen reader; no fill and no icon box (proto/core/SPEC.md part 9).
const TONES: Record<CalloutTone, { rule: string; word: string }> = {
  info: { rule: "border-muted-foreground", word: "Note" },
  warning: { rule: "border-warning", word: "Warning" },
  success: { rule: "border-success", word: "Done" },
};

export function CalloutView({ tone, title, text, statePath }: { tone: CalloutTone; title?: string | null; text: string; statePath?: string | null }) {
  const watched = useStateValue<string>(statePath || NOTE_PATH);
  const extra = statePath && typeof watched === "string" && watched.trim() ? watched : "";
  return (
    <div data-callout data-tone={tone} className={cn("min-w-0 border-l-2 pl-3.5 text-prose break-words text-foreground", TONES[tone].rule)}>
      <span className="sr-only">{TONES[tone].word}</span>
      {title ? <p className="font-ui-strong">{title}</p> : null}
      <p className={title ? "mt-0.5" : undefined}>{text}</p>
      {extra ? <p className="mt-1.5 text-muted-foreground">{extra}</p> : null}
    </div>
  );
}
