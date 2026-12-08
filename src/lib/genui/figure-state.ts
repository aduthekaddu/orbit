import type { Spec } from "@json-render/core";
import { toolCallRunEnd } from "../tools/run-status";
import { admitPartial } from "./admission";
import { isFigureType, type FigureType } from "./component-names";
import { readHead, type Head } from "./partial";
import { parseRenderSpec, rootHead, type RenderOutcome } from "./spec";

/**
 * What a `render_ui` part shows, from its streamed arguments and its result: frame first, draw on completion. A figure
 * shows its frame once its head (type, a chart's kind, its title) has arrived, and draws nothing from data until the
 * spec is complete and admitted. A chunk can only move a part forward; once the head is read, the arguments are not
 * read again until the run ends, so each later chunk costs nothing.
 */
export type FigureState =
  | { kind: "waiting" }
  | { kind: "frame"; type: FigureType; chart: "line" | "bar" | null; title: string | null }
  | { kind: "ready"; spec: Spec }
  | { kind: "refused"; error: string; raw: unknown; type: string | null; title: string | null }
  | { kind: "stopped"; type: string | null; title: string | null };

export type FigurePart = {
  argsText: string;
  args?: unknown;
  status: { type: string };
  result?: unknown;
  isError?: boolean;
  toolName: string;
};

/** What the state function keeps between chunks of one part: the head once read, and the parse of the result. */
export type FigureMemo = {
  head: Head | null;
  closed: boolean;
  refused: string | null;
  /** How many times the arguments were read. */
  reads: number;
  outcome: { result: unknown; outcome: RenderOutcome | null } | null;
};

export function newFigureMemo(): FigureMemo {
  return { head: null, closed: false, refused: null, reads: 0, outcome: null };
}

function frameOf(head: Head | null): FigureState {
  if (!head || !isFigureType(head.type)) return { kind: "waiting" };
  const chart = head.type === "Chart" ? (head.kind === "line" || head.kind === "bar" ? head.kind : null) : null;
  if (head.type === "Chart" && chart === null) return { kind: "waiting" };
  return { kind: "frame", type: head.type, chart, title: head.title ?? null };
}

/** Reads the head of the arguments so far, unless it has been read in full or refused. */
export function readStream(argsText: string, memo: FigureMemo) {
  if (memo.closed || memo.refused) return;
  const over = admitPartial(argsText);
  if (over) {
    memo.refused = over;
    return;
  }
  memo.reads += 1;
  try {
    const { head, closed } = readHead(argsText);
    memo.head = head;
    memo.closed = closed;
  } catch (error) {
    memo.refused = error instanceof Error ? error.message : "The view could not be read";
  }
}

function readOutcome(result: unknown): RenderOutcome | null {
  if (!result || typeof result !== "object") return null;
  const record = result as { ok?: unknown; spec?: unknown; error?: unknown; raw?: unknown };
  // A stored result is parsed again here: the gate and the strict parse decide what draws, not what was saved.
  if (record.ok === true) return parseRenderSpec(record.spec, "stored");
  if (record.ok === false && typeof record.error === "string") return { ok: false, error: record.error, raw: record.raw };
  return null;
}

function outcomeOf(result: unknown, memo: FigureMemo) {
  const known = memo.outcome;
  if (known && known.result === result) return known.outcome;
  const outcome = readOutcome(result);
  memo.outcome = { result, outcome };
  return outcome;
}

function headOf(memo: FigureMemo, raw: unknown) {
  if (memo.head?.type) return { type: memo.head.type, title: isFigureType(memo.head.type) ? memo.head.title ?? null : null };
  return rootHead(raw);
}

/**
 * The state of one part. `read` says whether to read the streamed arguments now: the hook that calls this reads them
 * at most once per 50 ms while the head is open.
 */
export function figureState(part: FigurePart, memo: FigureMemo, read = true): FigureState {
  const end = toolCallRunEnd({ status: part.status as never, result: part.result, isError: part.isError, toolName: part.toolName });
  if (end.status === "running") {
    if (read) readStream(part.argsText, memo);
    if (memo.refused) return { kind: "refused", error: memo.refused, raw: part.argsText, ...headOf(memo, null) };
    return frameOf(memo.head);
  }
  if (end.status === "cancelled") {
    if (!memo.head && part.argsText) readStream(part.argsText, memo);
    return { kind: "stopped", ...headOf(memo, part.args) };
  }
  if (end.status === "failed" && end.error !== undefined) {
    return { kind: "refused", error: end.error.trim() ? end.error : "The view was refused", raw: part.argsText || part.args, ...headOf(memo, part.args) };
  }
  const outcome = outcomeOf(part.result, memo);
  if (outcome?.ok) return { kind: "ready", spec: outcome.spec };
  if (outcome && !outcome.ok) return { kind: "refused", error: outcome.error, raw: outcome.raw ?? part.argsText ?? part.args, ...headOf(memo, outcome.raw) };
  if (part.status.type === "complete" && part.args) {
    const checked = parseRenderSpec(part.args, "stored");
    if (checked.ok) return { kind: "ready", spec: checked.spec };
    return { kind: "refused", error: checked.error, raw: checked.raw, ...rootHead(part.args) };
  }
  return { kind: "refused", error: "No tool result", raw: part.argsText || part.args, ...headOf(memo, part.args) };
}
