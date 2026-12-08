import { createContext, useContext, useSyncExternalStore } from "react";

/**
 * The link or button whose page is on its way, by its `href` (`/new` for New chat). It lives outside React state so a
 * tap re-renders only the controls that show it, not the shell and every row of the sidebar.
 */
export type Leaving = {
  read: () => string | null;
  write: (href: string | null) => void;
  subscribe: (listener: () => void) => () => void;
};

export function createLeaving(): Leaving {
  let current: string | null = null;
  const listeners = new Set<() => void>();
  return {
    read: () => current,
    write(href) {
      if (href === current) return;
      current = href;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const LeavingContext = createContext<Leaving>(createLeaving());

/** Whether the page behind `href` is on its way after a tap on its control. */
export function useLeaving(href: string): boolean {
  const { read, subscribe } = useContext(LeavingContext);
  return useSyncExternalStore(subscribe, () => read() === href, () => false);
}

/** Whether any page is on its way. */
export function useAnyLeaving(): boolean {
  const { read, subscribe } = useContext(LeavingContext);
  return useSyncExternalStore(subscribe, () => read() !== null, () => false);
}
