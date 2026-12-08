"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ExportIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { headerButton, headerIcon } from "@/components/shell/header-slot";
import { FeatureLoading, LoadFailureAlert, lazyFeature } from "@/components/lazy-feature";
import { ShareFrame, shareView } from "./share-frame";

// One share session: its state machine, its requests and the checks on their answers. A chat that is never shared
// never loads them. The dialog's frame is the page's own code, so a click shows the dialog at once while the session
// downloads, and the frame stays mounted when the session arrives, so a phone's sheet keeps its one history entry.
const shareSession = lazyFeature(() => import("./share-session").then((module) => module.ShareSession));

function preloadShare() {
  void shareSession.preload();
  void shareView.preload();
}

type SlotProps = {
  chatId: string;
  savedIds: ReadonlySet<string>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onReopen: (reopen: boolean) => void;
  trigger: RefObject<HTMLButtonElement | null>;
};

/** The frame of one share session, with the session's code once it has arrived and a loading state or Retry until then. */
function ShareSlot({ chatId, savedIds, open, onOpenChange, onReopen, trigger }: SlotProps) {
  const ready = shareSession.useReady();
  const settled = shareSession.useSettled();
  // The session draws the view here once its code has arrived. `contents` leaves the view a direct child of the dialog.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const requestOpenChange = useRef<((open: boolean) => void) | null>(null);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => shareSession.ensure(), []);
  return (
    <>
      {ready ? <shareSession.Feature chatId={chatId} savedIds={savedIds} open={open} onOpenChange={onOpenChange} onReopen={onReopen} slot={slot} requestOpenChange={requestOpenChange} /> : null}
      <ShareFrame open={open} onOpenChange={(next) => (requestOpenChange.current ?? onOpenChange)(next)} trigger={trigger}>
        <div ref={setSlot} className="contents" />
        {ready ? null : settled && !retrying ? (
          <LoadFailureAlert
            onRetry={() => {
              setRetrying(true);
              void shareView.preload();
              void shareSession.preload().then(() => setRetrying(false));
            }}
          />
        ) : (
          <FeatureLoading className="min-h-0 flex-1 px-4 sm:px-6" />
        )}
      </ShareFrame>
    </>
  );
}

/**
 * The Share button and its session, returned apart. The toolbar moves between the header and the thread as the layout
 * changes, which remounts the button, so the caller keeps `session` at a place that does not move and a write in flight
 * survives the move. It loads nothing until opened, so a chat that is never shared never asks for a preview. Each open
 * starts a fresh session, unless a write from the last one is still sending or was refused while closed: then that session
 * reopens and shows it.
 */
export function useShareAction(chatId: string, savedIds: ReadonlySet<string>): { button: ReactNode; session: ReactNode } {
  const [open, setOpen] = useState(false);
  const [session, setSession] = useState(0);
  const reopen = useRef(false);
  const onReopen = useCallback((value: boolean) => { reopen.current = value; }, []);
  const trigger = useRef<HTMLButtonElement>(null);
  const button = (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={trigger}
          variant="ghost"
          size="icon"
          aria-label="Share"
          aria-haspopup="dialog"
          aria-expanded={open}
          onPointerEnter={preloadShare}
          onFocus={preloadShare}
          onClick={() => {
            if (!reopen.current) setSession((count) => count + 1);
            setOpen(true);
          }}
          className={headerButton}
        >
          <ExportIcon weight="bold" className={headerIcon} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">Share</TooltipContent>
    </Tooltip>
  );
  return {
    button,
    session: session > 0 ? <ShareSlot key={session} chatId={chatId} savedIds={savedIds} open={open} onOpenChange={setOpen} onReopen={onReopen} trigger={trigger} /> : null,
  };
}
