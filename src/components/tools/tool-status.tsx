"use client";

import { useEffect, useState, useTransition, type Ref } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { z } from "zod";
import { WarningCircleIcon } from "@phosphor-icons/react";
import { OrbitMark } from "@/components/orbit-mark";
import { Button } from "@/components/ui/button";
import { requestJson } from "@/lib/request-json";
import type { ToolId } from "@/lib/tools/metadata";
import type { ToolCheckResponse, ToolStatus, ToolView } from "@/lib/tools/status";
import { cn } from "@/lib/utils";

const configure = z.enum(["admin", "self"]);

const notReady = [
  z.object({ state: z.literal("missing"), configure }),
  z.object({ state: z.literal("unreadable"), configure }),
  z.object({ state: z.literal("disabled"), configure }),
  z.object({ state: z.literal("server-off") }),
] as const;

export const setupSchema = z.discriminatedUnion("state", [z.object({ state: z.literal("ready") }), ...notReady]);

// Strict, so a field this response no longer carries, such as the old `health`, is refused instead of dropped.
const off = z.strictObject({ state: z.literal("off"), setup: z.discriminatedUnion("state", [...notReady]) });
const health = [
  z.strictObject({ state: z.literal("untested") }),
  z.strictObject({ state: z.literal("working"), lastGoodAt: z.string() }),
  z.strictObject({ state: z.literal("failing"), lastGoodAt: z.string().nullable(), failedAt: z.string(), error: z.string() }),
] as const;
const limited = z.strictObject({ state: z.literal("limited"), reason: z.literal("no-embeddings"), lastGoodAt: z.string().nullable(), docsHref: z.string().nullable() });
const view = { label: z.string(), scope: z.enum(["instance", "personal", "built-in"]), configureHref: z.string().nullable() };

// Each tool's own statuses, so a view whose parts contradict each other never reaches a page.
const toolViewSchema: z.ZodType<ToolView> = z.discriminatedUnion("id", [
  z.strictObject({ ...view, id: z.literal("render_ui"), toggleable: z.literal(false), status: z.strictObject({ state: z.literal("ready") }) }),
  z.strictObject({ ...view, id: z.enum(["web_search", "run_code", "github"]), toggleable: z.literal(true), status: z.discriminatedUnion("state", [off, ...health]) }),
  z.strictObject({ ...view, id: z.literal("memory"), toggleable: z.literal(true), status: z.discriminatedUnion("state", [off, ...health, limited]) }),
]);

/** `GET /api/tools`: the tools as the server reads them now. */
export const toolListSchema: z.ZodType<ToolView[]> = z.strictObject({ tools: z.array(toolViewSchema) }).transform((body) => body.tools);

export const checkSchema: z.ZodType<ToolCheckResponse> = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), ms: z.number(), summary: z.string(), tool: toolViewSchema }),
  z.strictObject({ ok: z.literal(false), ms: z.number(), error: z.string(), tool: toolViewSchema }),
]);

/** A tool that is set up and has a check. */
export const canTest = (status: ToolStatus) => status.state !== "off" && status.state !== "ready";

const STATUS: Record<Exclude<ToolStatus["state"], "limited">, { word: string; dot: string }> = {
  working: { word: "Working", dot: "bg-positive" },
  ready: { word: "On", dot: "bg-positive" },
  failing: { word: "Failing", dot: "bg-destructive" },
  untested: { word: "Not tested", dot: "bg-muted-foreground/60" },
  off: { word: "Off", dot: "bg-muted-foreground/60" },
};

// A limited tool still works, so its word says what is left.
const LIMITED: Record<Extract<ToolStatus, { state: "limited" }>["reason"], string> = { "no-embeddings": "Text search only" };

export function StatusWord({ status, className }: { status: ToolStatus; className?: string }) {
  const { word, dot } = status.state === "limited" ? { word: LIMITED[status.reason], dot: "bg-warning" } : STATUS[status.state];
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 text-meta text-muted-foreground", className)}>
      <span aria-hidden className={cn("size-1.5 rounded-full", dot)} />
      {word}
    </span>
  );
}

