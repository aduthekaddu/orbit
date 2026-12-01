import { useCallback, useEffect, useRef, useState } from "react";
import type { ZodType } from "zod";
import { nextReload, requestJson, useLatestRequest, type Loaded } from "@/lib/request-json";

type Page<T> = { items: T[]; nextCursor: string | null };
type DisplayedPage<T> = Page<T> & { more: "idle" | "loading" | "failed" };
export type CursorList<T> = Loaded<DisplayedPage<T>>;

function loadedPage<T>(page: Page<T>): CursorList<T> {
  return { status: "done", data: { ...page, more: "idle" } };
}

export function updateListItems<T>(list: CursorList<T>, update: (items: T[]) => T[]): CursorList<T> {
  if (list.status !== "done" && list.status !== "revalidating") return list;
  return { ...list, data: { ...list.data, items: update(list.data.items) } };
}

export function useCursorList<T, Query>({ initial, url, parse, keyOf }: {
  initial?: Page<T>;
  url: (query: Query, cursor?: string) => string;
  parse: ZodType<Page<T>>;
  keyOf: (item: T) => string;
}) {
  const [list, setList] = useState<CursorList<T>>(() => initial ? loadedPage(initial) : { status: "pending" });
  const latest = useLatestRequest();
  const timer = useRef<number | undefined>(undefined);

  const clearTimer = useCallback(() => window.clearTimeout(timer.current), []);
  useEffect(() => clearTimer, [clearTimer]);

  const replacePage = useCallback((page: Page<T>, { cancel = true } = {}) => {
    if (cancel) {
      clearTimer();
      latest();
    }
    setList(loadedPage(page));
  }, [clearTimer, latest]);

  const load = useCallback((query: Query, { rows = "keep", delay }: {
    rows?: "keep" | "clear" | "unchanged";
    delay?: "search" | 0;
  } = {}) => {
    clearTimer();
    const signal = latest();
    if (rows === "clear") setList({ status: "pending" });
    if (rows === "keep") setList(nextReload);

    const request = () => {
      if (signal.aborted) return;
      void requestJson(url(query), { signal }, {
        parse,
        onOk: (page) => setList(loadedPage(page)),
        onFailed: (failure) => setList({ status: "failed", failure }),
      });
    };

    if (delay === undefined) request();
    else timer.current = window.setTimeout(request, delay === "search" ? 150 : delay);
  }, [clearTimer, latest, parse, url]);

  const showMore = useCallback((query: Query) => {
    if (list.status !== "done" || list.data.nextCursor === null) return;
    const signal = latest();
    const { nextCursor } = list.data;
    setList({ ...list, data: { ...list.data, more: "loading" } });
    void requestJson(url(query, nextCursor), { signal }, {
      parse,
      onOk: (page) => setList((current) => {
        if (current.status !== "done") return current;
        const seen = new Set(current.data.items.map(keyOf));
        const items = [...current.data.items, ...page.items.filter((item) => !seen.has(keyOf(item)))];
        return loadedPage({ ...page, items });
      }),
      onFailed: () => setList((current) => current.status === "done"
        ? { ...current, data: { ...current.data, more: "failed" } }
        : current),
    });
  }, [keyOf, latest, list, parse, url]);

  const drop = useCallback((key: string) => {
    setList((current) => updateListItems(current, (items) => items.filter((item) => keyOf(item) !== key)));
  }, [keyOf]);

  return { list, load, showMore, replacePage, drop };
}
