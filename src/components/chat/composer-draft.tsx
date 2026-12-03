"use client";

import { useLayoutEffect, useRef } from "react";
import { useAui, useAuiEvent, useAuiState } from "@assistant-ui/react";
import { openDraft, type DraftBinding, type DraftSlot } from "@/lib/composer-drafts";
import type { UserId } from "@/lib/policy";
import type { SendOutcomes } from "@/lib/send-outcome";

/**
 * Puts the slot's unsent text in the thread composer when the chat opens, keeps the composer's text as it changes, and
 * shows what another tab saves while the composer holds nothing newer. It listens to text events instead of reading
 * composer state, so typing renders nothing here. ChatPanel remounts it for another account.
 */
export function ComposerDraft({ accountId, slot, saved, sends }: {
  accountId: UserId;
  slot: DraftSlot;
  /** The chat's saved message ids, which tell whether a send cut off when the chat last closed reached the server. */
  saved: ReadonlySet<string>;
  sends: SendOutcomes;
}) {
  const aui = useAui();
  // After a page load, assistant-ui binds the chat's thread only after hydration. Until then the composer is a
  // placeholder that throws on every write, and its thread always reads as loading.
  const ready = useAuiState((state) => !state.thread.isLoading);
  const draft = useRef<DraftBinding | null>(null);
  const restored = useRef(false);
  const show = useRef((text: string) => aui.composer().setText(text));
  useLayoutEffect(() => {
    show.current = (text) => aui.composer().setText(text);
  }, [aui]);
  // What the composer opens with, once. A slot that changes later moves the composer's text there.
  const opening = useRef({ accountId, slot, saved });
  useLayoutEffect(() => {
    const binding = openDraft(opening.current.accountId, opening.current.slot, {
      saved: opening.current.saved,
      show: (text) => {
        if (restored.current) show.current(text);
      },
    });
    draft.current = binding;
    return () => {
      draft.current = null;
      binding.close();
      // A send still out when the chat closes can no longer come back to this composer.
      sends.afterClose((back) => binding.putBack(back.text, back.saved === "maybe" ? back.prompt : null));
    };
  }, [sends]);
  useLayoutEffect(() => {
    draft.current?.move(slot, () => aui.composer().getState().text);
  }, [aui, slot]);
  // A layout effect, so a chat opened from another page shows its text in its first paint.
  useLayoutEffect(() => {
    const open = draft.current;
    if (!ready || restored.current || !open) return;
    restored.current = true;
    const composer = aui.composer();
    const typed = composer.getState().text;
    if (typed) open.change(typed);
    else if (open.text) composer.setText(open.text);
  }, [aui, ready]);
  useAuiEvent("composer.textChange", ({ text }) => {
    if (restored.current) draft.current?.change(text);
  });
  return null;
}
