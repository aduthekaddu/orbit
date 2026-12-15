"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { XIcon } from "@phosphor-icons/react";
import { useAui } from "@assistant-ui/react";
import type { ArtifactVersionSummary } from "@/lib/artifacts/store";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useChatId } from "@/components/chat/chat-id";
import { cn } from "@/lib/utils";
import { FeatureBoundary, FeatureLoading, lazyFeature } from "@/components/lazy-feature";
import { ErrorLine, PanelBar, PanelTitle, ROW_RULE, TOUCH_ICON } from "./panel-chrome";
import { artifactOpenerKey, useArtifact, WIDE_SCREEN } from "./use-artifact";

// The panel's preview, code, versions and diff load the first time an artifact opens in a chat.
const artifactPanel = lazyFeature(() => import("./artifact-panel").then((module) => module.ArtifactPanel));
export const preloadArtifactPanel = artifactPanel.preload;

/** The panel's header before the panel's code arrives, so a reader can leave however slow the download is. */
function ArtifactHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <PanelBar>
      <PanelTitle title={title} />
      <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose} className={cn("shrink-0 max-[720px]:size-10", TOUCH_ICON)}><XIcon weight="bold" className="size-4.5" /></Button>
    </PanelBar>
  );
}

function subscribeWidth(callback: () => void) {
  const media = window.matchMedia(WIDE_SCREEN);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

function isWideScreen() { return window.matchMedia(WIDE_SCREEN).matches; }

/** Escape in the title field cancels the rename and leaves the panel, its dialog, and the drawer open. */
function inRename(event: Event) {
  return event.target instanceof HTMLElement && event.target.closest("[data-artifact-rename]") !== null;
}

/** The phone sheet takes focus itself on open. Focusing its first button, Rename, would open that tooltip over the tabs. */
function focusSelf(event: Event) {
  event.preventDefault();
  (event.currentTarget as HTMLElement).focus();
}

/** DialogContent gives focus back to what opened it, and SheetContent expects a trigger to do that. This sheet has none. */
function useOpener() {
  const opener = useRef<{ element: Element | null; key?: string } | null>(null);
  return {
    // On reload the composer can have focus. Remember the original button before Back leaves its entry.
    remember: () => { opener.current = { element: document.activeElement, key: artifactOpenerKey() }; },
    restore: (chat: HTMLElement | null) => {
      if (!opener.current || (document.activeElement && document.activeElement !== document.body)) return;
      const { element, key } = opener.current;
      const button = key ? chat?.querySelector<HTMLButtonElement>(`button[data-artifact-opener="${CSS.escape(key)}"]:enabled`) : null;
      const target = button ?? element;
      if (target instanceof HTMLElement && target.isConnected) target.focus();
    },
  };
}

export function ArtifactWorkspace({ children }: { children: ReactNode }) {
  const aui = useAui();
  const router = useRouter();
  const chatId = useChatId();
  const chat = useRef<HTMLDivElement>(null);
  const focusAfterClose = useRef(false);
  const opener = useOpener();
  const context = useArtifact();
  const artifact = context?.artifact;
  const wide = useSyncExternalStore(subscribeWidth, isWideScreen, () => false);
  const close = context?.close;
  useEffect(() => {
    if (!artifact || !wide) return;
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) close?.();
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [artifact, wide, close]);

  function focusComposer() {
    chat.current?.querySelector<HTMLTextAreaElement>('[data-aui-composer-type="thread"] textarea[name="input"]')?.focus();
  }

  function fix(message: string) {
    aui.composer.setText(`Fix this artifact error:\n\n${message}`);
    if (wide) focusComposer();
    else {
      focusAfterClose.current = true;
      close?.();
    }
  }

  // A version on the open branch opens in place. Another branch's version reloads the chat on that branch.
  function selectVersion(version: ArtifactVersionSummary) {
    if (context?.hasLive(version.key)) context.open(version.key);
    else router.push(`/c/${chatId}?m=${encodeURIComponent(version.messageId)}&artifact=${encodeURIComponent(version.key)}`);
  }

  // The phone sheet keeps showing the last artifact while it plays its exit animation.
  const [lastShown, setLastShown] = useState(artifact);
  if (artifact && artifact !== lastShown) setLastShown(artifact);
  const shown = artifact ?? lastShown;
  const stored = shown ? context?.storedFor(shown.key) : undefined;
  const panel = shown ? (
    <FeatureBoundary
      chrome={<ArtifactHeader title="Artifact" onClose={() => close?.()} />}
      loading={
        <div className="flex h-full min-h-0 flex-col">
          <ArtifactHeader title="Artifact" onClose={() => close?.()} />
          <FeatureLoading />
        </div>
      }
    >
      <artifactPanel.Feature
        key={stored?.lineageId ?? shown.key}
        artifact={shown}
        stored={stored}
        onClose={() => close?.()}
        onFix={fix}
        onSelectVersion={selectVersion}
        onRenamed={(result) => context?.applyRename(result.lineageId, result.userTitle)}
      />
    </FeatureBoundary>
  ) : null;
  // Above the thread the line starts clear of the sidebar (--offset). In the panel it spans the panel.
  const stale = (className?: string) => context?.refreshFailed ? (
    <ErrorLine className={cn(ROW_RULE, className)} action={<Button onClick={() => context.refresh()}>Retry</Button>}>Could not refresh artifacts</ErrorLine>
  ) : null;
  return (
    <div className="flex h-full min-h-0 min-w-0">
      <div ref={chat} className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* With the panel closed the failure shows above the thread, since an edit in the thread started the refresh. */}
        {artifact ? null : stale("ps-[calc(var(--offset,0px)+1rem)]")}
        <div className="min-h-0 flex-1">{children}</div>
      </div>
      {artifact && wide ? (
        <aside aria-label="Artifact" className="flex h-full min-w-[380px] basis-[45%] shrink-0 flex-col border-l bg-background">
          {stale()}
          <div className="min-h-0 flex-1">{panel}</div>
        </aside>
      ) : null}
      {/* The panel owns its history entry (use-artifact), so this is the sheet's surface on a plain dialog root: a Sheet root would add a second entry.
          The sheet's own 80dvh cap is a class tailwind-merge does not know, so the 100dvh - 2rem cap needs `!` to replace it. */}
      <Dialog open={Boolean(artifact) && !wide} onOpenChange={(open) => { if (!open) close?.(); }}>
        {!wide && shown ? (
          <SheetContent onOpenAutoFocus={(event) => { opener.remember(); focusSelf(event); }} onEscapeKeyDown={(event) => { if (inRename(event)) event.preventDefault(); }} onCloseAutoFocus={(event) => {
            if (!focusAfterClose.current) {
              opener.restore(chat.current);
              return;
            }
            event.preventDefault();
            focusAfterClose.current = false;
            focusComposer();
          }} className="h-[calc(100dvh-2rem)] max-h-[calc(100dvh-2rem)]! [--panel-fade:var(--bg-raised)]">
            <SheetTitle className="sr-only">Artifact</SheetTitle>
            {stale()}
            <div className="min-h-0 flex-1">{panel}</div>
          </SheetContent>
        ) : null}
      </Dialog>
    </div>
  );
}
