"use client";

import type { ReactNode } from "react";
import type { ToolCallMessagePartProps } from "@assistant-ui/react";
import { BookmarkSimpleIcon, CaretRightIcon, GithubLogoIcon, GlobeIcon, WarningCircleIcon, WrenchIcon, type Icon } from "@phosphor-icons/react";
import { ActivityLabel, activityBody, activityCaret, activityLine, activityMark, activityOpen, activityRunning, activityStill, activityText, splitCount } from "@/components/chat/activity-line";
import { summaryFor, type LineKind } from "@/lib/tools/metadata";
import type { ToolRunEnd } from "@/lib/tools/run-status";
import { parseSearchRun, type SearchRun } from "@/lib/tools/search-output";
import { cn } from "@/lib/utils";
import { FeatureBoundary, lazyFeature, PartLoading } from "@/components/lazy-feature";
import { GenericOutput } from "./generic-output";
import { SearchResults } from "./search-results";

// The body of a GitHub line, with its link reading, loads when a GitHub tool first runs. The line, its status and its
// summary are drawn without it, and the body sits closed under the line.
const githubOutput = lazyFeature(() => import("./github-output").then((module) => module.GithubOutput));
export const preloadGithubOutput = githubOutput.preload;

const icons: Record<LineKind, Icon> = {
  search: GlobeIcon,
  github: GithubLogoIcon,
  memory: BookmarkSimpleIcon,
  generic: WrenchIcon,
};

function textField(value: unknown, key: string): string {
  if (!value || typeof value !== "object" || !(key in value)) return "";
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "string" ? field.trim() : "";
}

function Failure({ text }: { text: string }) {
  return <p className="text-activity break-words text-destructive">{text}</p>;
}

function bodyFor(kind: LineKind, props: ToolCallMessagePartProps, end: ToolRunEnd, search: SearchRun): ReactNode {
  if (end.status === "running" || end.status === "cancelled") return null;
  if (end.status === "failed" && end.error !== undefined) return <Failure text={end.error.trim() || "The tool failed"} />;
  switch (kind) {
    case "search":
      return end.status === "succeeded" && search.state === "found" && search.results.length === 0 ? null : <SearchResults run={search} />;
    case "github":
      return (
        <FeatureBoundary loading={<PartLoading />}>
          <githubOutput.Feature output={props.result} input={props.args} />
        </FeatureBoundary>
      );
    case "memory": {
      if (end.status === "failed") return <Failure text={textField(props.result, "error") || "The memory was not changed"} />;
      const saved = savedText(props, end);
      return saved ? <p className={`${activityText} break-words whitespace-pre-wrap`}>{saved}</p> : null;
    }
    case "generic":
      return <GenericOutput output={props.result} />;
  }
}

/** What a remember call saved. The line previews it, and the body under the line holds all of it. */
function savedText(props: ToolCallMessagePartProps, end: ToolRunEnd) {
  if (props.toolName !== "remember" || end.status === "failed" || end.status === "cancelled") return "";
  return textField(props.result, "text") || textField(props.args, "text");
}

/** A tool call as one line that says what happened. It opens on tap when there is more to read, and a failure starts open. */
export function ToolLine({ kind, props, end }: { kind: LineKind; props: ToolCallMessagePartProps; end: ToolRunEnd }) {
  const summary = summaryFor(props.toolName, { status: end.status, input: props.args, output: props.result });
  const { label, count } = splitCount(summary);
  const running = end.status === "running";
  const failed = end.status === "failed";
  const search = parseSearchRun(kind === "search" ? props.result : undefined);
  const body = bodyFor(kind, props, end, search);
  const detail = savedText(props, end);
  const KindIcon = failed ? WarningCircleIcon : icons[kind];

  const line = (
    <>
      <KindIcon weight="bold" className="size-3.5 shrink-0" />
      <span role="status" data-tool-status={end.status} className="flex min-w-0 shrink items-center gap-2">
        <ActivityLabel text={label} running={running} />
        {count && (
          <>
            <span className="sr-only">, </span>
            <span data-tool-count="" className={activityMark}>{count}</span>
          </>
        )}
      </span>
      {detail && (
        <span data-tool-detail className={`${activityMark} min-w-0 max-w-[24ch] shrink-[2] truncate group-open/line:hidden sm:max-w-[40ch]`}>
          {detail}
        </span>
      )}
      {body && <CaretRightIcon weight="bold" className={`${activityCaret} group-open/line:rotate-90`} />}
    </>
  );

  if (!body) {
    return (
      <div data-tool-name={props.toolName} className="my-2 -ml-0.5 min-w-0 first:mt-0">
        <div className={cn(activityLine, activityStill, running && activityRunning, failed && "text-destructive hover:text-destructive")}>{line}</div>
      </div>
    );
  }
  return (
    <details data-tool-name={props.toolName} open={failed} className="group/line my-2 -ml-0.5 min-w-0 first:mt-0">
      <summary className={cn(activityLine, activityOpen, failed && "text-destructive hover:text-destructive group-open/line:text-destructive")}>{line}</summary>
      <div className={activityBody}>{body}</div>
    </details>
  );
}
