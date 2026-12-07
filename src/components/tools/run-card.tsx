"use client";

import type { ToolCallMessagePartProps } from "@assistant-ui/react";
import { FeatureBoundary, lazyFeature } from "@/components/lazy-feature";
import { cardFor, isMcpToolName, titleFor } from "@/lib/tools/metadata";
import { toolCallRunEnd, type ToolRunEnd, type ToolRunStatus } from "@/lib/tools/run-status";
import { useRunResultUnloaded } from "@/components/chat/stopped-run-sync";
import { OrbitMark } from "@/components/orbit-mark";
import { runCodeInputSchema } from "@/lib/sandbox/spec";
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

const statusColors: Record<ToolRunStatus, string> = {
  running: "text-muted-foreground", succeeded: "text-muted-foreground", failed: "text-destructive", cancelled: "text-muted-foreground",
};

/** The name and status of a tool whose card is still downloading, in the line a card's own status uses. */
function RowLoading({ props, end }: { props: ToolCallMessagePartProps; end: ToolRunEnd }) {
  return (
    <div data-tool-name={props.toolName} data-tool-status={end.status} data-tool-loading="" role="status" className="my-3 flex h-6 min-w-0 items-center gap-2 text-meta first:mt-0">
      <span className="min-w-0 truncate font-medium">{titleFor(props.toolName)}</span>
      <span className={`ml-auto shrink-0 ${statusColors[end.status]}`}>{statusLabels[end.status]}</span>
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
  return (
    <section data-tool-name={props.toolName} className="my-3 min-w-0 max-w-chat rounded-lg border bg-card first:mt-0">
      <div className="flex min-w-0 items-center gap-2 border-b px-3 py-2.5 text-meta">
        {status === "running" && <OrbitMark busy tone="mono" className="size-4 shrink-0" />}
        <span className="min-w-0 truncate font-medium">{titleFor(props.toolName)}</span>
        {language && <span className="shrink-0 rounded-sm border px-1.5 font-mono text-meta text-muted-foreground">{languageLabels[language]}</span>}
        <span role="status" data-tool-status={status} className={`ml-auto flex shrink-0 items-center gap-1.5 ${statusColors[status]}`}>
          {status === "succeeded" && <span aria-hidden className="size-1.5 rounded-full bg-success" />}
          {statusLabels[status]}
        </span>
      </div>
      <div className="min-w-0 p-3">
        <CodeRun input={props.args} output={output} />
      </div>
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
