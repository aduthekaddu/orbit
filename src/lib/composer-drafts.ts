import { z } from "zod";
import type { UserId } from "./policy";
import { LIMITS } from "./route-schema";

// Unsent composer text, kept in this browser's localStorage under one key per account and slot. Only this module reads
// or writes those keys. Every open composer mirrors its slot: it saves its own edits, and while it holds the text it
// last read or saved, it shows what another tab saves there.

/** Where a composer's unsent text belongs: the one New chat composer, or a chat that has its chats row. */
export type DraftSlot = { kind: "new" } | { kind: "chat"; chatId: string };

export type DraftKey = string & { readonly __brand: "DraftKey" };

/** Twice the longest message Orbit sends, so a paste being cut down to size survives a reload. */
export const MAX_DRAFT_CHARS = 2 * LIMITS.userMessageText;
/** At MAX_DRAFT_CHARS each, this many drafts use under half of the 5.2 million characters Chromium stores for a site. */
export const MAX_DRAFTS = 20;
export const MAX_DRAFT_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** A clock moved back since a draft was saved dates it ahead of now. A date further ahead than this is a broken value. */
const MAX_DRAFT_AHEAD_MS = 24 * 60 * 60 * 1000;
const WRITE_DELAY_MS = 400;
const PREFIX = "orbit-draft:";
// One value per account that changes at each Sign out, so a composer opened before it never saves again, in any tab.
const SIGN_OUT_PREFIX = "orbit-draft-sign-out:";

const draftSchema = z.object({
  text: z.string().max(MAX_DRAFT_CHARS).refine((text) => text.trim() !== ""),
  /** When the text was typed. */
  updatedAt: z.number().int().nonnegative(),
  /** The id of a sent prompt whose chat closed before the server answered. The server may have saved it. */
  promptId: z.string().max(LIMITS.id).optional(),
});

export type Draft = z.infer<typeof draftSchema>;

export function draftKey(accountId: UserId, slot: DraftSlot): DraftKey {
  return `${PREFIX}${accountId}:${slot.kind === "new" ? "new" : `chat:${slot.chatId}`}` as DraftKey;
}

