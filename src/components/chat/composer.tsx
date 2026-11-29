"use client";

import { useContext, useEffect, useState, useSyncExternalStore, type Ref } from "react";
import Link from "next/link";
import { AuiIf, ComposerPrimitive } from "@assistant-ui/react";
import { ArrowUpIcon, StopIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { AttachButton, DraftAttachments, DropTarget, useComposerFiles } from "@/components/files/draft-attachments";
import { DraftLeavesUndoFocus } from "@/components/shell/undo-toast";
import { ModelChip } from "./model-picker";
import { useReplyLink } from "./reply-link";
import { ToolsTrigger } from "./tools-sheet";

const roundAction =
  "flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-[background-color,color,scale] duration-150 ease-orbit hover:bg-primary/90 enabled:active:scale-90 disabled:bg-surface-raised disabled:text-muted-foreground/60";

const noSubscribe = () => () => {};

export function Composer({ ready, needsOwnConnection = false, inputRef }: { ready: boolean; needsOwnConnection?: boolean; inputRef?: Ref<HTMLTextAreaElement> }) {
  const canCompose = useSyncExternalStore(noSubscribe, () => ready, () => false);
  // The draft that a keyboard delete of the open chat opens leaves focus on Undo. Once someone puts focus in this
  // composer, it takes focus on its own again, such as when a reply starts.
  const leavesUndoFocus = useContext(DraftLeavesUndoFocus);
  const [takesFocus, setTakesFocus] = useState(() => !leavesUndoFocus?.current);
  useEffect(() => {
    if (leavesUndoFocus) leavesUndoFocus.current = false;
  }, [leavesUndoFocus]);
  const reply = useReplyLink();
  const reconnecting = reply.kind === "reconnecting";
  const stopping = reply.kind === "stopping";
  const files = useComposerFiles();
  return (
    <ComposerPrimitive.Root
      {...files.dropHandlers}
      // Button, Enter and a programmatic submit all pass here, so a chip that is not ready holds every one of them.
      onSubmit={(event) => {
        if (!files.ready) event.preventDefault();
      }}
      className={cn(
        "relative rounded-2xl border bg-card shadow-card transition-[border-color,background-color] duration-200 ease-orbit focus-within:border-border-strong focus-within:bg-popover",
        !ready && "border-dashed bg-transparent shadow-none",
      )}
    >
      {needsOwnConnection && <p className="px-4 pt-3 text-sm text-muted-foreground">Connect your own provider to keep chatting.</p>}
      {files.notice ? <p role="alert" className="px-4 pt-3 text-meta text-destructive">{files.notice}</p> : null}
      <DraftAttachments files={files} />
      <ComposerPrimitive.Input
        ref={inputRef}
        data-chat-composer=""
        placeholder="Ask anything"
        rows={1}
        disabled={!canCompose}
        autoFocus={canCompose && takesFocus}
        onFocus={() => setTakesFocus(true)}
        addAttachmentOnPaste={false}
        onPaste={files.onPaste}
        className="block max-h-60 min-h-12 w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-field outline-none scrollbar-thin placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:placeholder:text-muted-foreground/50"
      />
      <div className="flex items-center justify-between gap-2 px-2.5 pb-2.5">
        {needsOwnConnection ? (
          <Button asChild variant="outline" size="sm" className="pointer-coarse:h-11">
            <Link href="/settings#connections">Add connection</Link>
          </Button>
        ) : (
          <div className="flex min-w-0 items-center gap-1.5">
            <AttachButton files={files} disabled={!canCompose} />
            <ToolsTrigger />
            <ModelChip />
          </div>
        )}
        {reply.stopError && <p role="alert" className="text-meta text-destructive">{reply.stopError}</p>}
        <AuiIf condition={(state) => state.thread.isRunning || reconnecting || stopping}>
          <button type="button" aria-label="Stop" className={roundAction} disabled={!reply.canStop} onClick={() => void reply.stop?.()}>
            <StopIcon weight="fill" className="size-3.5" />
          </button>
        </AuiIf>
        <AuiIf condition={(state) => !state.thread.isRunning && !reconnecting && !stopping}>
          <ComposerPrimitive.Send aria-label="Send" disabled={!canCompose || !files.ready} className={roundAction}>
            <ArrowUpIcon weight="regular" className="size-4" />
          </ComposerPrimitive.Send>
        </AuiIf>
      </div>
      <DropTarget files={files} />
    </ComposerPrimitive.Root>
  );
}
