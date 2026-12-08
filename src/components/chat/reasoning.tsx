"use client";

import { useEffect, useState } from "react";
import * as Collapsible from "@radix-ui/react-collapsible";
import type { ReasoningMessagePartComponent } from "@assistant-ui/react";
import { CaretRightIcon, LightbulbIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { readOrbitTiming, thinkingLabel, thoughtLabel } from "@/lib/thought-time";
import { ActivityLabel, activityBody, activityCaret, activityLine, activityRunning } from "./activity-line";
import { LazyMarkdownText } from "./message-parts";
import { useReplyLink } from "./reply-link";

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
  const words = running ? "Thinking" : duration ? "Thought for" : "Thought";
  return (
    <Collapsible.Root className="group/reasoning my-2 -ml-0.5 first:mt-0">
      <Collapsible.Trigger className={cn(activityLine, "group-data-[state=open]/reasoning:text-muted-foreground", running && activityRunning)}>
        <LightbulbIcon weight="bold" className="size-3.5 shrink-0" />
        <ActivityLabel text={duration ? `${words} ${duration}` : words} running={running}>
          {words}
          {duration && <> <span className="tabular-nums">{duration}</span></>}
        </ActivityLabel>
        <CaretRightIcon weight="bold" className={cn(activityCaret, "group-data-[state=open]/reasoning:rotate-90")} />
      </Collapsible.Trigger>
      <Collapsible.Content className="overflow-hidden motion-safe:data-[state=closed]:animate-[act-close_var(--dur-4)_var(--ease-out)] motion-safe:data-[state=open]:animate-[act-open_var(--dur-4)_var(--ease-out)]">
        <div className={activityBody}>
          <LazyMarkdownText className="font-sans font-ui text-activity text-muted-foreground [&_ol]:my-0 [&_p]:my-0 [&_ul]:my-0 [&>*+*]:mt-2 [&>p+p]:mt-1" />
        </div>
      </Collapsible.Content>
    </Collapsible.Root>
  );
};
