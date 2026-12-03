"use client";

import { Component, lazy, Suspense, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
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
    preload: () => void start().catch(() => {}),
    useSettled: () => useSyncExternalStore(subscribe, () => settled, () => true),
  };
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
const afterFirstUse = new Set<() => void>();
let used = false;

function runWhenIdle(run: () => void) {
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(run, { timeout: 2_000 });
  else window.setTimeout(run, 0);
}

function firstUse() {
  used = true;
  for (const type of FIRST_USE) window.removeEventListener(type, firstUse, true);
  runWhenIdle(() => {
    for (const preload of afterFirstUse) preload();
    afterFirstUse.clear();
  });
}

/**
 * Downloads a feature's code in idle time once the reader first moves the pointer, touches, scrolls with a wheel or
 * presses a key, so a later click rarely waits, while a page that is only read downloads nothing more.
 */
export function preloadAfterFirstUse(preload: () => void) {
  if (typeof window === "undefined") return;
  if (used) {
    runWhenIdle(preload);
    return;
  }
  if (afterFirstUse.size === 0) for (const type of FIRST_USE) window.addEventListener(type, firstUse, { capture: true, passive: true });
  afterFirstUse.add(preload);
}
