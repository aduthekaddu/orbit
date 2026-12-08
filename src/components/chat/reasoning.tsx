"use client";

import { useEffect, useState } from "react";
import * as Collapsible from "@radix-ui/react-collapsible";
import type { ReasoningMessagePartComponent } from "@assistant-ui/react";
import { CaretRightIcon, LightbulbIcon } from "@phosphor-icons/react";
import { OrbitMark } from "@/components/orbit-mark";
import { cn } from "@/lib/utils";
import { readOrbitTiming, thinkingLabel, thoughtLabel } from "@/lib/thought-time";
import { LazyMarkdownText } from "./message-parts";
import { useReplyLink } from "./reply-link";
import { disclosureBody, disclosureTrigger } from "./disclosure";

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
    <Collapsible.Root className="group/reasoning my-3 first:mt-0">
      <Collapsible.Trigger className={cn(disclosureTrigger, "w-fit group-data-[state=open]/reasoning:text-foreground")}>
        {running ? (
          <OrbitMark busy tone="mono" className="size-3.5 shrink-0" />
        ) : (
          <LightbulbIcon weight="regular" className="size-3.5" />
        )}
        <span>
          {running ? "Thinking" : duration ? "Thought for" : "Thought"}
          {duration && <> <span className="tabular-nums">{duration}</span></>}
        </span>
        <CaretRightIcon
          weight="regular"
          className="size-3 transition-transform duration-200 ease-out group-data-[state=open]/reasoning:rotate-90"
        />
      </Collapsible.Trigger>
      <Collapsible.Content className={cn(disclosureBody, "mt-3 text-muted-foreground")}>
        <LazyMarkdownText className="text-sm leading-6" />
      </Collapsible.Content>
    </Collapsible.Root>
  );
};
