"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, type MouseEvent } from "react";
import { useRouter } from "next/navigation";

/**
 * A sheet holds one history entry while it is open, so Back closes it and stays on the page. Open layers stack
 * innermost last, and each popstate takes the top one: a menu sheet over the drawer closes before the drawer.
 */
type Layer =
  // `entry` names the entry the layer pushed, so a navigation on top of it shows.
  | { status: "open"; entry: string; onClose: "back" | "backOnUnmount" | "replace"; close: () => void }
  // A close on the page went back off the entry and waits for that popstate.
  | { status: "leaving"; done: () => void };

const layers: Layer[] = [];

function onPopState() {
  // Back from an entry that something else pushed on top of the sheet's lands on the sheet's own entry, so the sheet
  // stays. Only the Navigation API names the entry exactly; without it every popstate takes the top layer.
  const top = layers.at(-1);
  if (top?.status === "open" && window.navigation?.currentEntry?.key === top.entry) return;
  const layer = layers.pop();
  if (layers.length === 0) window.removeEventListener("popstate", onPopState);
  if (layer?.status === "open") layer.close();
  else layer?.done();
}

function add(layer: Layer) {
  if (layers.length === 0) window.addEventListener("popstate", onPopState);
  layers.push(layer);
}

function remove(layer: Layer) {
  const index = layers.indexOf(layer);
  if (index === -1) return;
  layers.splice(index, 1);
  if (layers.length === 0) window.removeEventListener("popstate", onPopState);
}

/**
 * The current entry. The Navigation API key survives a replace, such as a router refresh. Without that API,
 * history.length after the push stands in, which a push at Chrome's 50-entry cap or after a closed inner sheet misses.
 */
function currentEntry(): string {
  return window.navigation?.currentEntry?.key ?? `length ${window.history.length}`;
}

function sameOriginClick(event: MouseEvent): string | null {
  const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
  if (!(anchor instanceof HTMLAnchorElement) || event.defaultPrevented || event.button !== 0) return null;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  if (anchor.target || anchor.hasAttribute("download") || anchor.origin !== window.location.origin) return null;
  return anchor.pathname + anchor.search + anchor.hash;
}

/**
 * Gives an open sheet its own history entry. Back closes the sheet, a close on the page goes back off the entry, and a
 * parent that keeps the sheet open after Back gets a new entry.
 *
 * `closeThen` closes the sheet and runs an action once its entry is gone. A popstate during a navigation would cancel
 * it, and an action that unmounts the sheet would leave the entry behind. `followLink` is a click-capture handler for
 * the sheet's content that does the same for a link inside. `closeNow` runs an action at once and still goes back off
 * the entry, also when the action unmounts the sheet. It suits an action that must land in the same click and starts
 * no navigation. `navigate` lets the drawer stay open while the next page replaces its entry.
 */
export function useBackLayer(open: boolean, onOpenChange: (open: boolean) => void) {
  const router = useRouter();
  const layer = useRef<Layer | null>(null);
  const after = useRef<(() => void) | null>(null);
  const latest = useRef(onOpenChange);
  const [settled, resettle] = useReducer((count: number) => count + 1, 0);

  useEffect(() => {
    latest.current = onOpenChange;
  });

  useEffect(() => {
    const current = layer.current;
    const finish = () => {
      layer.current = null;
      const action = after.current;
      after.current = null;
      action?.();
    };
    if (current?.status === "open" && !layers.includes(current)) add(current);
    if (open && current === null) {
      window.history.pushState({ ...window.history.state }, "");
      after.current = null;
      const opened: Layer = {
        status: "open",
        entry: currentEntry(),
        onClose: "back",
        close: () => {
          layer.current = null;
          after.current = null;
          latest.current(false);
          resettle();
        },
      };
      layer.current = opened;
      add(opened);
    } else if (!open && current?.status === "open") {
      if (current.onClose === "replace" || currentEntry() !== current.entry) {
        remove(current);
        finish();
        return;
      }
      const leaving: Layer = {
        status: "leaving",
        done: () => {
          finish();
          resettle();
        },
      };
      layers[layers.indexOf(current)] = leaving;
      layer.current = leaving;
      window.history.back();
    }
  }, [open, settled]);

  // An unmount can be a navigation away, so it leaves the entry unless closeNow said otherwise. A leaving layer stays to
  // take its own popstate.
  useEffect(() => () => {
    const current = layer.current;
    if (current?.status !== "open") return;
    const index = layers.indexOf(current);
    if (current.onClose !== "backOnUnmount" || index === -1 || currentEntry() !== current.entry) {
      remove(current);
      return;
    }
    layers[index] = { status: "leaving", done: () => {} };
    window.history.back();
  }, []);

  const closeThen = useCallback((action: () => void) => {
    // A second pick while the sheet is going back would run both.
    if (layer.current?.status === "leaving") return;
    if (layer.current === null) {
      action();
      return;
    }
    layer.current.onClose = "back";
    after.current = action;
    latest.current(false);
  }, []);

  const closeNow = useCallback((action: () => void) => {
    if (layer.current?.status === "leaving") return;
    if (layer.current?.status === "open") {
      layer.current.onClose = "backOnUnmount";
      latest.current(false);
    }
    action();
  }, []);

  const followLink = useCallback((event: MouseEvent) => {
    if (layer.current?.status !== "open") return;
    const href = sameOriginClick(event);
    if (href === null) return;
    event.preventDefault();
    closeThen(() => router.push(href));
  }, [closeThen, router]);

  const navigate = useCallback((href: string) => {
    const current = layer.current;
    if (current?.status === "open" && currentEntry() === current.entry) {
      // Back would cancel the pending navigation if the drawer closes early, or undo it once it lands.
      current.onClose = "replace";
      router.replace(href);
    } else {
      router.push(href);
    }
  }, [router]);

  return useMemo(() => ({ closeThen, closeNow, followLink, navigate }), [closeThen, closeNow, followLink, navigate]);
}
