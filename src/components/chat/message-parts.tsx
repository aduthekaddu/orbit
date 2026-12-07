"use client";

import type { UIMessage } from "ai";
import type { ToolCallMessagePartProps } from "@assistant-ui/react";
import { isToolPartType } from "@/lib/chat-parts";
import { FeatureBoundary, lazyFeature } from "@/components/lazy-feature";

// The code that draws a reply's parts loads the first time a chat needs it: markdown with highlighted code, and the
// tool cards with their widgets. A new chat ships neither until the reader types a message.
const markdown = lazyFeature(() => import("./markdown-text").then((module) => module.MarkdownText));
const toolCards = lazyFeature(() => import("@/components/tools/run-card").then((module) => module.RunCard));
/** Starts the download of the code every reply needs, for a reader who has begun to write one. */
export const preloadReplyCode = markdown.preload;

/** Keeps the 24px of the Thinking row while a part's code downloads, so a prompt pinned above it never moves. */
function PartLoading() {
  return (
    <div role="status" aria-label="Loading" className="flex h-6 items-center">
      <div className="shimmer h-2 w-40 rounded-full" />
    </div>
  );
}

export function LazyMarkdownText(props: { className?: string; editable?: boolean }) {
  return (
    <FeatureBoundary loading={<PartLoading />}>
      <markdown.Feature {...props} />
    </FeatureBoundary>
  );
}

export function LazyRunCard(props: ToolCallMessagePartProps) {
  return (
    <FeatureBoundary loading={<PartLoading />}>
      <toolCards.Feature {...props} />
    </FeatureBoundary>
  );
}

/** What a saved chat's messages need drawn before they show. */
export type SavedParts = "none" | "text" | "tools";

export function savedParts(messages: readonly { message: UIMessage }[]): SavedParts {
  if (messages.length === 0) return "none";
  return messages.some(({ message }) => message.parts.some((part) => isToolPartType(part.type))) ? "tools" : "text";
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
    if (parts === "tools") toolCards.ensure();
  }
  const text = markdown.useSettled();
  const tools = toolCards.useSettled();
  if (parts === "none") return true;
  return text && (parts === "text" || tools);
}
