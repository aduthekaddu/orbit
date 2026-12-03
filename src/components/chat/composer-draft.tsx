"use client";

import { useLayoutEffect, useRef } from "react";
import { useAui, useAuiEvent, useAuiState } from "@assistant-ui/react";
import { openDraft, type DraftBinding, type DraftKey } from "@/lib/composer-drafts";

/**
 * Puts the slot's unsent text in the thread composer when the chat opens, and keeps the composer's text as it changes.
 * It listens to text events instead of reading composer state, so typing renders nothing here.
 */
export function ComposerDraft({ draftKey }: { draftKey: DraftKey }) {
  const aui = useAui();
  const binding = useRef<{ draft: DraftBinding; restored: boolean } | null>(null);
  // After a page load, assistant-ui binds the chat's thread only after hydration. Until then the composer is a
  // placeholder that throws on every write, and its thread always reads as loading.
  const ready = useAuiState((state) => !state.thread.isLoading);
  useLayoutEffect(() => {
    const draft = openDraft(draftKey);
    binding.current = { draft, restored: false };
    return () => {
      binding.current = null;
      draft.close();
    };
  }, [draftKey]);
  // A layout effect, so a chat opened from another page shows its text in its first paint.
  useLayoutEffect(() => {
    const open = binding.current;
    if (!ready || !open || open.restored) return;
    open.restored = true;
    const composer = aui.composer();
    if (open.draft.text && !composer.getState().text) composer.setText(open.draft.text);
  }, [aui, draftKey, ready]);
  useAuiEvent("composer.textChange", ({ text }) => binding.current?.draft.change(text));
  return null;
}
