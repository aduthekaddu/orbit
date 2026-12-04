"use client";

import { useLayoutEffect, useRef } from "react";
import { useAui, useAuiEvent, useAuiState } from "@assistant-ui/react";
import { openDraft, type DraftBinding } from "@/lib/composer-drafts";
import type { UserId } from "@/lib/policy";

/**
 * Puts the chat's unsent text in the thread composer when the chat opens, and keeps the composer's text as it changes.
 * It listens to text events instead of reading composer state, so typing renders nothing here. ChatPanel's key carries
 * the account, so another account gets its own composer.
 */
export function ComposerDraft({ accountId, chatId, isDraft }: { accountId: UserId; chatId: string; isDraft: boolean }) {
  const aui = useAui();
  // After a page load, assistant-ui binds the chat's thread only after hydration. Until then the composer is a
  // placeholder that throws on every write, and its thread always reads as loading.
  const ready = useAuiState((state) => !state.thread.isLoading);
  const draft = useRef<DraftBinding | null>(null);
  // Until its first message is sent, a draft chat's text moves to the next New chat.
  const beforeFirstSend = useRef(isDraft);
  useAuiEvent("composer.send", () => {
    beforeFirstSend.current = false;
  });
  // A layout effect, so a chat opened from another page shows its text in its first paint.
  useLayoutEffect(() => {
    if (!ready) return;
    const composer = aui.composer();
    const opened = openDraft(accountId, chatId, () => beforeFirstSend.current);
    if (composer.getState().text === "") {
      const text = opened.text || opened.adopt();
      if (text) composer.setText(text);
    }
    draft.current = opened;
    return () => {
      draft.current = null;
      opened.close();
    };
  }, [accountId, aui, chatId, ready]);
  useAuiEvent("composer.textChange", ({ text }) => draft.current?.change(text));
  return null;
}
