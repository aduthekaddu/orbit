"use client";

import { createContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { WarningCircleIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { DESKTOP_QUERY } from "@/components/use-desktop";
import { UNDO_MS } from "./chat-delete";

// A failure stays on screen this long.
const ALERT_MS = 5_000;

// proto/core/css/overlays.css .toast: one at a time, radius 12, the raised surface and the floating shadow.
const surface = "flex min-w-[min(16.25rem,var(--notice-room))] max-w-(--notice-room) items-center gap-3 rounded-lg bg-popover py-2 pr-1.5 pl-3.5 text-sm text-foreground shadow-float";

const remPx = (rem: number) => rem * parseFloat(getComputedStyle(document.documentElement).fontSize);

/**
 * Where the toasts go (proto/core/js/toast.js): centered 12px above the composer, or 24px from the bottom of the part
 * of the pane the sidebar leaves; on a phone, centered 56px from the top, in the window or, when it is mounted inside
 * the drawer, in the drawer's width (--notice-room is the width a toast may take). Mount it inside an open modal so
 * the modal does not hide it.
 */
export function Notices({ children }: { children: React.ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const form = document.querySelector("textarea[data-chat-composer]")?.closest("form") ?? null;
    const place = () => {
      const style = element.style;
      if (!window.matchMedia(DESKTOP_QUERY).matches) {
        element.dataset.edge = "top";
        // The drawer's place by layout, not as drawn: it is sliding in when the toast mounts in it.
        const drawer = element.closest<HTMLElement>('[data-slot="sidebar-drawer"]');
        const room = drawer ? drawer.offsetWidth : window.innerWidth;
        style.setProperty("--notice-room", `${Math.max(0, room - remPx(2))}px`);
        Object.assign(style, { left: drawer ? `${Math.round(drawer.offsetLeft + drawer.offsetWidth / 2)}px` : "50%", top: `calc(env(safe-area-inset-top) + ${remPx(3.5)}px)`, bottom: "auto" });
        return;
      }
      style.setProperty("--notice-room", `${Math.max(0, window.innerWidth - remPx(2))}px`);
      element.dataset.edge = "bottom";
      const rect = form?.isConnected ? form.getBoundingClientRect() : null;
      if (rect && rect.width > 0) {
        Object.assign(style, { left: `${Math.round(rect.left + rect.width / 2)}px`, top: "auto", bottom: `${Math.round(window.innerHeight - rect.top + remPx(0.75))}px` });
        return;
      }
      const panel = document.querySelector('aside [data-slot="sidebar-panel"]')?.getBoundingClientRect();
      const offset = panel ? Math.max(0, panel.right) : 0;
      Object.assign(style, { left: `${Math.round(offset + (window.innerWidth - offset) / 2)}px`, top: "auto", bottom: `${Math.round(remPx(1.5))}px` });
    };
    place();
    const observer = new ResizeObserver(place);
    if (form) observer.observe(form);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  });
  return (
    <div ref={host} data-slot="notices" className="pointer-events-none fixed z-[60] flex w-max -translate-x-1/2 [--notice-room:calc(100vw-2rem)] flex-col items-center gap-2 *:pointer-events-auto">
      {children}
    </div>
  );
}

/**
 * When a toast is dismissed or expires, a copy of it with no role and no hooks fades out where it was over --dur-4
 * (`data-toast-exit` in globals.css). React has removed the toast by then, so nothing reads the copy. A toast that
 * only moves between the drawer and the page unmounts and mounts again in the same commit with the same id: it left
 * nowhere, so it gets no copy.
 */
function useLeavingCopy(ref: RefObject<HTMLElement | null>, id: string) {
  useLayoutEffect(() => {
    const node = ref.current;
    return () => {
      if (!node?.isConnected) return;
      const rect = node.getBoundingClientRect();
      const copy = node.cloneNode(true) as HTMLElement;
      for (const part of [copy, ...copy.querySelectorAll("*")]) {
        for (const name of ["role", "id", "data-undo-toast", "data-toast", "data-toast-id", "aria-live"]) part.removeAttribute(name);
      }
      copy.setAttribute("aria-hidden", "true");
      copy.inert = true;
      copy.dataset.toastExit = "";
      if (node.closest('[data-edge="top"]')) copy.style.setProperty("--toast-travel", "-60%");
      Object.assign(copy.style, { position: "fixed", left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, margin: "0", zIndex: "60", pointerEvents: "none" });
      copy.addEventListener("animationend", () => copy.remove(), { once: true });
      // The commit that removed this toast has finished by the end of this task, so a toast that moved is on screen.
      queueMicrotask(() => {
        if (document.querySelector(`[data-toast-id="${CSS.escape(id)}"]`)) return;
        document.body.append(copy);
        // A tab in the background runs no animation, so the copy also goes on its own.
        window.setTimeout(() => copy.remove(), 1_000);
      });
    };
  }, [ref, id]);
}

/**
 * Counts down UNDO_MS for each new `subject`, then calls `onExpire`. The countdown pauses while the toast reports
 * hover or focus, and keeps its remaining time when the toast moves between the drawer and the page.
 */
export function useUndoCountdown<T extends object>(subject: T | null, onExpire: (subject: T) => void) {
  const [paused, setPaused] = useState(false);
  const remaining = useRef(UNDO_MS);
  const expire = useRef(onExpire);
  useEffect(() => {
    expire.current = onExpire;
  });
  useEffect(() => {
    remaining.current = UNDO_MS;
  }, [subject]);
  useEffect(() => {
    if (!subject || paused) return;
    const started = Date.now();
    const timer = window.setTimeout(() => expire.current(subject), remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (Date.now() - started));
    };
  }, [subject, paused]);
  return setPaused;
}

