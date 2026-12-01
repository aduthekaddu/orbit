"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { ThreadPrimitive, useAuiState } from "@assistant-ui/react";
import { earlierStart, openingStart, promptAtOrBefore } from "@/lib/message-window";
import { messageByRole } from "./messages";

const COMPONENTS = { UserMessage: messageByRole.user, AssistantMessage: messageByRole.assistant, SystemMessage: messageByRole.system };

// Prepending to a thread moves what the reader sees unless the scroll position makes up the difference, and a browser's
// own scroll anchoring would make it up a second time, so anchoring is off from the render until the position is set.
type Held = { top: number; height: number };

const ROLES = { u: "user", a: "assistant", s: "system" } as const;

/**
 * Which saved messages are mounted. A reloaded chat mounts its latest messages and mounts earlier ones as the reader
 * scrolls up, so opening it and sending in it cost the same however long it is. A chat that starts empty in this tab
 * mounts everything it gets.
 */
export function useMessageWindow(viewport: RefObject<HTMLElement | null>, focusMessageId: string | null | undefined) {
  // A string, so this does not render again on each streamed token: it changes when a message is added or replaced.
  const key = useAuiState((state) => state.thread.messages.map((message) => `${message.role === "user" ? "u" : message.role === "assistant" ? "a" : "s"}${message.id}`).join("\n"));
  const { ids, roles } = useMemo(() => {
    const entries = key === "" ? [] : key.split("\n");
    return { ids: entries.map((entry) => entry.slice(1)), roles: entries.map((entry) => ROLES[entry[0] as keyof typeof ROLES]) };
  }, [key]);
  const [from, setFrom] = useState<number | null>(null);
  if (from === null && ids.length > 0) setFrom(openingStart(roles, focusMessageId ? ids.indexOf(focusMessageId) : -1));
  const start = from === null ? 0 : promptAtOrBefore(roles, Math.min(from, ids.length - 1));

  const held = useRef<Held | null>(null);
  const showFrom = useCallback((target: number, now: boolean) => {
    const element = viewport.current;
    if (element) {
      held.current = { top: element.scrollTop, height: element.scrollHeight };
      element.style.overflowAnchor = "none";
    }
    const apply = () => setFrom((current) => Math.min(current ?? target, target));
    if (now) flushSync(apply);
    else apply();
  }, [viewport]);

  useLayoutEffect(() => {
    const element = viewport.current;
    const before = held.current;
    if (!element || !before) return;
    held.current = null;
    element.scrollTop = before.top + element.scrollHeight - before.height;
    requestAnimationFrame(() => {
      element.style.overflowAnchor = "";
    });
  }, [start, viewport]);

  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = viewport.current;
    const node = sentinel.current;
    if (!root || !node || start === 0) return;
    // Observed again after each step, so a step that leaves the top still close mounts the next one.
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) showFrom(earlierStart(roles, start), false);
    }, { root, rootMargin: "1200px 0px 0px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [start, roles, showFrom, viewport]);

  /** Mounts the message and everything after it, so it can be scrolled to. */
  const reveal = useCallback((messageId: string) => {
    const index = ids.indexOf(messageId);
    if (index < 0 || index >= start) return;
    showFrom(promptAtOrBefore(roles, index), true);
  }, [ids, roles, start, showFrom]);

  return { ids, start, sentinel, reveal };
}

export function MessageList({ messageWindow }: { messageWindow: ReturnType<typeof useMessageWindow> }) {
  const { ids, start, sentinel } = messageWindow;
  return (
    <>
      {start > 0 ? <div ref={sentinel} aria-hidden className="h-px -mb-[calc(1.5rem+1px)]" /> : null}
      {ids.slice(start).map((id, offset) => (
        <ThreadPrimitive.MessageByIndex key={id} index={start + offset} components={COMPONENTS} />
      ))}
    </>
  );
}