export function Alert({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <div role="alert" className={cn("flex min-w-0 gap-1.5 text-meta text-destructive", onRetry ? "items-center" : "items-start")}>
      <WarningCircleIcon weight="regular" className={cn("size-3.5 shrink-0", !onRetry && "mt-0.75")} />
      <span className="min-w-0 flex-1 wrap-anywhere">{text}</span>
      {onRetry ? (
        <Button variant="outline" size="xs" className="max-sm:min-h-touch" onClick={onRetry}>
          Retry
        </Button>
      ) : null}
    </div>
  );
}

/**
 * Runs Test for one tool, then refreshes the page's server data so every place that shows the tool reads the new
 * status. `testing` holds until that data has rendered. `onTested` gets the tool as the Test left it, before the refresh.
 */
export function useToolTest(id: ToolId, onTested?: (tool: ToolView) => void) {
  const router = useRouter();
  const [request, setRequest] = useState<{ status: "idle" | "pending" } | { status: "failed"; error: string }>({ status: "idle" });
  const [refreshing, startRefresh] = useTransition();
  const testing = request.status === "pending" || refreshing;
  function test() {
    if (testing) return;
    setRequest({ status: "pending" });
    void requestJson(`/api/tools/${id}/test`, { method: "POST" }, {
      parse: checkSchema,
      onOk: (body) => {
        setRequest({ status: "idle" });
        onTested?.(body.tool);
        startRefresh(() => router.refresh());
      },
      onFailed: (failure) => setRequest({ status: "failed", error: (failure.kind === "http" && failure.error) || "Could not test." }),
    });
  }
  return { testing, error: request.status === "failed" ? request.error : null, test };
}

const touch = "max-sm:min-h-touch pointer-coarse:min-h-touch";

// A busy Test keeps focus: it is marked aria-disabled, not disabled, and ignores presses while it runs.
export function TestButton({ testing, onClick, ref }: { testing: boolean; onClick: () => void; ref?: Ref<HTMLButtonElement> }) {
  return (
    <Button
      ref={ref}
      variant="outline"
      size="xs"
      aria-disabled={testing || undefined}
      aria-busy={testing || undefined}
      onClick={onClick}
      className={cn("aria-disabled:cursor-default aria-disabled:opacity-50", touch)}
    >
      {testing ? <OrbitMark busy tone="mono" className="size-3.5" /> : null}
      {testing ? "Testing" : "Test"}
    </Button>
  );
}

/** The next step beside a problem: the README steps that lift a limit, or the settings of a failing tool. */
export function FixLink({ tool, className: placement }: { tool: ToolView; className?: string }) {
  const className = cn("text-muted-foreground hover:text-foreground", touch, placement);
  if (tool.status.state === "limited" && tool.status.docsHref) {
    return (
      <Button asChild variant="ghost" size="xs" className={className}>
        <a href={tool.status.docsHref} target="_blank" rel="noreferrer">Setup instructions</a>
      </Button>
    );
  }
  if (tool.status.state !== "failing" || !tool.configureHref) return null;
  return (
    <Button asChild variant="ghost" size="xs" className={className}>
      <Link href={tool.configureHref}>Configure</Link>
    </Button>
  );
}

/**
 * Whether a Test that left nothing to fix may move focus to the tool's switch: focus is still on the Test button that was
 * pressed, or that button was replaced while it held focus, so focus fell to the page. A person who clicked blank space
 * or another control moved it on purpose.
 */
export function movesFocus({ active, body, button, removedWhileFocused }: { active: unknown; body: unknown; button: unknown; removedWhileFocused: boolean }) {
  return active === button || (removedWhileFocused && (active === body || active === null));
}

/** Reads the page's server data again when its tab is shown, so a Test made in another tab shows here. */
export function useRefreshWhenShown() {
  const router = useRouter();
  useEffect(() => {
    const shown = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  }, [router]);
}
