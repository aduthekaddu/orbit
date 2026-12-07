"use client";

import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { useAui, useAuiEvent, useAuiState } from "@assistant-ui/react";
import { openDraft, type DraftBinding } from "@/lib/composer-drafts";
import type { UserId } from "@/lib/policy";

/**
 * Puts the chat's unsent text in the thread composer when the chat opens, and keeps the composer's text as it changes.
 * It listens to text events instead of reading composer state, so typing renders nothing here. ChatPanel's key carries
 * the account, so another account gets its own composer.
 */
export function ComposerDraft({ accountId, chatId, saved, sending }: { accountId: UserId; chatId: string; saved: boolean; sending: RefObject<boolean> }) {
  const aui = useAui();
  // After a page load, assistant-ui binds the chat's thread only after hydration. Until then the composer is a
  // placeholder that throws on every write, and its thread always reads as loading.
  const ready = useAuiState((state) => !state.thread.isLoading);
  const draft = useRef<DraftBinding | null>(null);
  // Until the server saves the chat's first message, its text goes to the next New chat. `saved` follows the server's
  // value on every render, and a send keeps the chat out from when it starts until its outcome, which ChatPanel ends.
  const chatSaved = useRef(saved);
  useEffect(() => {
    chatSaved.current = saved;
  }, [saved]);
  useAuiEvent("composer.send", () => {
    sending.current = true;
  });
  // A layout effect, so a chat opened from another page shows its text in its first paint.
  useLayoutEffect(() => {
    if (!ready) return;
    const composer = aui.composer();
    const opened = openDraft(accountId, chatId, () => !chatSaved.current && !sending.current);
    if (composer.getState().text === "") {
      const text = opened.text || opened.adopt();
      if (text) composer.setText(text);
    }
    draft.current = opened;
    return () => {
      draft.current = null;
      opened.close();
    };
  }, [accountId, aui, chatId, ready, sending]);
  useAuiEvent("composer.textChange", ({ text }) => draft.current?.change(text));
  return null;
}
