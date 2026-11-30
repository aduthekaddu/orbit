"use client";

import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { useAui, useAuiEvent } from "@assistant-ui/react";
import type { SendOutcomes } from "@/lib/send-outcome";
import { attachmentFileId } from "@/lib/file-chips";
import { useUploadAdapter } from "@/components/files/draft-attachments";
import { useChatHandle } from "./chat-handle";

type TakeBackState = { sends: SendOutcomes; reason: string; setReason: (reason: string) => void };

const TakeBackContext = createContext<TakeBackState | null>(null);

/**
 * Holds the reason a send was refused above the composers. Taking the only prompt off an empty chat swaps the
 * empty-state composer for the thread's, and a reason kept inside either composer would go with it.
 */
export function TakeBackProvider({ sends, children }: { sends: SendOutcomes; children: ReactNode }) {
  const [reason, setReason] = useState("");
  return <TakeBackContext.Provider value={{ sends, reason, setReason }}>{children}</TakeBackContext.Provider>;
}

type Thread = ReturnType<ReturnType<typeof useAui>["thread"]>;

/**
 * Drops a refused edit and puts the thread back on the saved message it replaced, with that message's newest descendants.
 * Deleting the edit alone would leave the thread on the path before the edit, which is empty when the first prompt was
 * edited. Returns false when the thread no longer holds the saved message.
 */
function returnToBranch(thread: Thread, edit: string, replaced: string): boolean {
  const kept = thread.export().messages.filter(({ message }) => message.id !== edit);
  if (!kept.some(({ message }) => message.id === replaced)) return false;
  let head = replaced;
  for (let child = kept.findLast(({ parentId }) => parentId === head); child; child = kept.findLast(({ parentId }) => parentId === head)) {
    head = child.message.id;
  }
  thread.import({ headId: head, messages: kept });
  return true;
}

/**
 * Moves a prompt the server saved nothing of, or that never left, from the thread back into the composer with its
 * files. Deleting it through the runtime also drops it from the branch tree, so no branch can bring it back. Returns the
 * server's reason, which shows until the next send. Each file goes back through the upload adapter, so removing its chip
 * deletes the pending upload instead of leaving it counted against storage.
 */
export function useTakeBack() {
  const taking = useContext(TakeBackContext);
  const aui = useAui();
  const chat = useChatHandle();
  const uploads = useUploadAdapter();
  const sends = taking?.sends;
  const setReason = taking?.setReason;
  useAuiEvent("composer.send", () => setReason?.(""));
  useLayoutEffect(() => sends?.onTakeBack(({ prompt, replaces, error }) => {
    const thread = aui.thread();
    const message = thread.getState().messages.find((candidate) => candidate.id === prompt);
    if (!message) return;
    chat()?.clearError();
    if (replaces === null || !returnToBranch(thread, prompt, replaces)) void thread.deleteMessage(prompt);
    const text = message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n");
    const composer = aui.composer();
    const typed = composer.getState().text;
    composer.setText(typed ? `${text}\n\n${typed}` : text);
    for (const attachment of message.attachments ?? []) {
      const fileId = attachmentFileId(attachment);
      const restored = fileId === null ? null : uploads?.restore(fileId) ?? null;
      if (restored) void composer.addAttachment(restored);
      else void composer.addAttachment({ type: attachment.type, name: attachment.name, contentType: attachment.contentType, content: attachment.content });
    }
    setReason?.(error ?? "");
  }), [aui, chat, sends, setReason, uploads]);
  return taking?.reason ?? "";
}
