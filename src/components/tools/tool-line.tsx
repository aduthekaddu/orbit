"use client";

import { useState, type ComponentType, type ReactNode } from "react";
import type { ToolCallMessagePartProps } from "@assistant-ui/react";
import { BookmarkSimpleIcon, CaretRightIcon, GithubLogoIcon, WarningCircleIcon, WrenchIcon, type IconWeight } from "@phosphor-icons/react";
import { ActivityLabel, activityBody, activityCaret, activityDetails, activityLine, activityMark, activityOpen, activityRunning, activitySettle, activityStill, activityText, splitCount } from "@/components/chat/activity-line";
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

// Phosphor's bold globe, drawn here with its one weight: the library's own component carries all six weights, which is
// about 2 KB more script in the chat route.
function GlobeIcon({ className }: { className?: string; weight?: IconWeight }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" fill="currentColor" viewBox="0 0 256 256" aria-hidden className={className}>
      <path d="M128,20A108,108,0,1,0,236,128,108.12,108.12,0,0,0,128,20Zm0,187a113.4,113.4,0,0,1-20.39-35h40.82a116.94,116.94,0,0,1-10,20.77A108.61,108.61,0,0,1,128,207Zm-26.49-59a135.42,135.42,0,0,1,0-40h53a135.42,135.42,0,0,1,0,40ZM44,128a83.49,83.49,0,0,1,2.43-20H77.25a160.63,160.63,0,0,0,0,40H46.43A83.49,83.49,0,0,1,44,128Zm84-79a113.4,113.4,0,0,1,20.39,35H107.59a116.94,116.94,0,0,1,10-20.77A108.61,108.61,0,0,1,128,49Zm50.73,59h30.82a83.52,83.52,0,0,1,0,40H178.75a160.63,160.63,0,0,0,0-40Zm20.77-24H173.71a140.82,140.82,0,0,0-15.5-34.36A84.51,84.51,0,0,1,199.52,84ZM97.79,49.64A140.82,140.82,0,0,0,82.29,84H56.48A84.51,84.51,0,0,1,97.79,49.64ZM56.48,172H82.29a140.82,140.82,0,0,0,15.5,34.36A84.51,84.51,0,0,1,56.48,172Zm101.73,34.36A140.82,140.82,0,0,0,173.71,172h25.81A84.51,84.51,0,0,1,158.21,206.36Z" />
    </svg>
  );
}

const icons: Record<LineKind, ComponentType<{ className?: string; weight?: IconWeight }>> = {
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
  // A line that ran in this tab settles from the running ink when its call ends; a saved chat's line is at rest at once.
  const [ranHere, setRanHere] = useState(running);
  if (running && !ranHere) setRanHere(true);
  const search = parseSearchRun(kind === "search" ? props.result : undefined);
  const body = bodyFor(kind, props, end, search);
  const detail = savedText(props, end);
  const KindIcon = failed ? WarningCircleIcon : icons[kind];

  const line = (
    <>
      <KindIcon weight="bold" className="size-3.5 shrink-0" />
      <span role="status" data-tool-status={end.status} className={cn("flex min-w-0 items-center gap-2", detail ? "shrink-0" : "shrink")}>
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
    <details data-tool-name={props.toolName} open={failed} className={cn(activityDetails, "group/line my-2 -ml-0.5 min-w-0 first:mt-0")}>
      <summary className={cn(activityLine, activityOpen, ranHere && activitySettle, failed && "text-destructive hover:text-destructive group-open/line:text-destructive")}>{line}</summary>
      <div className={activityBody}>{body}</div>
    </details>
  );
}