/** The draft a stored value holds, or null for a value that is missing, broken, blank, too long, too old or dated ahead. */
export function parseDraft(raw: string | null, now: number): Draft | null {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const draft = draftSchema.safeParse(value);
  if (!draft.success) return null;
  const age = now - draft.data.updatedAt;
  return age <= MAX_DRAFT_AGE_MS && age >= -MAX_DRAFT_AHEAD_MS ? draft.data : null;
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

/** Whether this browser keeps `text` as a draft: blank text holds nothing, and longer text does not fit. */
export const keepsAsDraft = (text: string) => text.trim() !== "" && text.length <= MAX_DRAFT_CHARS;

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

const read = (storage: Storage, key: DraftKey) => parseDraft(storage.getItem(key), Date.now());

// Returns whether the draft was saved. A new key can take the count past the cap, so it prunes. Out of room, the slot's
// older text goes too, so a reload cannot bring back text the composer no longer holds.
function save(storage: Storage, key: DraftKey, draft: Draft): boolean {
  const added = storage.getItem(key) === null;
  try {
    storage.setItem(key, JSON.stringify(draft));
  } catch {
    storage.removeItem(key);
    return false;
  }
  if (added) {
    const stored = draftKeys(storage).map((stale) => ({ key: stale, raw: storage.getItem(stale) }));
    for (const stale of draftsToDrop(stored, Date.now())) storage.removeItem(stale);
  }
  return true;
}

const signOutKey = (accountId: UserId) => `${SIGN_OUT_PREFIX}${accountId}`;
const signOutMark = (accountId: UserId) => withStorage((storage) => storage.getItem(signOutKey(accountId)), null);

const sameDraft = (a: Draft | null, b: Draft | null) => a?.text === b?.text && a?.updatedAt === b?.updatedAt;

/** One composer's link to one slot's stored draft. */
export type DraftBinding = {
  /** What the composer shows when it opens. */
  readonly text: string;
  /** Takes the composer's new text. It is saved after a pause in typing, when the page hides, or on close. */
  change(text: string): void;
  /** Moves the composer's text to another slot, when a draft chat's first message is saved. */
  move(slot: DraftSlot, composerText: () => string): void;
  /**
   * Puts a sent prompt back after the composer closed, before the text saved since. A prompt id marks a send whose
   * answer never came: the server may hold it, so the next open of its chat drops it when the thread has it.
   */
  putBack(text: string, promptId: string | null): void;
  close(): void;
};

export function openDraft(
  accountId: UserId,
  slot: DraftSlot,
  { saved, show }: {
    /** The chat's saved message ids. */
    saved: ReadonlySet<string>;
    /** Puts text another tab saved in the composer. */
    show: (text: string) => void;
  },
): DraftBinding {
  let place = slot;
  let key = draftKey(accountId, place);
  const mark = signOutMark(accountId);
  // The stored draft the composer's text came from, and the composer's text.
  let seen = withStorage((storage) => {
    const draft = read(storage, key);
    if (draft?.promptId === undefined || !saved.has(draft.promptId)) return draft;
    storage.removeItem(key);
    return null;
  }, null);
  let composer = seen?.text ?? "";
  // When the composer's unsaved text was typed.
  let editedAt: number | null = null;
  let timer: number | undefined;
  let open = true;

  const inStep = () => composer === (seen?.text ?? "");
  const signedOut = () => signOutMark(accountId) !== mark;

  function write() {
    window.clearTimeout(timer);
    if (editedAt === null) return;
    const at = editedAt;
    editedAt = null;
    if (signedOut()) return;
    withStorage((storage) => {
      const stored = read(storage, key);
      if (stored && !sameDraft(stored, seen) && stored.updatedAt > at) {
        // Another tab saved text typed later than this.
        seen = stored;
        composer = stored.text;
        if (open) show(stored.text);
        return;
      }
      if (keepsAsDraft(composer)) {
        const draft = { text: composer, updatedAt: at };
        seen = save(storage, key, draft) ? draft : null;
        return;
      }
      // Sent, cleared or too long: only the text this composer showed goes, so text another tab saved stays.
      if (stored && sameDraft(stored, seen)) storage.removeItem(key);
      seen = null;
    }, undefined);
  }

  function sync() {
    if (!open || !inStep() || signedOut()) return;
    const stored = withStorage((storage) => read(storage, key), seen);
    if (sameDraft(stored, seen)) return;
    seen = stored;
    composer = stored?.text ?? "";
    show(composer);
  }

  function onStorage(event: StorageEvent) {
    if (event.key === key || event.key === null) sync();
  }

  function writeWhenHidden() {
    if (document.visibilityState === "hidden") write();
  }

  window.addEventListener("pagehide", write);
  window.addEventListener("storage", onStorage);
  document.addEventListener("visibilitychange", writeWhenHidden);
  return {
    get text() {
      return composer;
    },
    change(text) {
      composer = text;
      window.clearTimeout(timer);
      if (inStep()) {
        editedAt = null;
        return;
      }
      editedAt = Date.now();
      timer = window.setTimeout(write, WRITE_DELAY_MS);
    },
    move(next, composerText) {
      if (draftKey(accountId, next) === key) return;
      window.clearTimeout(timer);
      editedAt = null;
      withStorage((storage) => {
        const stored = read(storage, key);
        if (stored && sameDraft(stored, seen)) storage.removeItem(key);
      }, undefined);
      place = next;
      key = draftKey(accountId, place);
      seen = withStorage((storage) => read(storage, key), null);
      composer = composerText();
      if (composer.trim() === "" || inStep()) return;
      editedAt = Date.now();
      write();
    },
    putBack(text, promptId) {
      // A new chat's first message may have made its chat, which this browser cannot tell from here.
      if (signedOut() || (promptId !== null && place.kind === "new")) return;
      withStorage((storage) => {
        const stored = read(storage, key);
        const draft: Draft = stored
          ? { text: `${text}\n\n${stored.text}`, updatedAt: Date.now() }
          : { text, updatedAt: Date.now(), ...(promptId === null ? {} : { promptId }) };
        if (keepsAsDraft(draft.text)) save(storage, key, draft);
      }, undefined);
    },
    close() {
      open = false;
      write();
      window.removeEventListener("pagehide", write);
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("visibilitychange", writeWhenHidden);
    },
  };
}

/** Deletes every draft this browser keeps for the account, and stops every composer opened before from saving. */
export function forgetDrafts(accountId: UserId) {
  const prefix = `${PREFIX}${accountId}:`;
  withStorage((storage) => {
    const marked = Number(storage.getItem(signOutKey(accountId)));
    storage.setItem(signOutKey(accountId), String(Number.isSafeInteger(marked) ? marked + 1 : 1));
    for (const key of draftKeys(storage)) if (key.startsWith(prefix)) storage.removeItem(key);
  }, undefined);
}
