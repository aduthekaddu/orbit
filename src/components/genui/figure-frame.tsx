"use client";

import { CheckIcon } from "@phosphor-icons/react";
import { Component, createContext, Fragment, Suspense, useContext, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { isFigureType, nounFor, type FigureType } from "@/lib/genui/component-names";
import type { FigureAction } from "@/lib/genui/figures/common";
import type { Cell } from "@/lib/genui/format";
import { copyFigureImage } from "./copy-image";
import { DataTable, type DataColumn } from "./figures/data-table";
import { LAZY_DRAWINGS, type DrawingMap } from "./figures/index";
import { RefusedLine } from "./refused-line";
import { StatusLine } from "./status-line";
import { useFigureWidths } from "./use-figure-bleed";
import { stepOf } from "./use-figure-size";

export type FrameState = "frame" | "ready" | "refused" | "stopped" | "load-failed";

/** The value of `data-figure` for each figure type: the name the prototype and the scenarios use. */
const FIGURE_NAMES: Record<FigureType, string> = {
  Chart: "chart", Parts: "parts", StateMachine: "states", Flow: "flow", Steps: "steps", Sequence: "sequence",
  Quiz: "quiz", Flashcards: "cards", Compare: "compare", Timeline: "timeline", Plot: "plot",
};

/** Where figures draw: the chat loads each drawing on first use; a share page draws them from its own code. */
export const FigureHost = createContext<{ drawings: DrawingMap; shared: boolean }>({ drawings: LAZY_DRAWINGS, shared: false });

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The quiet actions of each figure, as the prototype gives them; a line chart can also Expand. */
const ACTIONS: Record<FigureType, readonly FigureAction[]> = {
  Chart: ["data", "copy-image"],
  Parts: ["data", "copy-image"],
  StateMachine: ["outline", "copy-image"],
  Flow: ["outline", "copy-image"],
  Steps: ["all-steps"],
  Sequence: ["outline", "copy-image"],
  Quiz: [],
  Flashcards: [],
  Compare: [],
  Timeline: ["list", "copy-image"],
  Plot: ["data", "copy-image"],
};
/** The text alternatives, which a share keeps; it copies no image and opens no larger view. */
const TEXT_ACTIONS: readonly FigureAction[] = ["data", "outline", "all-steps", "list"];

/** The quiet actions a drawn figure shows. */
export function actionsOf(type: FigureType, chart: "line" | "bar" | null, shared: boolean): FigureAction[] {
  const all: FigureAction[] = type === "Chart" && chart === "line" ? ["expand", ...ACTIONS.Chart] : [...ACTIONS[type]];
  return shared ? all.filter((action) => TEXT_ACTIONS.includes(action)) : all;
}

/**
 * The figures whose height their data decides, not their kind: the diagrams, the lessons, the comparison, the timeline
 * (its tiers, or its length down the page) and the plot (its row of sliders). A frame can only guess it, so a shared
 * page draws them, and what follows them, in the browser at the reader's width.
 */
export const DATA_HEIGHT: ReadonlySet<string> = new Set<FigureType>(["StateMachine", "Flow", "Steps", "Sequence", "Quiz", "Flashcards", "Compare", "Timeline", "Plot"]);

/** The figures whose drawing hangs into the host's gutters (`.wide` in the prototype). */
const WIDE: ReadonlySet<FigureType> = new Set(["Chart", "StateMachine", "Timeline"]);

const ACTION_LABELS: Record<FigureAction, string> = { expand: "Expand", data: "Data", outline: "Outline", "all-steps": "All steps", list: "List", "copy-image": "Copy image" };

/**
 * A frame holds the room of the actions its drawing will show, as unseen text the size of each button, so the caption
 * line has the height the drawing gives it: on a phone the actions take a row of their own. No control is rendered.
 */
function ActionSpace({ type, chart }: { type: FigureType; chart: "line" | "bar" | null }) {
  const { shared } = useContext(FigureHost);
  return actionsOf(type, chart, shared).map((action) => (
    <span key={action} data-fig-action-space aria-hidden className={cn(buttonVariants({ variant: "ghost", size: "xs" }), "invisible")}>{ACTION_LABELS[action]}</span>
  ));
}

/**
 * The frame every figure sits in (proto/figures/js/figure.js frame()): a title, the drawing, and one caption line with
 * quiet actions at its right end. No card, no box, no background. The figure is named by its title, or by its noun.
 */
export function FigureFrame({ type, chart = null, state, title, caption = null, tools, status = null, actions = null, figureRef, children }: {
  type: FigureType | null;
  chart?: "line" | "bar" | null;
  state: FrameState;
  title: string | null;
  caption?: string | null;
  tools?: ReactNode;
  status?: { current: ReactNode | null; every: ReactNode[] } | null;
  actions?: ReactNode;
  figureRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <figure
      ref={figureRef}
      data-figure={type ? FIGURE_NAMES[type] : undefined}
      data-chart={chart ?? undefined}
      data-genui-state={state}
      data-has-status={status?.current ? "" : undefined}
      aria-labelledby={title ? titleId : undefined}
      aria-label={title ? undefined : capital(nounFor(type))}
      aria-busy={state === "frame" ? true : undefined}
      className="fig m-0"
    >
      <div data-fig-head className="fig-head">
        {title ? <h3 id={titleId} data-fig-title className="fig-title">{title}</h3> : null}
        <div data-fig-tools className="fig-tools">{tools}</div>
      </div>
      <div data-fig-body className="fig-body">{children}</div>
      <figcaption data-fig-foot className="fig-foot">
        {/* A frame holds the caption line's height before its caption arrives, since the actions live on that line. */}
        <span data-fig-caption className="fig-caption">{caption ?? (state === "frame" ? "\u00a0" : "")}</span>
        <StatusLine current={status?.current ?? null} every={status?.every ?? []} />
        <span data-fig-actions className="fig-actions">{state === "frame" && type ? <ActionSpace type={type} chart={chart} /> : actions}</span>
      </figcaption>
    </figure>
  );
}

/**
 * The drawing's reserved size while its data is not drawn: the same box the drawing will fill. A chart's height comes
 * from its kind and the room its host grants (proto/figures/js/line.js and bar.js measure()), never from data.
 */
export function reservedHeight(type: FigureType, chart: "line" | "bar" | null, figureWidth: number, boxWidth: number) {
  const roomy = (boxWidth - figureWidth) / 2 >= 64;
  if (type === "Chart" && chart === "bar") return (roomy ? 260 : stepOf(figureWidth) === "narrow" ? 200 : 220) + 42;
  if (type === "Chart") return (roomy ? 300 : 220) + 40;
  // The timeline's axis with two tiers a side; the plot's row of one slider over its drawing (proto/figures/js/plot.js).
  if (type === "Timeline") return 214;
  if (type === "Plot") return stepOf(figureWidth) === "narrow" ? 80 + 230 : 48 + (figureWidth < 520 ? 230 : 280);
  // A diagram or a lesson lays out from its data: its frame holds the least room one takes, and the drawing takes its
  // data's height once, at completion (docs/slices/25.md, "Layout shift").
  if (DATA_HEIGHT.has(type)) return 160;
  // The readout over the bar: its 4 px top margin folds into the head's margin once drawn, so the frame holds 66 or 72.
  return (stepOf(figureWidth) === "narrow" ? 66 : 72) + partsDrawingHeight(figureWidth);
}

/** The bar row of Parts and, when there is room for leaders, one leader row under it. */
export function partsDrawingHeight(figureWidth: number) {
  return stepOf(figureWidth) === "narrow" ? 52 : 104;
}

/** A static outline at the reserved height: hairline axes for a chart, a hairline box for the rest. No shimmer. */
export function FrameOutline({ type, chart }: { type: FigureType; chart: "line" | "bar" | null }) {
  const figure = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const { figureWidth, boxWidth } = useFigureWidths(figure, box);
  const height = reservedHeight(type, chart, figureWidth, boxWidth);
  return (
    <div ref={figure} data-fig-outline className="fig-outline">
      <div ref={box} data-fig-wide={WIDE.has(type) ? "" : undefined} className={WIDE.has(type) ? "fig-wide relative" : "relative"} style={{ height }}>
        <div aria-hidden className={type === "Chart" ? "fig-outline-axis" : "fig-outline-box"} />
      </div>
    </div>
  );
}

export type FigureTable = { columns: DataColumn[]; rows: Cell[][] };

/** The quiet actions on a figure's caption line, with the dialogs they open. Each dialog gives focus back on close. */
export function FigureActions({ actions, title, table, expanded, outline, figureRef }: {
  actions: readonly FigureAction[];
  title: string | null;
  table?: () => FigureTable;
  expanded?: () => ReactNode;
  /** The text alternative Outline, All steps and List open: each node and where it leads, each step's sentence, each event. */
  outline?: () => ReactNode;
  figureRef: RefObject<HTMLElement | null>;
}) {
  const { shared } = useContext(FigureHost);
  const [open, setOpen] = useState<Exclude<FigureAction, "copy-image"> | null>(null);
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  const name = title ?? "Figure";
  return (
    <>
      {actions.map((action) => {
        if (action === "copy-image") {
          return (
            <Button
              key={action}
              type="button"
              variant="ghost"
              size="xs"
              data-done={copied === "done" ? "" : undefined}
              onClick={() => {
                const figure = figureRef.current;
                if (!figure) return;
                copyFigureImage(figure).then(() => setCopied("done"), () => setCopied("failed"));
              }}
              onBlur={() => setCopied("idle")}
            >
              {copied === "done" ? <><CheckIcon weight="bold" aria-hidden className="size-3.5" />Copied</> : copied === "failed" ? "Not copied" : ACTION_LABELS[action]}
            </Button>
          );
        }
        return (
          <Button key={action} type="button" variant="ghost" size="xs" onClick={() => setOpen(action)}>
            {ACTION_LABELS[action]}
          </Button>
        );
      })}
      <Dialog open={open !== null} onOpenChange={(next) => setOpen(next ? open : null)}>
        <DialogContent className={open === "expand" ? "max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-[min(60rem,calc(100%-2rem))]" : "max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)] overflow-y-auto sm:max-w-2xl"} style={{ "--fig-table-fade": "var(--bg-raised)", "--fig-bleed": "0px" } as React.CSSProperties}>
          <DialogTitle>{open === "data" ? `${name}: data` : open === "outline" ? `${name}: outline` : open === "all-steps" ? `${name}: all steps` : open === "list" ? `${name}: list` : name}</DialogTitle>
          {open === "data" && table ? <DataTable {...table()} caption={`${name}: data`} dense inDialog shared={shared} /> : null}
          {(open === "outline" || open === "all-steps" || open === "list") && outline ? <div className="min-w-0">{outline()}</div> : null}
          {open === "expand" && expanded ? <div className="min-w-0">{expanded()}</div> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

type LoadError = Error & { retry: () => void };
const isLoadError = (error: unknown): error is LoadError => error instanceof Error && typeof (error as { retry?: unknown }).retry === "function";

/**
 * A drawing that failed: its code did not load, and Retry asks for it again; or it broke while drawing, and the frame
 * shows the refused line, which a shared copy shows without the error. It must be this boundary: json-render's own
 * boundary around each element would draw nothing.
 */
class DrawingBoundary extends Component<{ type: FigureType; title: string | null; props: Record<string, unknown>; shared: boolean; children: ReactNode }, { error: unknown; attempt: number }> {
  state = { error: null as unknown, attempt: 0 };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  render() {
    const { error, attempt } = this.state;
    if (error === null) return <Fragment key={attempt}>{this.props.children}</Fragment>;
    if (!isLoadError(error)) {
      const message = error instanceof Error ? error.message : "The figure could not be drawn";
      return (
        <FigureFrame type={this.props.type} state="refused" title={this.props.title}>
          <RefusedLine noun={nounFor(this.props.type)} error={message} raw={this.props.props} shared={this.props.shared} />
        </FigureFrame>
      );
    }
    return (
      <FigureFrame type={this.props.type} state="load-failed" title={this.props.title}>
        <div data-genui-fallback className="fig-refused">
          <p className="fig-refused-text">{`Could not load this ${nounFor(this.props.type)}.`}</p>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="-my-1 pointer-coarse:h-10"
            onClick={() => {
              error.retry();
              this.setState({ error: null, attempt: attempt + 1 });
            }}
          >
            Retry
          </Button>
        </div>
      </FigureFrame>
    );
  }
}

/** A figure in a view: its drawing's code, loaded on first use, inside the frame it sits in while that code arrives. */
export function Figure({ type, props }: { type: string; props: Record<string, unknown> }) {
  const { drawings, shared } = useContext(FigureHost);
  if (!isFigureType(type)) return null;
  const Drawing = drawings[type];
  const chart = type === "Chart" && (props.kind === "line" || props.kind === "bar") ? props.kind : null;
  const title = typeof props.title === "string" ? props.title : null;
  // A share draws from its own code, which never suspends: no boundary, so its figures hydrate with the page, in the
  // same commit as what follows them, and a diagram never shows the server's guess at its height (shared-thread.tsx).
  if (shared) {
    return (
      <DrawingBoundary type={type} title={title} props={props} shared>
        <Drawing props={props} shared />
      </DrawingBoundary>
    );
  }
  return (
    <DrawingBoundary type={type} title={title} props={props} shared={shared}>
      <Suspense fallback={<FigureFrame type={type} chart={chart} state="frame" title={title} caption={typeof props.caption === "string" ? props.caption : null}><FrameOutline type={type} chart={chart} /></FigureFrame>}>
        <Drawing props={props} shared={shared} />
      </Suspense>
    </DrawingBoundary>
  );
}
