"use client";

import { useEffect, useState } from "react";
import * as Collapsible from "@radix-ui/react-collapsible";
import type { ReasoningMessagePartComponent } from "@assistant-ui/react";
import { CaretRightIcon, LightbulbIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { readOrbitTiming, thinkingLabel, thoughtLabel } from "@/lib/thought-time";
import { LazyMarkdownText } from "./message-parts";
import { useReplyLink } from "./reply-link";

/** The Thought line's 14px icon (proto/core's i-thought is Phosphor's lightbulb). */
export function ThoughtIcon() {
  return <LightbulbIcon aria-hidden weight="bold" className="size-3.5" />;
}

// One activity line (proto/core/css/activity.css): tertiary text with an icon and a caret, no box. While it thinks the
// label is secondary ink under the accent sweep; when it ends it settles to tertiary. The body opens in place.
export const Reasoning: ReasoningMessagePartComponent = ({ status, providerMetadata }) => {
  const { clockOffsetMs } = useReplyLink();
  const timing = readOrbitTiming(providerMetadata);
  const startedAt = timing?.startedAt;
  const thoughtMs = timing?.thoughtMs;
  const running = status.type === "running" && thoughtMs === undefined;
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    if (!running || startedAt === undefined) return;
    const tick = () => setElapsedMs(Date.now() - clockOffsetMs - startedAt);
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [running, startedAt, clockOffsetMs]);

  const duration = thoughtMs !== undefined ? thoughtLabel(thoughtMs) : running && startedAt !== undefined ? thinkingLabel(elapsedMs) : null;
  return (
    <Collapsible.Root className="act">
      <Collapsible.Trigger data-running={running || undefined} className={cn("act-line select-none", !running && "cursor-pointer")}>
        <ThoughtIcon />
        <span className={cn("act-label", running && "shimmer-text")}>
          {running ? "Thinking" : duration ? "Thought for" : "Thought"}
          {duration && <> <span className="tabular-nums">{duration}</span></>}
        </span>
        <CaretRightIcon aria-hidden weight="bold" className="act-caret size-3" />
      </Collapsible.Trigger>
      <Collapsible.Content className="act-body">
        <div className="act-inner">
          <div className="act-content">
            <LazyMarkdownText className="font-sans text-activity text-muted-foreground" />
          </div>
        </div>
      </Collapsible.Content>
    </Collapsible.Root>
  );
};
