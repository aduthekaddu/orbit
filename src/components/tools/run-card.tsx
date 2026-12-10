"use client";

import type { ToolCallMessagePartProps } from "@assistant-ui/react";
import { FeatureBoundary, lazyFeature } from "@/components/lazy-feature";
import { cardFor, isMcpToolName, titleFor } from "@/lib/tools/metadata";
import { toolCallRunEnd, type ToolRunEnd, type ToolRunStatus } from "@/lib/tools/run-status";
import { useRunResultUnloaded } from "@/components/chat/stopped-run-sync";
import { ActivityLabel, activityLine, activityMark, activityRunning, activityStill } from "@/components/chat/activity-line";
import { TerminalWindowIcon } from "@phosphor-icons/react";
import { runCodeInputSchema } from "@/lib/sandbox/spec";
import { cn } from "@/lib/utils";
import { cardHeader, cardShell, cardStatus, type StatusTone } from "./card-shell";
import { CodeRun } from "./code-run";
import { ToolLine } from "./tool-line";

// A search, memory or code run card draws from the page's own code. The widget a render_ui call draws brings json-render with
// it, and an MCP call's card its approval and review code, so those load on demand. Until they arrive the row still shows the tool's name and its status.
const renderUi = lazyFeature(() => import("@/components/genui/render-ui").then((module) => module.RenderUiPart));
const mcpCard = lazyFeature(() => import("./mcp-call-card").then((module) => module.McpRunCard));
export const preloadRenderUi = renderUi.preload;
export const preloadMcpCard = mcpCard.preload;
export const ensureRenderUi = renderUi.ensure;
export const useRenderUiSettled = renderUi.useSettled;

const statusLabels: Record<ToolRunStatus, string> = {
  running: "Running", succeeded: "Succeeded", failed: "Failed", cancelled: "Cancelled",
};

const statusTones: Record<ToolRunStatus, StatusTone> = { running: "neutral", succeeded: "success", failed: "error", cancelled: "neutral" };

/** The tool's name and status while its card is still downloading, as the activity line a card arrives as, so the row does not move. */
function RowLoading({ props, end }: { props: ToolCallMessagePartProps; end: ToolRunEnd }) {
  const running = end.status === "running";
  return (
    <div data-tool-name={props.toolName} data-tool-status={end.status} data-tool-loading="" role="status" className="my-2 -ml-0.5 min-w-0 first:mt-0">
      <div className={cn(activityLine, activityStill, running && activityRunning, end.status === "failed" && "text-destructive hover:text-destructive")}>
        <ActivityLabel text={titleFor(props.toolName)} running={running} />
        <span data-tool-count="" className={activityMark}>{statusLabels[end.status]}</span>
      </div>
    </div>
  );
}

const languageLabels = { python: "Python", javascript: "JavaScript" };
const RESULT_UNLOADED = { error: "Could not load output" };

function CodeCard({ props, end }: { props: ToolCallMessagePartProps; end: ToolRunEnd }) {
  const status = end.status;
  const language = runCodeInputSchema.safeParse(props.args).data?.language;
  const unloaded = useRunResultUnloaded(props.toolCallId);
  const output = end.status === "cancelled" ? (end.saved ?? (unloaded ? RESULT_UNLOADED : undefined)) : props.result;
  const title = titleFor(props.toolName);
  return (
    <section data-tool-name={props.toolName} className={cardShell}>
      <div className={cardHeader}>
        <TerminalWindowIcon weight="bold" className="size-3.5 shrink-0 text-tertiary" />
        <span data-tool-title className="flex min-w-0 text-sm text-muted-foreground">
          <ActivityLabel text={title} running={status === "running"} />
        </span>
        {language && <span data-code-language className="shrink-0 text-meta text-tertiary">{languageLabels[language]}</span>}
        <span role="status" data-tool-status={status} className={cardStatus(statusTones[status], status === "failed")}>
          {statusLabels[status]}
        </span>
      </div>
      <CodeRun input={props.args} output={output} />
    </section>
  );
}

export function RunCard(props: ToolCallMessagePartProps) {
  const end = toolCallRunEnd(props);
  if (isMcpToolName(props.toolName)) {
    return (
      <FeatureBoundary loading={<RowLoading props={props} end={end} />} chrome={<RowLoading props={props} end={end} />}>
        <mcpCard.Feature props={props} end={end} />
      </FeatureBoundary>
    );
  }
  const kind = cardFor(props.toolName);
  switch (kind) {
    case "genui":
      return (
        <FeatureBoundary loading={<RowLoading props={props} end={end} />} chrome={<RowLoading props={props} end={end} />}>
          <renderUi.Feature {...props} />
        </FeatureBoundary>
      );
    case "code":
      return <CodeCard props={props} end={end} />;
    default:
      return <ToolLine kind={kind} props={props} end={end} />;
  }
}
