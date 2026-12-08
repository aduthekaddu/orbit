import type { Spec } from "@json-render/core";
import { toolCallRunEnd } from "../tools/run-status";
import { MAX_SPEC_CHARS } from "./admission";
import { isFigureType, type FigureType } from "./component-names";
import { newHeadScan, scanHead, type Head, type HeadScan } from "./partial";
import { parseRenderSpec, rootHead, type RenderOutcome } from "./spec";

/**
 * What a `render_ui` part shows, from its streamed arguments and its result: frame first, draw on completion. A figure
 * shows its frame once its head (type, a chart's kind, its title) has arrived, and draws nothing from data until the
 * spec is complete and admitted. Only the tool's result refuses a call: the text a part streams is the browser's
 * decoding of it, so a judgment of that text could disagree with the tool's. Once the head is read, a later chunk only
 * checks that the text before the head's end is unchanged, which a model that sends a key twice can change.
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
  /** The text the closed head was read from, up to its end. */
  headText: string | null;
  closed: boolean;
  /** The text is over the cap, too deep or not JSON: nothing more is read, and the result decides. */
  stopped: boolean;
  /** How many times the arguments were read. */
  reads: number;
  /** Where the head scan stands, so each chunk reads only what arrived since the last. */
  scan: HeadScan;
  outcome: { result: unknown; outcome: RenderOutcome | null } | null;
};

export function newFigureMemo(): FigureMemo {
  return { head: null, headText: null, closed: false, stopped: false, reads: 0, scan: newHeadScan(), outcome: null };
}

function frameOf(head: Head | null): FigureState {
  if (!head || !isFigureType(head.type)) return { kind: "waiting" };
  const chart = head.type === "Chart" ? (head.kind === "line" || head.kind === "bar" ? head.kind : null) : null;
  if (head.type === "Chart" && chart === null) return { kind: "waiting" };
  return { kind: "frame", type: head.type, chart, title: head.title ?? null };
}

/** Reads the head of the arguments so far, unless it is read in full and its text is unchanged, or the read stopped. */
export function readStream(argsText: string, memo: FigureMemo) {
  if (memo.stopped) return;
  if (memo.closed) {
    if (memo.headText !== null && argsText.startsWith(memo.headText)) return;
    // The head's text changed under it, as a key the model sent twice does: read it again from the start.
    memo.scan = newHeadScan();
  }
  // Text over the cap is read once, as far as the cap, for its head; then the reading stops.
  const over = argsText.length > MAX_SPEC_CHARS;
  const text = over ? argsText.slice(0, MAX_SPEC_CHARS) : argsText;
  memo.reads += 1;
  const { head, closed, end, unreadable } = scanHead(memo.scan, text);
  memo.head = head;
  memo.closed = closed;
  memo.headText = closed ? text.slice(0, end) : null;
  memo.stopped = over || unreadable;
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
  // Only what the tool admitted draws: a result that is not its outcome leaves the arguments undrawn. The tool has
  // returned an outcome since it was first written (slice 2), so no stored reply needs its arguments drawn.
  return { kind: "refused", error: "No tool result", raw: part.argsText || part.args, ...headOf(memo, part.args) };
}
