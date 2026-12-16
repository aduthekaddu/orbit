"use client";

import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type Ref } from "react";
import Link from "next/link";
import { AuiIf, ComposerPrimitive, useAui, useAuiState } from "@assistant-ui/react";
import { ArrowUpIcon } from "@phosphor-icons/react";
import { Button, buttonVariants } from "@/components/ui/button";
import { composerKeyAction } from "@/lib/composer-keys";
import { cn } from "@/lib/utils";
import { AttachButton, ComposerNotice, DraftAttachments, DropTarget, useComposerFiles } from "@/components/files/draft-attachments";
import { DraftLeavesUndoFocus } from "@/components/shell/undo-toast";
import { IconAction } from "./icon-action";
import { ModelChip } from "./model-picker";
import { preloadReplyCode } from "./message-parts";
import { useReplyLink } from "./reply-link";
import { useTakeBack } from "./take-back";
import { ToolsTrigger } from "./tools-sheet";

// Send is the primary button (the accent), Stop the ink square; both 32px with radius 8, 40px with radius 10 on touch.
const sendClass = cn(buttonVariants({ variant: "primary", size: "icon" }), "cmp-send size-[var(--cmp-ctl,2rem)] rounded-[var(--cmp-send-r,var(--r-8))] transition-[background-color,color,scale] duration-(--dur-2)");
const stopClass =
  "cmp-send inline-flex cursor-pointer items-center justify-center bg-primary text-primary-foreground transition-[background-color,color,scale] duration-(--dur-2) select-none motion-safe:active:not-disabled:scale-(--press-scale) disabled:cursor-default disabled:opacity-50";

const noSubscribe = () => () => {};

export function Composer({ ready, needsOwnConnection = false, inputRef }: { ready: boolean; needsOwnConnection?: boolean; inputRef?: Ref<HTMLTextAreaElement> }) {
  const canCompose = useSyncExternalStore(noSubscribe, () => ready, () => false);
  const leavesUndoFocus = useContext(DraftLeavesUndoFocus);
  // ComposerPrimitive.Input also gates its focus when a reply starts on autoFocus, so focusing it turns autoFocus back on.
  const [takesFocus, setTakesFocus] = useState(() => !leavesUndoFocus?.current);
  useEffect(() => {
    if (leavesUndoFocus) leavesUndoFocus.current = false;
  }, [leavesUndoFocus]);
  const reply = useReplyLink();
  const reconnecting = reply.kind === "reconnecting";
  const stopping = reply.kind === "stopping";
  const files = useComposerFiles();
  const aui = useAui();
  const refused = useTakeBack();
  const running = useAuiState((state) => state.thread.isRunning) || reconnecting || stopping;
  // The reply to a message being written needs this code, so it downloads while the reader types, not before.
  const writing = useAuiState((state) => state.composer.text.length > 0);
  useEffect(() => {
    if (writing) void preloadReplyCode();
  }, [writing]);
  const input = useRef<HTMLTextAreaElement | null>(null);
  const setInput = useCallback((element: HTMLTextAreaElement | null) => {
    input.current = element;
    if (typeof inputRef === "function") inputRef(element);
    else if (inputRef) inputRef.current = element;
  }, [inputRef]);
  const stop = () => {
    // Send takes Stop's place, so focus would fall to the page. On touch, focus in the field would open the keyboard.
    if (!window.matchMedia("(pointer: coarse)").matches) input.current?.focus();
    void reply.stop?.();
  };
  const notices = [
    refused ? { kind: "warning" as const, text: refused } : null,
    files.problem ? { kind: "error" as const, text: files.problem } : null,
    files.notice ? { kind: "error" as const, text: files.notice } : null,
    reply.stopError ? { kind: "error" as const, text: reply.stopError } : null,
  ].filter((notice) => notice !== null);
  return (
    <ComposerPrimitive.Root
      {...files.dropHandlers}
      // Button, Enter and a programmatic submit all pass here, so a chip that is not ready holds every one of them.
      onSubmit={(event) => {
        if (!files.ready) event.preventDefault();
      }}
      data-refused={refused ? "" : undefined}
      data-unready={ready ? undefined : ""}
      className="composer"
    >
      {needsOwnConnection && <p className="cmp-note text-sm">Connect your own provider to keep chatting.</p>}
      <DraftAttachments files={files} />
      <ComposerPrimitive.Input
        ref={setInput}
        data-chat-composer=""
        cancelOnEscape={false}
        onKeyDown={(event) => {
          const action = composerKeyAction(event.nativeEvent, { running, canStop: reply.canStop, canCancel: aui.composer.getState().canCancel });
          if (action === null) return;
          event.preventDefault();
          if (action === "stop") stop();
          if (action === "cancel") aui.composer.cancel();
        }}
        aria-label="Ask anything"
        placeholder="Ask anything"
        rows={1}
        disabled={!canCompose}
        autoFocus={canCompose && takesFocus}
        onFocus={() => setTakesFocus(true)}
        addAttachmentOnPaste={false}
        onPaste={files.onPaste}
        className="cmp-input text-field outline-none scrollbar-thin"
      />
      {notices.map((notice) => (
        <ComposerNotice key={`${notice.kind}:${notice.text}`} kind={notice.kind}>
          {notice.text}
        </ComposerNotice>
      ))}
      <div className="cmp-bar">
        {needsOwnConnection ? (
          <Button asChild size="sm" className="ml-2 pointer-coarse:h-11">
            <Link href="/settings#connections">Add connection</Link>
          </Button>
        ) : (
          <div className="cmp-left">
            <AttachButton files={files} disabled={!canCompose} />
            <ToolsTrigger />
          </div>
        )}
        <div className="cmp-right">
          {needsOwnConnection ? null : <ModelChip />}
          <AuiIf condition={(state) => state.thread.isRunning || reconnecting || stopping}>
            <IconAction label="Stop">
              <button type="button" className={stopClass} disabled={!reply.canStop} onClick={stop}>
                <span aria-hidden className="cmp-stop-sq" />
              </button>
            </IconAction>
          </AuiIf>
          <AuiIf condition={(state) => !state.thread.isRunning && !reconnecting && !stopping}>
            <IconAction label="Send">
              <ComposerPrimitive.Send disabled={!canCompose || !files.ready} className={sendClass}>
                <ArrowUpIcon weight="bold" className="size-4" />
              </ComposerPrimitive.Send>
            </IconAction>
          </AuiIf>
        </div>
      </div>
      <DropTarget files={files} />
    </ComposerPrimitive.Root>
  );
}
