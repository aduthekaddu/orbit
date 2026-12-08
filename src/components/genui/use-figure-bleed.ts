"use client";

import { useLayoutEffect, type RefObject } from "react";
import { useElementWidth } from "./use-figure-size";

/** The gutter past the column that a figure's wide drawing may take, at most half of what the figure box adds. */
const EDGE = 32;

function scrollPort(node: HTMLElement): HTMLElement {
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(parent);
    if (/auto|scroll/.test(overflowX) || /auto|scroll/.test(overflowY)) return parent;
  }
  return document.documentElement;
}

/**
 * How far a wide drawing may hang past each side of its host's column: up to the figure box (--figure-w) and 32 px short
 * of the nearest scrolling ancestor's edge. A side panel or a narrow pane grants 0. Reads layout, writes nothing.
 */
function bleedOf(node: HTMLElement, port: HTMLElement) {
  const box = node.getBoundingClientRect();
  const figure = parseFloat(getComputedStyle(node).getPropertyValue("--figure-w")) * parseFloat(getComputedStyle(document.documentElement).fontSize);
  const portBox = port === document.documentElement ? { left: 0, right: document.documentElement.clientWidth } : port.getBoundingClientRect();
  const room = Math.min(box.left - portBox.left, portBox.right - box.right) - EDGE;
  const bleed = Math.max(0, Math.min((figure - box.width) / 2, room));
  return `${Math.floor(Number.isFinite(bleed) ? bleed : 0)}px`;
}

/**
 * Sets --fig-bleed on figure hosts (`[data-fig-host]`). Every host is read before any is written, so a thread of many
 * figures lays out once for all of them, not once each.
 */
function setBleeds(hosts: Iterable<[HTMLElement, HTMLElement]>) {
  const values = [...hosts].map(([node, port]) => [node, bleedOf(node, port)] as const);
  for (const [node, value] of values) if (node.style.getPropertyValue("--fig-bleed") !== value) node.style.setProperty("--fig-bleed", value);
}

/** Sets one host's bleed now: a figure calls this before it measures its box, since its layout effects run first. */
export function applyBleed(node: HTMLElement) {
  setBleeds([[node, scrollPort(node)]]);
}

// One observer for every host on the page and their scrolling ancestors, so a resize sets every bleed in one pass.
const portOf = new Map<HTMLElement, HTMLElement>();
let observer: ResizeObserver | null = null;

function watch(node: HTMLElement) {
  const port = scrollPort(node);
  portOf.set(node, port);
  observer ??= new ResizeObserver((entries) => {
    const changed = new Map<HTMLElement, HTMLElement>();
    for (const { target } of entries) {
      for (const [host, hostPort] of portOf) if (host === target || hostPort === target) changed.set(host, hostPort);
    }
    setBleeds(changed);
  });
  observer.observe(node);
  observer.observe(port);
  return () => {
    portOf.delete(node);
    observer?.unobserve(node);
    if (![...portOf.values()].includes(port)) observer?.unobserve(port);
  };
}

/** Keeps a figure host's --fig-bleed current as the host or its scrolling ancestor changes size. */
export function useFigureBleed(host: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const node = host.current;
    if (!node) return;
    applyBleed(node);
    return watch(node);
  }, [host]);
}

/**
 * The widths a figure lays out by: its own, and its box's, which hangs into the host's gutters by --fig-bleed. The
 * host's bleed is applied first, since a figure's layout effects run before its host's, so the first measure and the
 * first paint are already the final ones.
 */
export function useFigureWidths(figure: RefObject<HTMLElement | null>, box: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const host = figure.current?.closest<HTMLElement>("[data-fig-host]");
    if (host) applyBleed(host);
  }, [figure]);
  return { figureWidth: useElementWidth(figure), boxWidth: useElementWidth(box) };
}
