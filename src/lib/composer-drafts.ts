import { z } from "zod";
import type { UserId } from "./policy";

// Text typed in a chat's composer and not sent, kept in this browser's localStorage. Only this module reads or writes
// these keys:
// - `orbit-draft:<account>:<chat id>` holds one chat's text and when it was saved.
// - `orbit-draft-new:<account>` names the account's draft chat that holds text and has not sent its first message, so
//   the next New chat can take that text.

/** The most drafts one account keeps. A save past it removes the account's oldest. */
export const MAX_DRAFTS = 20;
const SAVE_DELAY_MS = 400;
const PREFIX = "orbit-draft";

const draftKey = (account: UserId, chatId: string) => `${PREFIX}:${account}:${chatId}`;
const newChatKey = (account: UserId) => `${PREFIX}-new:${account}`;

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

function keysStartingWith(storage: Storage, prefix: string) {
  return Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter((key): key is string => key?.startsWith(prefix) === true);
}

// A new key can take the account past MAX_DRAFTS, so the oldest of its other drafts go, a value that does not parse first.
function write(storage: Storage, account: UserId, key: string, text: string) {
  const added = storage.getItem(key) === null;
  storage.setItem(key, JSON.stringify({ text, savedAt: Date.now() }));
  if (!added) return;
  const others = keysStartingWith(storage, `${PREFIX}:${account}:`).filter((other) => other !== key);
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
  /** Before a draft chat's first send, with no text of its own: moves in the text of the account's other draft chat. */
  adopt(): string;
  /** Takes the composer's text, to save after a pause in typing, when the page hides, or on close. Blank text saves at once. */
  change(text: string): void;
  close(): void;
};

/** `beforeFirstSend` says whether the chat is a draft chat that has not sent its first message. */
export function openDraft(account: UserId, chatId: string, beforeFirstSend: () => boolean): DraftBinding {
  const key = draftKey(account, chatId);
  const pointer = newChatKey(account);
  // The text this composer last read from or wrote to the chat's draft, and the change it has not written yet.
  let last = withStorage((storage) => read(storage, key)?.text ?? "", "");
  let waiting: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  // The last save wins. This writes the composer's change without reading what another tab stored since, so two tabs
  // on one chat each keep their own text on screen and the chat opens next with the text written last. Nothing writes
  // into an open composer.
  function save() {
    clearTimeout(timer);
    const next = waiting;
    waiting = null;
    if (next === null || next === last) return;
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

  window.addEventListener("pagehide", save);
  document.addEventListener("visibilitychange", saveWhenHidden);
  return {
    text: last,
    adopt() {
      if (!beforeFirstSend() || kept(last)) return "";
      return withStorage((storage) => {
        const from = storage.getItem(pointer);
        if (from === null || from === chatId) return "";
        const fromKey = draftKey(account, from);
        const adopted = read(storage, fromKey)?.text;
        if (adopted === undefined) return "";
        write(storage, account, key, adopted);
        storage.removeItem(fromKey);
        storage.setItem(pointer, chatId);
        last = adopted;
        return adopted;
      }, "");
    },
    change(next) {
      waiting = next;
      clearTimeout(timer);
      // A send empties the composer. Saving that at once keeps another tab's next New chat from taking sent text.
      if (kept(next)) timer = setTimeout(save, SAVE_DELAY_MS);
      else save();
    },
    close() {
      save();
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", saveWhenHidden);
    },
  };
}

/** Removes every draft this browser keeps, for every account. Sign out calls it. */
export function forgetDrafts() {
  withStorage((storage) => {
    for (const key of keysStartingWith(storage, PREFIX)) storage.removeItem(key);
  }, undefined);
}

/**
 * Removes the drafts of every account but this one. The signed-in app calls it when it opens for an account, so the
 * next person on a shared browser finds no one else's text, and the same person keeps theirs after a session ends.
 */
export function forgetOtherAccounts(account: UserId) {
  withStorage((storage) => {
    for (const key of keysStartingWith(storage, PREFIX)) {
      if (!key.startsWith(draftKey(account, "")) && key !== newChatKey(account)) storage.removeItem(key);
    }
  }, undefined);
}
