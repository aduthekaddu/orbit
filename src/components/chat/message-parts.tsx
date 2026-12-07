"use client";

import type { UIMessage } from "ai";
import { FeatureBoundary, lazyFeature, PartLoading } from "@/components/lazy-feature";
import { ensureRenderUi, useRenderUiSettled } from "@/components/tools/run-card";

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

export type SavedParts = "none" | "text" | "widget";

export function savedParts(messages: readonly { message: UIMessage }[]): SavedParts {
  if (messages.length === 0) return "none";
  return messages.some(({ message }) => message.parts.some((part) => part.type === RENDER_UI_PART)) ? "widget" : "text";
}

/**
 * True once the code a saved chat's messages need has arrived, or failed to, so the thread keeps its skeleton until
 * then and messages never paint as plain text first. A chat without saved messages needs nothing.
 */
export function useSavedPartsReady(parts: SavedParts) {
  // Asked for while the page hydrates rather than in an effect after it, so the download starts sooner. Asking twice
  // starts one download.
  if (typeof window !== "undefined" && parts !== "none") {
    markdown.ensure();
    if (parts === "widget") ensureRenderUi();
  }
  const text = markdown.useSettled();
  const widget = useRenderUiSettled();
  if (parts === "none") return true;
  return text && (parts === "text" || widget);
}