/** Focuses the Undo button of the toast that was shown for chat `id`, if that toast is still on screen. */
export function focusUndo(id: string) {
  document.querySelector<HTMLElement>(`[data-undo-toast="${CSS.escape(id)}"] button`)?.focus();
}

export const DraftLeavesUndoFocus = createContext<RefObject<boolean> | null>(null);

export function UndoToast({ chatId, onUndo, onPausedChange }: { chatId: string; onUndo: (id: string) => void; onPausedChange: (paused: boolean) => void }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const report = useRef(onPausedChange);
  const self = useRef<HTMLDivElement>(null);
  useLeavingCopy(self, `undo:${chatId}`);
  useEffect(() => {
    report.current = onPausedChange;
  });
  useEffect(() => {
    report.current(hovered || focused);
  }, [hovered, focused]);
  // Hover and focus end with this copy of the toast.
  useEffect(() => () => report.current(false), []);

  return (
    <div
      ref={self}
      role="status"
      data-undo-toast={chatId}
      data-toast=""
      data-toast-id={`undo:${chatId}`}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
      className={surface}
    >
      <span className="flex-1">Chat deleted</span>
      <Button variant="ghost" size="xs" onClick={() => onUndo(chatId)} className="text-foreground max-md:h-10 pointer-coarse:h-10">
        Undo
      </Button>
    </div>
  );
}

/** A failure line that dismisses itself after ALERT_MS. Key it by the failure so a new one restarts the time. */
export function TimedAlert({ id, children, onDone }: { id: string; children: React.ReactNode; onDone: () => void }) {
  const done = useRef(onDone);
  const self = useRef<HTMLParagraphElement>(null);
  useLeavingCopy(self, id);
  useEffect(() => {
    done.current = onDone;
  });
  useEffect(() => {
    const timer = window.setTimeout(() => done.current(), ALERT_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <p ref={self} role="alert" data-toast="" data-toast-id={id} className={cn(surface, "py-3 pr-3.5 text-destructive")}>
      <WarningCircleIcon weight="bold" className="size-3.5 shrink-0" />
      {children}
    </p>
  );
}
