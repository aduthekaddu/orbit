import { z } from "zod";
import type { UserId } from "./policy";

// Text typed in a chat's composer and not sent, kept in this browser's localStorage. Only this module reads or writes
// these keys:
// - `orbit-draft:<account>:<chat id>` holds one chat's text and when it was saved. Each id is URI-encoded, so an id with
//   a colon in it cannot share a key with another pair.
// - `orbit-draft-new:<account>` names one chat the server has not saved that holds text, so the next New chat can
//   start with a copy of it. Only the newest such chat is named.

/** The most drafts one account keeps. A save past it removes the account's oldest, a copy made by New chat included. */
export const MAX_DRAFTS = 20;
const SAVE_DELAY_MS = 400;
const PREFIX = "orbit-draft";

const draftKey = (account: UserId, chatId: string) => `${PREFIX}:${encodeURIComponent(account)}:${encodeURIComponent(chatId)}`;
const newChatKey = (account: UserId) => `${PREFIX}-new:${encodeURIComponent(account)}`;

/** Whose key this is, or null for a key of this module's family that no current code writes. */
function parseKey(key: string): { account: string; chat: string | null } | null {
  const [family, account, chat, ...extra] = key.split(":");
  if (account === undefined || extra.length > 0) return null;
  try {
    if (family === PREFIX && chat !== undefined) return { account: decodeURIComponent(account), chat: decodeURIComponent(chat) };
    if (family === `${PREFIX}-new` && chat === undefined) return { account: decodeURIComponent(account), chat: null };
  } catch {
    return null;
  }
  return null;
}

const kept = (text: string) => text.trim() !== "";

const storedDraft = z.object({ text: z.string().refine(kept), savedAt: z.number() });

/** The stored draft, or null for a missing value or one that does not parse. */
function read(storage: Storage, key: string) {
  const raw = storage.getItem(key);
  if (raw === null) return null;
  try {
    return storedDraft.safeParse(JSON.parse(raw)).data ?? null;
  } catch {
    return null;
  }
}

// Private mode, blocked site data and a full quota make storage throw. A draft then lasts only as long as its page.
function withStorage<T>(run: (storage: Storage) => T, otherwise: T): T {
  try {
    return run(window.localStorage);
  } catch {
    return otherwise;
  }
}

function draftKeys(storage: Storage) {
  return Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter((key): key is string => key?.startsWith(PREFIX) === true);
}

// A new key can take the account past MAX_DRAFTS, so the oldest of its other drafts go, a value that does not parse
// first. Only a save past the cap reads any other draft.
function write(storage: Storage, account: UserId, key: string, text: string) {
  const added = storage.getItem(key) === null;
  storage.setItem(key, JSON.stringify({ text, savedAt: Date.now() }));
  if (!added) return;
  const others = draftKeys(storage).filter((other) => {
    const parsed = parseKey(other);
    return other !== key && parsed?.account === account && parsed.chat !== null;
  });
  if (others.length + 1 <= MAX_DRAFTS) return;
  const oldest = others
    .map((other) => ({ key: other, savedAt: read(storage, other)?.savedAt ?? -Infinity }))
    .sort((a, b) => a.savedAt - b.savedAt)
    .slice(0, Math.max(0, others.length + 1 - MAX_DRAFTS));
  for (const stale of oldest) storage.removeItem(stale.key);
}

/** One composer's link to its chat's draft. */
export type DraftBinding = {
  /** The chat's stored text when the composer opened. */
  readonly text: string;
  /**
   * Before a chat's first send, with no text of its own: copies in the text of the chat the account's pointer names. The
   * copy never deletes from the other chat's slot, which stays until it is sent, emptied by its own composer, or pushed
   * out by the cap. The pointer then names this chat.
   */
  adopt(): string;
  /** Takes the composer's text, to save after a pause in typing, when the page hides, or on close. Blank text saves at once. */
  change(text: string): void;
  close(): void;
};

// The composers that can still save. Sign out stops them all, so none writes a draft back after it removed them.
const live = new Set<{ stop(): void }>();

/** `beforeFirstSend` says whether the server has not saved the chat and no send of it is in flight. */
export function openDraft(account: UserId, chatId: string, beforeFirstSend: () => boolean): DraftBinding {
  const key = draftKey(account, chatId);
  const pointer = newChatKey(account);
  // The text this composer last read from or wrote to the chat's draft, and the change it has not written yet.
  let last = withStorage((storage) => read(storage, key)?.text ?? "", "");
  let waiting: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let open = true;

  // The last save wins. This writes the composer's change without reading what another tab stored since, so two tabs
  // on one chat each keep their own text on screen and the chat opens next with the text written last. Nothing writes
  // into an open composer.
  function save() {
    clearTimeout(timer);
    const next = waiting;
    waiting = null;
    if (!open || next === null) return;
    // Blank text always removes the key, since another tab may have saved a draft after this composer read its own.
    if (kept(next) && next === last) return;
    withStorage((storage) => {
      if (kept(next)) write(storage, account, key, next);
      else storage.removeItem(key);
      last = next;
      if (kept(next) && beforeFirstSend()) storage.setItem(pointer, chatId);
      else if (storage.getItem(pointer) === chatId) storage.removeItem(pointer);
    }, undefined);
  }

  function saveWhenHidden() {
    if (document.visibilityState === "hidden") save();
  }

  function stop() {
    open = false;
    waiting = null;
    clearTimeout(timer);
    window.removeEventListener("pagehide", save);
    document.removeEventListener("visibilitychange", saveWhenHidden);
    live.delete(binding);
  }

  const binding = {
    text: last,
    adopt() {
      if (!open || !beforeFirstSend() || kept(last)) return "";
      return withStorage((storage) => {
        const from = storage.getItem(pointer);
        if (from === null || from === chatId) return "";
        const adopted = read(storage, draftKey(account, from))?.text;
        if (adopted === undefined) return "";
        write(storage, account, key, adopted);
        storage.setItem(pointer, chatId);
        last = adopted;
        return adopted;
      }, "");
    },
    change(next: string) {
      if (!open) return;
      waiting = next;
      clearTimeout(timer);
      // A send empties the composer. Saving that at once keeps another tab's next New chat from taking sent text.
      if (kept(next)) timer = setTimeout(save, SAVE_DELAY_MS);
      else save();
    },
    close() {
      save();
      stop();
    },
    stop,
  };
  live.add(binding);
  window.addEventListener("pagehide", save);
  document.addEventListener("visibilitychange", saveWhenHidden);
  return binding;
}

/** Removes every draft this browser keeps, for every account. Sign out calls it, and no open composer saves after it. */
export function forgetDrafts() {
  for (const binding of [...live]) binding.stop();
  withStorage((storage) => {
    for (const key of draftKeys(storage)) storage.removeItem(key);
  }, undefined);
}

/**
 * Removes the drafts of every account but this one. The signed-in app calls it when it opens for an account, so the
 * next person on a shared browser finds no one else's text, and the same person keeps theirs after a session ends.
 */
export function forgetOtherAccounts(account: UserId) {
  withStorage((storage) => {
    for (const key of draftKeys(storage)) {
      if (parseKey(key)?.account !== account) storage.removeItem(key);
    }
  }, undefined);
}
