import { createContext, useCallback, useContext, useSyncExternalStore } from "react";

/**
 * The link or button whose page is on its way, by its `href` (`/new` for New chat). It lives outside React state so a
 * tap re-renders only the controls that show it, not the shell and every row of the sidebar. A control listens for its
 * own `href`, so a tap wakes the control that was pressed and the one it replaces, not hundreds of rows.
 */
export type Leaving = {
  read: () => string | null;
  write: (href: string | null) => void;
  /** Calls `listener` when `href` starts or stops being the one on its way. With `null`, when any page starts or stops. */
  subscribe: (href: string | null, listener: () => void) => () => void;
  /** How many hrefs have a listener. */
  watched: () => number;
};

export function createLeaving(): Leaving {
  let current: string | null = null;
  const listeners = new Map<string | null, Set<() => void>>();
  const notify = (href: string | null) => {
    for (const listener of [...(listeners.get(href) ?? [])]) listener();
  };
  return {
    read: () => current,
    write(href) {
      if (href === current) return;
      const before = current;
      current = href;
      for (const key of new Set([before, href, null])) notify(key);
    },
    subscribe(href, listener) {
      const set = listeners.get(href) ?? new Set();
      listeners.set(href, set.add(listener));
      return () => {
        set.delete(listener);
        if (set.size === 0 && listeners.get(href) === set) listeners.delete(href);
      };
    },
    watched: () => listeners.size,
  };
}

export const LeavingContext = createContext<Leaving>(createLeaving());

/** Whether the page behind `href` is on its way after a tap on its control. */
export function useLeaving(href: string): boolean {
  const leaving = useContext(LeavingContext);
  const subscribe = useCallback((listener: () => void) => leaving.subscribe(href, listener), [leaving, href]);
  return useSyncExternalStore(subscribe, () => leaving.read() === href, () => false);
}

const noSubscribe = () => () => {};

/** Whether any page under `prefix` is on its way. Pass null to skip listening. */
export function useAnyLeaving(prefix: string | null = ""): boolean {
  const leaving = useContext(LeavingContext);
  const subscribe = useCallback((listener: () => void) => leaving.subscribe(null, listener), [leaving]);
  return useSyncExternalStore(
    prefix === null ? noSubscribe : subscribe,
    () => prefix !== null && leaving.read()?.startsWith(prefix) === true,
    () => false,
  );
}
