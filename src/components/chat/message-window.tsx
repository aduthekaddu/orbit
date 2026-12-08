"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { ThreadPrimitive, useAuiState } from "@assistant-ui/react";
import { useArtifact } from "@/components/artifacts/use-artifact";
import { Button } from "@/components/ui/button";
import { artifactMessageId } from "@/lib/artifacts/detect";
import { branchChanged, earlierStart, focusIndex, messageKey, openingStart, promptAtOrBefore, readMessageKey } from "@/lib/message-window";
import { messageByRole } from "./messages";

const COMPONENTS = { UserMessage: messageByRole.user, AssistantMessage: messageByRole.assistant, SystemMessage: messageByRole.system };

/** How far above the thread's top the Earlier messages button starts the next step. */
const EARLIER_MARGIN = 1200;

// Prepending to a thread moves what the reader sees unless the scroll position makes up the difference, and a browser's
// own scroll anchoring would make it up a second time, so anchoring is off from the render until the position is set.
// The difference is the move of one message that stays mounted, not the change in the thread's height: a long prompt
// folds itself in a layout effect after the batch mounts, and only the message's own move counts that.
type Held = { id: string; top: number };

type Shown = { ids: readonly string[]; from: number | null };

/**
 * Which saved messages are mounted. A reloaded chat mounts its latest messages and mounts earlier ones as the reader
 * scrolls up, so opening it and sending in it cost the same however long it is. A chat that starts empty in this tab
 * mounts everything it gets. Switching to another branch starts the window again.
 */
export function useMessageWindow(viewport: RefObject<HTMLElement | null>, focusMessageId: string | null | undefined) {
  const requestedArtifact = useArtifact()?.selectedKey ?? null;
  // A string, so this does not render again on each streamed token: it changes when a message is added or replaced.
  const key = useAuiState((state) => messageKey(state.thread.messages));
  const { ids, roles } = useMemo(() => readMessageKey(key), [key]);
  const [shown, setShown] = useState<Shown>({ ids: [], from: null });
  if (shown.ids !== ids) {
    const opening = () => openingStart(roles, focusIndex(ids, [focusMessageId, requestedArtifact === null ? null : artifactMessageId(requestedArtifact)]));
    const from = shown.from === null ? (ids.length > 0 ? opening() : null) : branchChanged(shown.ids, ids) ? openingStart(roles, -1) : shown.from;
    setShown({ ids, from });
  }
  const from = shown.from;
  const start = from === null ? 0 : promptAtOrBefore(roles, Math.min(from, ids.length - 1));

  const held = useRef<Held | null>(null);
  const showFrom = useCallback((target: number, jumping: boolean) => {
    const element = viewport.current;
    const anchor = jumping ? null : element?.querySelector<HTMLElement>("[data-message-id]");
    if (element && anchor) {
      held.current = { id: anchor.dataset.messageId ?? "", top: anchor.getBoundingClientRect().top };
      element.style.overflowAnchor = "none";
    }
    const apply = () => setShown((current) => ({ ids: current.ids, from: Math.min(current.from ?? target, target) }));
    if (jumping) flushSync(apply);
    else apply();
  }, [viewport]);

  useLayoutEffect(() => {
    const element = viewport.current;
    const before = held.current;
    if (!element || !before) return;
    held.current = null;
    const settle = () => {
      const anchor = element.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(before.id)}"]`);
      if (anchor) element.scrollTop += anchor.getBoundingClientRect().top - before.top;
    };
    // Messages in the batch can lay themselves out again as they mount, which moves the anchor after this effect, so
    // the position is set again once those updates have run, and once more before anchoring comes back.
    settle();
    queueMicrotask(settle);
    requestAnimationFrame(() => {
      settle();
      element.style.overflowAnchor = "";
    });
  }, [start, viewport]);

  // The button is held in state, not a ref: a saved chat shows its skeleton until its parts' code arrives, so the
  // button can mount after this effect first ran, and the observer has to start when it does.
  const [earlier, setEarlier] = useState<HTMLButtonElement | null>(null);
  useEffect(() => {
    const root = viewport.current;
    const node = earlier;
    if (!root || !node || start === 0) return;
    const mount = () => showFrom(earlierStart(roles, start), false);
    // Observed again after each step, so a step that leaves the top still close mounts the next one. A focused button
    // is the keyboard reader's own control: focus scrolls it into view, and nothing mounts until it is pressed or
    // focus moves on while it is still close.
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting) && document.activeElement !== node) mount();
    }, { root, rootMargin: `${EARLIER_MARGIN}px 0px 0px 0px` });
    const close = () => {
      const box = node.getBoundingClientRect();
      const port = root.getBoundingClientRect();
      return box.bottom >= port.top - EARLIER_MARGIN && box.top <= port.bottom;
    };
    const left = () => requestAnimationFrame(() => {
      if (node.isConnected && document.activeElement !== node && close()) mount();
    });
    observer.observe(node);
    node.addEventListener("blur", left);
    return () => {
      observer.disconnect();
      node.removeEventListener("blur", left);
    };
  }, [start, roles, showFrom, viewport, earlier]);

  /** Mounts the message and everything after it, so it can be scrolled to. */
  const reveal = useCallback((messageId: string) => {
    const index = ids.indexOf(messageId);
    if (index < 0 || index >= start) return;
    showFrom(promptAtOrBefore(roles, index), true);
  }, [ids, roles, start, showFrom]);

  /** The button's step: the next earlier messages mount and the first of them takes focus, so the button leaving does not lose it. */
  const showEarlier = useCallback(() => {
    const target = earlierStart(roles, start);
    showFrom(target, true);
    viewport.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(ids[target])}"]`)?.focus();
  }, [ids, roles, start, showFrom, viewport]);

  return { ids, start, earlier: setEarlier, reveal, showEarlier };
}

export function MessageList({ messageWindow }: { messageWindow: ReturnType<typeof useMessageWindow> }) {
  const { ids, start, earlier, showEarlier } = messageWindow;
  return (
    <>
      {start > 0 ? (
        <Button ref={earlier} type="button" variant="ghost" size="sm" onClick={showEarlier} className="mx-auto text-muted-foreground pointer-coarse:min-h-touch">
          Earlier messages
        </Button>
      ) : null}
      {ids.slice(start).map((id, offset) => (
        <ThreadPrimitive.MessageByIndex key={id} index={start + offset} components={COMPONENTS} />
      ))}
    </>
  );
}
