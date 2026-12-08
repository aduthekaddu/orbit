"use client";

import type { UIMessage } from "ai";
import { FIGURE_DRAWINGS } from "@/components/genui/figures/index";
import { FeatureBoundary, lazyFeature, PartLoading } from "@/components/lazy-feature";
import { ensureRenderUi, useRenderUiSettled } from "@/components/tools/run-card";
import { FIGURE_TYPES, isFigureType, type FigureType } from "@/lib/genui/component-names";

// The code that draws a reply's text loads the first time a chat needs it: markdown with highlighted code. A new chat
// ships it only when the reader types a message. A tool's row, with its name and status, is not lazy; only its widget is.
const markdown = lazyFeature(() => import("./markdown-text").then((module) => module.MarkdownText));
/** Starts the download of the code every reply needs, for a reader who has begun to write one. */
export const preloadReplyCode = markdown.preload;

export function LazyMarkdownText(props: { className?: string; editable?: boolean }) {
  return (
    <FeatureBoundary loading={<PartLoading />}>
      <markdown.Feature {...props} />
    </FeatureBoundary>
  );
}

/** What a saved chat's messages need drawn before they show. */
// A tool part's type is `tool-` and the tool's name.
const RENDER_UI_PART = "tool-render_ui";

/** What a saved chat's messages need: nothing, the reply code, or that and the tool card with the figure types it draws. */
export type SavedParts = "none" | "text" | { figures: FigureType[] };

/** The figure type a saved render_ui part draws at its root, if any. */
function savedFigure(part: unknown): FigureType | null {
  const spec = (part as { output?: { spec?: { root?: unknown; elements?: Record<string, { type?: unknown }> } } }).output?.spec;
  const root = typeof spec?.root === "string" && spec.elements && Object.hasOwn(spec.elements, spec.root) ? spec.elements[spec.root]?.type : null;
  return isFigureType(root) ? root : null;
}

export function savedParts(messages: readonly { message: UIMessage }[]): SavedParts {
  if (messages.length === 0) return "none";
  const widgets = messages.flatMap(({ message }) => message.parts.filter((part) => part.type === RENDER_UI_PART));
  if (widgets.length === 0) return "text";
  return { figures: [...new Set(widgets.map(savedFigure).filter((type) => type !== null))] };
}

/**
 * True once the code a saved chat's messages need has arrived, or failed to, so the thread keeps its skeleton until
 * then and messages never paint as plain text first. A chat without saved messages needs nothing.
 */
export function useSavedPartsReady(parts: SavedParts) {
  // Asked for while the page hydrates rather than in an effect after it, so the download starts sooner. Asking twice
  // starts one download.
  const widgets = typeof parts === "object";
  if (typeof window !== "undefined" && parts !== "none") {
    markdown.ensure();
    if (widgets) ensureRenderUi();
    // The drawing of each figure type a saved reply holds, so no saved figure first shows a frame.
    if (widgets) for (const type of parts.figures) FIGURE_DRAWINGS[type].ensure();
  }
  const text = markdown.useSettled();
  const widget = useRenderUiSettled();
  // One hook per figure type, in the registry's fixed order.
  const drawn = FIGURE_TYPES.map((type) => FIGURE_DRAWINGS[type].useSettled());
  if (parts === "none") return true;
  if (!widgets) return text;
  return text && widget && parts.figures.every((type) => drawn[FIGURE_TYPES.indexOf(type)]);
}
