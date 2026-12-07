"use client";

import { Component, lazy, Suspense, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

class FeatureLoadError extends Error {
  constructor(message: string, options: ErrorOptions, readonly retry: () => void) {
    super(message, options);
  }
}

/**
 * A component whose code downloads the first time it renders, or earlier when `preload` runs, such as on hover of the
 * button that opens it. Code that has arrived renders at once, so a preloaded feature never shows its loading state.
 * `useSettled` turns true once the first download has arrived or failed, and stays true. The server has all the code,
 * so there it is true.
 */
export function lazyFeature<P extends object>(load: () => Promise<ComponentType<P>>) {
  let loaded: ComponentType<P> | null = null;
  let pending: Promise<ComponentType<P>> | null = null;
  let failed = false;
  let settled = false;
  const listeners = new Set<() => void>();
  // Also after a Retry succeeds, so `useReady` turns true when the code arrives late.
  const settle = () => {
    settled = true;
    for (const listener of listeners) listener();
  };
  // A failed import stays rejected until Retry, so a component that mounts again after the failure meets the same
  // error and shows it, instead of starting another download and waiting on it for good.
  const retry = () => {
    if (!failed) return;
    failed = false;
    pending = null;
    Waiting = waiting();
  };
  const start = (): Promise<ComponentType<P>> =>
    (pending ??= load().then(
      (component) => {
        loaded = component;
        settle();
        return component;
      },
      (cause: unknown) => {
        failed = true;
        settle();
        throw new FeatureLoadError("The feature's code did not load", { cause }, retry);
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
    // A preload after a failure asks again, so a feature whose code failed in the background opens normally.
    preload: (): Promise<void> => {
      retry();
      return start().then(() => {}, () => {});
    },
    /** Asks for the code if nothing has, without asking again after a failure. Safe to call while rendering. */
    ensure: (): void => void start().then(() => {}, () => {}),
    useSettled: () => useSyncExternalStore(subscribe, () => settled, () => true),
    /** True once the code has arrived. A failed download leaves it false. The server has all the code. */
    useReady: () => useSyncExternalStore(subscribe, () => loaded !== null, () => true),
  };
}

/** Keeps the 24px of the Thinking row while a message part's code downloads, so a prompt pinned above it never moves. */
export function PartLoading() {
  return (
    <div role="status" aria-label="Loading" className="flex h-6 items-center">
      <div className="shimmer h-2 w-40 rounded-full" />
    </div>
  );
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

/**
 * Shows `loading` while a feature's code downloads, and a Retry in its place when the download fails. `chrome` stays above
 * the failure, for a container whose own controls come from the feature that did not load.
 */
export function FeatureBoundary({ loading = <FeatureLoading />, chrome = null, children }: { loading?: ReactNode; chrome?: ReactNode; children: ReactNode }) {
  const [attempt, setAttempt] = useState(0);
  return (
    <LoadFailure key={attempt} chrome={chrome} onRetry={() => setAttempt((count) => count + 1)}>
      <Suspense fallback={loading}>{children}</Suspense>
    </LoadFailure>
  );
}

class LoadFailure extends Component<{ onRetry: () => void; chrome: ReactNode; children: ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  render() {
    const { error } = this.state;
    if (error === null) return this.props.children;
    if (!(error instanceof FeatureLoadError)) throw error;
    return (
      <>
        {this.props.chrome}
        <LoadFailureAlert
          onRetry={() => {
            error.retry();
            this.props.onRetry();
          }}
        />
      </>
    );
  }
}

/** What a container shows in place of a feature whose code did not download. */
export function LoadFailureAlert({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="flex items-center gap-3 p-4 text-sm text-destructive">
      <span className="min-w-0 flex-1">Could not load</span>
      <Button variant="outline" size="sm" onClick={onRetry} className="pointer-coarse:h-11">
        Retry
      </Button>
    </div>
  );
}
