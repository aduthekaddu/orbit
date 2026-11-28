"use client";

import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import type { FileReceipt } from "@/lib/files/limits";
import type { KnownFile } from "@/lib/file-chips";

/** What the chat page knows about each file its messages reference, by canonical id. `chatFiles` in the store fills it. */
export type ChatFileMap = Readonly<Record<string, KnownFile & { messageId: string }>>;

export type ChatFilesStore = {
  subscribe: (listener: () => void) => () => void;
  get: (id: string) => KnownFile | undefined;
  /** A file a send just carried, shown from its receipt until the page refreshes with the saved row. */
  seed: (receipt: FileReceipt) => void;
  markDeleted: (id: string) => void;
  hydrate: (files: ChatFileMap) => void;
};

export function createChatFilesStore(initial: ChatFileMap): ChatFilesStore {
  let files = new Map<string, KnownFile>(Object.entries(initial));
  const listeners = new Set<() => void>();
  const write = (next: Map<string, KnownFile>) => {
    files = next;
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get: (id) => files.get(id),
    seed(receipt) {
      if (files.has(receipt.id)) return;
      const { name, kind, mediaType, size, textChars } = receipt;
      write(new Map(files).set(receipt.id, { name, kind, mediaType, size, textChars, state: "sent" }));
    },
    markDeleted(id) {
      const file = files.get(id);
      if (!file || file.state === "deleted") return;
      write(new Map(files).set(id, { ...file, state: "deleted" }));
    },
    // The server's rows replace what this tab knew. A file seeded since the last load stays until the server has it.
    hydrate(next) {
      write(new Map([...files, ...Object.entries(next)]));
    },
  };
}

const ChatFilesContext = createContext<ChatFilesStore | null>(null);

export function ChatFilesProvider({ store, children }: { store: ChatFilesStore; children: ReactNode }) {
  return <ChatFilesContext.Provider value={store}>{children}</ChatFilesContext.Provider>;
}

/** The chat's file store, or null outside a chat, such as the `/files` page. */
export function useChatFilesStore() {
  return useContext(ChatFilesContext);
}

const noSubscribe = () => () => {};

export function useKnownFile(id: string | null): KnownFile | undefined {
  const store = useContext(ChatFilesContext);
  return useSyncExternalStore(
    store?.subscribe ?? noSubscribe,
    () => (id && store ? store.get(id) : undefined),
    () => (id && store ? store.get(id) : undefined),
  );
}

/** A lookup that re-renders the caller when any file changes, for a composer that reads several. */
export function useKnownFiles(): (id: string) => KnownFile | undefined {
  const store = useContext(ChatFilesContext);
  const [, setTick] = useState(0);
  useEffect(() => store?.subscribe(() => setTick((tick) => tick + 1)), [store]);
  return (id) => store?.get(id);
}
