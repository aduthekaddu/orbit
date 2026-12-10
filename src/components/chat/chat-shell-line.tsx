"use client";

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useAuiState } from "@assistant-ui/react";
import { useChatShell } from "@/components/shell/header-slot";
import { useChoiceLabel } from "./model-picker";

/**
 * Tells the shell about the open chat: the model line under the header's title, from the same choice the composer's
 * chip reads, and whether a reply is being written, for the dot on the chat's sidebar row.
 */
export function ChatShellLine({ chatId }: { chatId: string }) {
  const shell = useChatShell();
  const label = useChoiceLabel();
  const writing = useAuiState((state) => state.thread.isRunning);
  const setWriting = shell?.setWriting;
  useEffect(() => {
    if (!setWriting) return;
    setWriting(chatId, writing);
    return () => setWriting(chatId, false);
  }, [setWriting, chatId, writing]);
  return shell?.modelSlot && label ? createPortal(label, shell.modelSlot) : null;
}
