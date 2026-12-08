"use client";

import { JSONUIProvider, Renderer, createStateStore, type ComponentRegistry } from "@json-render/react";
import type { Spec } from "@json-render/core";
import type { ToolCallMessagePartProps } from "@assistant-ui/react";
import { Component, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { CalloutShowsNote, registry } from "@/components/genui/registry";
import { isFigureType, nounFor } from "@/lib/genui/component-names";
import type { FigureState } from "@/lib/genui/figure-state";
import { calloutShowsNote, parseRenderSpec, rootHead } from "@/lib/genui/spec";
import { toolCallRunEnd } from "@/lib/tools/run-status";
import { FigureFrame, FigureHost, FrameOutline } from "./figure-frame";
import { preloadFigure } from "./figures/index";
import { RefusedLine } from "./refused-line";
import { useFigureBleed } from "./use-figure-bleed";
import { useFigureState } from "./use-figure-state";

class RenderBoundary extends Component<{ children: ReactNode; fallback: (error: string) => ReactNode }, { error: string | null }> {
  state = { error: null as string | null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : "The spec could not be drawn" };
  }

  render() {
    if (this.state.error) return this.props.fallback(this.state.error);
    return this.props.children;
  }
}

export function SpecView({ spec, components = registry }: { spec: Spec; components?: ComponentRegistry }) {
  const store = useMemo(() => createStateStore({ note: "" }), []);
  const calloutShows = useMemo(() => calloutShowsNote(spec), [spec]);
  return (
    <JSONUIProvider registry={components} store={store}>
      <CalloutShowsNote.Provider value={calloutShows}>
        <Renderer spec={spec} registry={components} />
      </CalloutShowsNote.Provider>
    </JSONUIProvider>
  );
}

/** A spec that cannot be drawn keeps the frame's title, if it is a figure, above one quiet line. */
function Refused({ type, title, error, raw, shared }: { type: string | null; title: string | null; error: string; raw: unknown; shared: boolean }) {
  const line = <RefusedLine noun={nounFor(type)} error={error} raw={raw} shared={shared} />;
  if (!isFigureType(type)) return <div data-genui-state="refused" className="min-w-0">{line}</div>;
  return <FigureFrame type={type} state="refused" title={title}>{line}</FigureFrame>;
}

/** A drawn spec: a figure root draws in its own frame; any other root is a view of the original components. */
function Drawn({ spec, toolCallId, shared = false }: { spec: Spec; toolCallId?: string; shared?: boolean }) {
  const root = spec.elements[spec.root];
  const figure = isFigureType(root?.type);
  const fallback = (error: string) => <Refused type={root?.type ?? null} title={typeof root?.props?.title === "string" ? root.props.title : null} error={error} raw={spec} shared={shared} />;
  return (
    <RenderBoundary key={toolCallId} fallback={fallback}>
      {figure ? <SpecView spec={spec} /> : <div data-genui data-genui-state="ready" className="min-w-0"><SpecView spec={spec} /></div>}
    </RenderBoundary>
  );
}

/** A shared copy parses before it draws, so a snapshot edited in the database cannot skip the gate. */
export function ReadOnlyWidget({ spec }: { spec: Spec }) {
  const parsed = useMemo(() => parseRenderSpec(spec, "stored"), [spec]);
  // Whatever host it sits in, a shared figure shows no Expand or Copy image, and no error text if its drawing breaks.
  const host = useContext(FigureHost);
  const shared = useMemo(() => ({ ...host, shared: true }), [host]);
  if (!parsed.ok) {
    const head = rootHead(spec);
    return <Refused type={head.type} title={head.title} error={parsed.error} raw={null} shared />;
  }
  return <FigureHost.Provider value={shared}><Drawn spec={parsed.spec} shared /></FigureHost.Provider>;
}

function PartView({ state, toolCallId }: { state: FigureState; toolCallId: string }) {
  switch (state.kind) {
    case "waiting":
      return (
        <div data-genui-state="waiting" className="h-6">
          <span role="status" className="sr-only">Building view</span>
        </div>
      );
    case "frame":
      return (
        <FigureFrame type={state.type} chart={state.chart} state="frame" title={state.title}>
          <FrameOutline type={state.type} chart={state.chart} />
        </FigureFrame>
      );
    case "ready":
      return <Drawn spec={state.spec} toolCallId={toolCallId} />;
    case "refused":
      return <Refused type={state.type} title={state.title} error={state.error} raw={state.raw} shared={false} />;
    case "stopped": {
      const line = <p data-genui-fallback className="text-sm text-muted-foreground">Stopped</p>;
      if (!isFigureType(state.type)) return <div data-genui-state="stopped">{line}</div>;
      return <FigureFrame type={state.type} state="stopped" title={state.title}>{line}</FigureFrame>;
    }
  }
}

/**
 * A render_ui part in a reply: frame first, draw on completion. The frame shows once the streamed head names a
 * figure; its drawing's code starts loading then, and the figure draws once the spec is complete and admitted.
 */
export function RenderUiPart(props: ToolCallMessagePartProps) {
  const end = toolCallRunEnd(props);
  const state = useFigureState(props);
  const host = useRef<HTMLDivElement>(null);
  useFigureBleed(host);
  const preload = state.kind === "frame" ? state.type : null;
  useEffect(() => {
    if (preload) preloadFigure(preload);
  }, [preload]);
  return (
    <div ref={host} data-tool-name={props.toolName} data-tool-status={end.status} data-fig-host className="my-6 min-w-0 max-w-chat first:mt-0">
      <PartView state={state} toolCallId={props.toolCallId} />
    </div>
  );
}
