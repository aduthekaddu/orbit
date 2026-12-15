"use client";

import { createContext, createElement, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { z } from "zod";
import type { Artifact } from "@/lib/artifacts/detect";
import type { StoredChatArtifact } from "@/lib/artifacts/store";
import { requestJson, useLatestRequest } from "@/lib/request-json";
import { versionSummary } from "./artifact-versions";

type ArtifactContextValue = {
  /** The block key `?artifact=` names, whether or not its block is mounted. */
  selectedKey: string | null;
  artifact: Artifact | undefined;
  register: (artifact: Artifact) => () => void;
  open: (key: string) => void;
  close: () => void;
  /** The saved row for a block. Undefined while its reply streams, and for a draft chat. */
  storedFor: (key: string) => StoredChatArtifact | undefined;
  /** Whether the block is mounted, that is, on the branch the thread shows. */
  hasLive: (key: string) => boolean;
  applyRename: (lineageId: string, userTitle: string | null) => void;
  /** Reloads the saved rows after an edit changed a reply in place. */
  refresh: () => void;
  refreshFailed: boolean;
};

export const ArtifactContext = createContext<ArtifactContextValue | null>(null);

const storedArtifact = z.object({
  id: z.string(),
  key: z.string(),
  title: z.string(),
  derivedTitle: z.string(),
  userTitle: z.string().nullable(),
  lineageId: z.string(),
  number: z.number(),
  versions: z.array(versionSummary),
}) satisfies z.ZodType<StoredChatArtifact>;

const chatArtifacts = z.object({ artifacts: z.record(z.string(), storedArtifact) });

export const WIDE_SCREEN = "(min-width: 1024px)";

/** The state of an entry that `open` pushed. A reload keeps it, and a router refresh drops it. */
const pushedEntry = z.object({ artifactPushed: z.literal(true) });
const isPushed = (state: unknown) => pushedEntry.safeParse(state).success;
/** The current history entry: one this chat replaced, one `open` pushed, or a pushed one that Close is going back from. */
type Entry = "replaced" | "pushed" | "leaving";
const entryOf = (state: unknown): Entry => (isPushed(state) ? "pushed" : "replaced");
// Next copies its own fields into the state it is given, so each write gets a new object.
const pushedState = () => ({ artifactPushed: true }) satisfies z.input<typeof pushedEntry>;

function urlWith(key: string | null) {
  const url = new URL(window.location.href);
  if (key === null) url.searchParams.delete("artifact");
  else url.searchParams.set("artifact", key);
  return url;
}

export function ArtifactProvider({ chatId, initialArtifacts, children }: {
  chatId: string;
  initialArtifacts: Record<string, StoredChatArtifact>;
  children: ReactNode;
}) {
  const router = useRouter();
  const key = useSearchParams().get("artifact");
  const [artifacts, setArtifacts] = useState(() => new Map<string, Artifact>());
  // The page sends fresh rows after each refresh, and they replace any rows this chat loaded or renamed since.
  const [stored, setStored] = useState(initialArtifacts);
  const [fromPage, setFromPage] = useState(initialArtifacts);
  if (fromPage !== initialArtifacts) {
    setFromPage(initialArtifacts);
    setStored(initialArtifacts);
  }
  const [refreshFailed, setRefreshFailed] = useState(false);
  const latest = useLatestRequest();
  const entry = useRef<Entry>("replaced");
  const artifact = key ? artifacts.get(key) : undefined;
  const shown = artifact !== undefined;
  useEffect(() => {
    entry.current = entryOf(window.history.state);
    function onPopState(event: PopStateEvent) {
      entry.current = entryOf(event.state);
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
  // A pushed entry always holds `?artifact=`, so an entry without it is one a navigation such as the command palette made.
  // A refresh at the end of a reply writes the entry's state without the mark. Next writes a state that holds its own
  // fields as given, so the mark goes back without a router update.
  useLayoutEffect(() => {
    if (entry.current !== "pushed") return;
    if (!new URL(window.location.href).searchParams.has("artifact")) entry.current = "replaced";
    else if (!isPushed(window.history.state)) window.history.replaceState({ ...window.history.state, ...pushedState() }, "");
  });
  const register = useCallback((artifact: Artifact) => {
    setArtifacts((current) => new Map(current).set(artifact.key, artifact));
    return () => setArtifacts((current) => {
      if (current.get(artifact.key) !== artifact) return current;
      const next = new Map(current);
      next.delete(artifact.key);
      return next;
    });
  }, []);
  const open = useCallback((artifactKey: string) => {
    if (entry.current === "leaving") return;
    if (entry.current === "pushed" || shown || window.matchMedia(WIDE_SCREEN).matches) {
      window.history.replaceState(entry.current === "pushed" ? pushedState() : null, "", urlWith(artifactKey));
      return;
    }
    window.history.pushState(pushedState(), "", urlWith(artifactKey));
    entry.current = "pushed";
  }, [shown]);
  const close = useCallback(() => {
    switch (entry.current) {
      case "leaving":
        return;
      case "pushed":
        entry.current = "leaving";
        window.history.back();
        return;
      case "replaced":
        if (!window.matchMedia(WIDE_SCREEN).matches) {
          window.history.replaceState(null, "", urlWith(null));
          return;
        }
        // After a reload, replaceState leaves the old artifact in Next's query during the next reply refresh.
        router.replace(urlWith(null).href, { scroll: false });
    }
  }, [router]);
  const storedFor = useCallback((artifactKey: string) => (Object.hasOwn(stored, artifactKey) ? stored[artifactKey] : undefined), [stored]);
  const hasLive = useCallback((artifactKey: string) => artifacts.has(artifactKey), [artifacts]);
  const applyRename = useCallback((lineageId: string, userTitle: string | null) => {
    setStored((current) => Object.fromEntries(Object.entries(current).map(([rowKey, row]) => [
      rowKey,
      row.lineageId === lineageId ? { ...row, userTitle, title: userTitle ?? row.derivedTitle } : row,
    ])));
  }, []);
  const refresh = useCallback(() => {
    const signal = latest();
    void requestJson(`/api/chats/${encodeURIComponent(chatId)}/artifacts`, { signal }, {
      parse: chatArtifacts,
      onOk: (body) => {
        setStored(body.artifacts);
        setRefreshFailed(false);
      },
      onFailed: () => setRefreshFailed(true),
    });
  }, [chatId, latest]);
  const value = useMemo(() => ({
    selectedKey: key,
    artifact, register, open, close, storedFor, hasLive, applyRename, refresh, refreshFailed,
  }), [artifact, key, register, open, close, storedFor, hasLive, applyRename, refresh, refreshFailed]);
  return createElement(ArtifactContext.Provider, { value }, children);
}

export function useArtifact() {
  return useContext(ArtifactContext);
}
