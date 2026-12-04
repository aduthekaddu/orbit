"use client";

import { Component, lazy, Suspense, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

class FeatureLoadError extends Error {}

/**
 * A component whose code downloads the first time it renders, or earlier when `preload` runs, such as on hover of the
 * button that opens it. Code that has arrived renders at once, so a preloaded feature never shows its loading state.
 * `useSettled` turns true once the first download has arrived or failed, and stays true. The server has all the code,
 * so there it is true.
 */
export function lazyFeature<P extends object>(load: () => Promise<ComponentType<P>>) {
  let loaded: ComponentType<P> | null = null;
  let pending: Promise<ComponentType<P>> | null = null;
  let settled = false;
  const listeners = new Set<() => void>();
  const settle = () => {
    if (settled) return;
    settled = true;
    for (const listener of listeners) listener();
  };
  const start = (): Promise<ComponentType<P>> =>
    (pending ??= load().then(
      (component) => {
        loaded = component;
        settle();
        return component;
      },
      (cause: unknown) => {
        // A failed download is not kept: the next preload or Retry asks again.
        pending = null;
        Waiting = waiting();
        settle();
        throw new FeatureLoadError("The feature's code did not load", { cause });
      },
    ));
  const waiting = () => lazy(() => start().then((component) => ({ default: component })));
  let Waiting = waiting();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  function Feature(props: P) {
    // Fixed at mount, so the tree under it keeps its state when the code arrives.
    const [Render] = useState(() => (loaded ?? Waiting) as ComponentType<P>);
    return <Render {...props} />;
  }
  return {
    Feature,
    preload: (): Promise<void> => start().then(() => {}, () => {}),
    useSettled: () => useSyncExternalStore(subscribe, () => settled, () => true),
  };
}

/**
 * A popover focuses its first control as it opens. Content whose code arrives later finds the focus on the popover
 * itself, so it takes it, as the popover would have given it. Attach the ref to any element inside the content.
 */
export function useOpeningFocus<T extends HTMLElement>(enabled: boolean) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const popover = ref.current?.closest<HTMLElement>('[role="dialog"]');
    if (!enabled || !popover || document.activeElement !== popover) return;
    popover.querySelector<HTMLElement>("input:not(:disabled), button:not(:disabled)")?.focus();
  }, [enabled]);
  return ref;
}

/** What a feature shows in its open container while its code downloads. */
export function FeatureLoading({ className }: { className?: string }) {
  return (
    <div role="status" aria-label="Loading" className={cn("flex flex-col gap-2.5 p-4", className)}>
      <Skeleton className="h-4 w-3/5" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-4/5" />
    </div>
  );
}

/** Shows `loading` while a feature's code downloads, and a Retry in its place when the download fails. */
export function FeatureBoundary({ loading = <FeatureLoading />, children }: { loading?: ReactNode; children: ReactNode }) {
  const [attempt, setAttempt] = useState(0);
  return (
    <LoadFailure key={attempt} onRetry={() => setAttempt((count) => count + 1)}>
      <Suspense fallback={loading}>{children}</Suspense>
    </LoadFailure>
  );
}

class LoadFailure extends Component<{ onRetry: () => void; children: ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  render() {
    const { error } = this.state;
    if (error === null) return this.props.children;
    if (!(error instanceof FeatureLoadError)) throw error;
    return (
      <div role="alert" className="flex items-center gap-3 p-4 text-sm text-destructive">
        <span className="min-w-0 flex-1">Could not load</span>
        <Button variant="outline" size="sm" onClick={this.props.onRetry} className="pointer-coarse:h-11">Retry</Button>
      </div>
    );
  }
}

const FIRST_USE = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"] as const;
type Preload = () => Promise<void>;
const firstAfterUse = new Set<Preload>();
const laterAfterUse = new Set<Preload>();
let used = false;

function runWhenIdle(run: () => void) {
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(run, { timeout: 2_000 });
  else window.setTimeout(run, 0);
}

function firstUse() {
  used = true;
  for (const type of FIRST_USE) window.removeEventListener(type, firstUse, true);
  const first = [...firstAfterUse];
  const later = [...laterAfterUse];
  firstAfterUse.clear();
  laterAfterUse.clear();
  runWhenIdle(() => void Promise.all(first.map((preload) => preload())).then(() => runWhenIdle(() => later.forEach((preload) => void preload()))));
}

/**
 * Downloads a feature's code once the reader first moves the pointer, touches, scrolls with a wheel or presses a key,
 * so a later click rarely waits, while a page that is only read downloads nothing more. It starts in idle time, never
 * inside the input. `first` code, which the next reply needs, downloads before the rest, so the rest does not slow that
 * reply down.
 */
export function preloadAfterFirstUse(preload: Preload, { first = false } = {}) {
  if (typeof window === "undefined") return;
  if (used) {
    runWhenIdle(() => void preload());
    return;
  }
  if (firstAfterUse.size === 0 && laterAfterUse.size === 0) for (const type of FIRST_USE) window.addEventListener(type, firstUse, { capture: true, passive: true });
  (first ? firstAfterUse : laterAfterUse).add(preload);
}
