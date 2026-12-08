import type { Spec } from "@json-render/core";
import type { FigureType } from "./component-names";
import type { Head } from "./partial";

/** What a `render_ui` part shows, from its streamed arguments and its result. Scaffold: always waiting. */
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

/** What the state function keeps between chunks of one part, so the head is read once. */
export type FigureMemo = { head: Head | null; closed: boolean; reads: number };

export function newFigureMemo(): FigureMemo {
  return { head: null, closed: false, reads: 0 };
}

export function figureState(_part: FigurePart, _memo: FigureMemo): FigureState {
  return { kind: "waiting" };
}
