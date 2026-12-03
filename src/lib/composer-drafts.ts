import { z } from "zod";
import type { UserId } from "./policy";
import { LIMITS } from "./route-schema";

// Unsent composer text, kept in this browser's localStorage under one key per account and slot, so two tabs writing
// different chats never touch the same value. Only this module reads or writes those keys.

/** Where a composer's unsent text belongs: the one New chat composer, or a chat that has its chats row. */
export type DraftSlot = { kind: "new" } | { kind: "chat"; chatId: string };

export type DraftKey = string & { readonly __brand: "DraftKey" };

/** Twice the longest message Orbit sends, so a paste being cut down to size survives a reload. */
export const MAX_DRAFT_CHARS = 2 * LIMITS.userMessageText;
/** At MAX_DRAFT_CHARS each, this many drafts stay inside the 5 MB of storage browsers give a site. */
export const MAX_DRAFTS = 20;
export const MAX_DRAFT_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const WRITE_DELAY_MS = 400;
const PREFIX = "orbit-draft:";

const draftSchema = z.object({
  text: z.string().max(MAX_DRAFT_CHARS).refine((text) => text.trim() !== ""),
  updatedAt: z.number().int().nonnegative(),
});

export type Draft = z.infer<typeof draftSchema>;

export function draftKey(accountId: UserId, slot: DraftSlot): DraftKey {
  return `${PREFIX}${accountId}:${slot.kind === "new" ? "new" : `chat:${slot.chatId}`}` as DraftKey;
}

/** The draft a stored value holds, or null for a value that is missing, broken, blank, too long or too old. */
export function parseDraft(raw: string | null, now: number): Draft | null {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const draft = draftSchema.safeParse(value);
  return draft.success && now - draft.data.updatedAt <= MAX_DRAFT_AGE_MS ? draft.data : null;
}

/** The stored drafts to delete: each one that does not parse, then all but the newest MAX_DRAFTS of the rest. */
export function draftsToDrop(stored: readonly { key: string; raw: string | null }[], now: number): string[] {
  const kept = stored
    .flatMap(({ key, raw }) => {
      const draft = parseDraft(raw, now);
      return draft ? [{ key, updatedAt: draft.updatedAt }] : [];
    })
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_DRAFTS);
  const keep = new Set(kept.map(({ key }) => key));
  return stored.flatMap(({ key }) => (keep.has(key) ? [] : [key]));
}

// A browser can block storage or run out of room. A draft then lasts as long as its page, as before.
function withStorage<T>(run: (storage: Storage) => T, otherwise: T): T {
  try {
    return run(window.localStorage);
  } catch {
    return otherwise;
  }
}

function draftKeys(storage: Storage): string[] {
  return Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter((key): key is string => key?.startsWith(PREFIX) === true);
}

let pruned = false;
// Sign out moves it on, so a write that was still waiting from before never lands after.
let generation = 0;

/** One composer's link to one slot's stored draft. */
export type DraftBinding = {
  /** What the slot held when the binding opened. */
  readonly text: string;
  /** Takes the composer's new text. It is written after a pause in typing, when the page hides, or on close. */
  change(text: string): void;
  close(): void;
};

export function openDraft(key: DraftKey): DraftBinding {
  // The text this binding last read from the slot or wrote to it.
  let held = withStorage((storage) => {
    if (!pruned) {
      pruned = true;
      const stored = draftKeys(storage).map((stale) => ({ key: stale, raw: storage.getItem(stale) }));
      for (const stale of draftsToDrop(stored, Date.now())) storage.removeItem(stale);
    }
    return parseDraft(storage.getItem(key), Date.now())?.text ?? "";
  }, "");
  const opened = held;
  let pending: { text: string; generation: number } | null = null;
  let timer: number | undefined;

  function write() {
    window.clearTimeout(timer);
    if (pending === null) return;
    const { text, generation: queued } = pending;
    pending = null;
    if (queued !== generation || text === held) return;
    held = withStorage((storage) => {
      if (text.trim() && text.length <= MAX_DRAFT_CHARS) {
        storage.setItem(key, JSON.stringify({ text, updatedAt: Date.now() }));
        return text;
      }
      // A send or a clear removes only text this tab read or wrote, so newer text typed in another tab stays.
      if (parseDraft(storage.getItem(key), Date.now())?.text === held) storage.removeItem(key);
      return "";
    }, held);
  }

  function writeWhenHidden() {
    if (document.visibilityState === "hidden") write();
  }

  window.addEventListener("pagehide", write);
  document.addEventListener("visibilitychange", writeWhenHidden);
  return {
    text: opened,
    change(text) {
      pending = { text, generation };
      window.clearTimeout(timer);
      timer = window.setTimeout(write, WRITE_DELAY_MS);
    },
    close() {
      write();
      window.removeEventListener("pagehide", write);
      document.removeEventListener("visibilitychange", writeWhenHidden);
    },
  };
}

/** Deletes every draft this browser keeps for the account, and drops writes still waiting. Runs after Sign out. */
export function forgetDrafts(accountId: UserId) {
  generation += 1;
  const prefix = `${PREFIX}${accountId}:`;
  withStorage((storage) => {
    for (const key of draftKeys(storage)) if (key.startsWith(prefix)) storage.removeItem(key);
  }, undefined);
}
