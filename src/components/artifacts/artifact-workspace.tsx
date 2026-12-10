"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { XIcon } from "@phosphor-icons/react";
import { useAui } from "@assistant-ui/react";
import type { ArtifactVersionSummary } from "@/lib/artifacts/store";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useChatId } from "@/components/chat/chat-id";
import { FeatureBoundary, FeatureLoading, lazyFeature } from "@/components/lazy-feature";
import { useArtifact, WIDE_SCREEN } from "./use-artifact";

// The panel's preview, code, versions and diff load the first time an artifact opens in a chat.
const artifactPanel = lazyFeature(() => import("./artifact-panel").then((module) => module.ArtifactPanel));
export const preloadArtifactPanel = artifactPanel.preload;

/** The panel's header before the panel's code arrives, so a reader can leave however slow the download is. */
function ArtifactHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="flex shrink-0 items-center gap-1 border-b p-2">
      <h2 className="min-w-0 flex-1 truncate pl-1 text-sm font-medium">{title}</h2>
      <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose} className="pointer-coarse:size-11"><XIcon /></Button>
    </div>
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

/** The phone dialog takes focus itself on open. Focusing its first button, Rename, would open that tooltip over the tabs. */
function focusSelf(event: Event) {
  event.preventDefault();
  (event.currentTarget as HTMLElement).focus();
}

export function ArtifactWorkspace({ children }: { children: ReactNode }) {
  const aui = useAui();
  const router = useRouter();
  const chatId = useChatId();
  const chat = useRef<HTMLDivElement>(null);
  const focusAfterClose = useRef(false);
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

  // The phone dialog keeps showing the last artifact while it plays its exit animation.
  const [lastShown, setLastShown] = useState(artifact);
  if (artifact && artifact !== lastShown) setLastShown(artifact);
  const shown = artifact ?? lastShown;
  const stored = shown ? context?.storedFor(shown.key) : undefined;
  const panel = shown ? (
    <FeatureBoundary
      chrome={<ArtifactHeader title="Artifact" onClose={() => close?.()} />}
      loading={
        <div className="flex h-full min-h-0 flex-col bg-card">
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
  const stale = context?.refreshFailed ? (
    <div role="alert" className="flex shrink-0 items-center gap-3 border-b bg-card py-2 ps-[calc(var(--offset,0px)+0.75rem)] pe-3 text-sm text-destructive">
      <span className="min-w-0 flex-1">Could not refresh artifacts</span>
      <Button variant="outline" size="sm" onClick={() => context.refresh()} className="pointer-coarse:h-11">Retry</Button>
    </div>
  ) : null;
  return (
    <div className="flex h-full min-h-0 min-w-0">
      <div ref={chat} className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* With the panel closed the failure shows above the thread, since an edit in the thread started the refresh. */}
        {artifact ? null : stale}
        <div className="min-h-0 flex-1">{children}</div>
      </div>
      {artifact && wide ? (
        <aside aria-label="Artifact" className="flex h-full min-w-[380px] basis-[45%] shrink-0 flex-col border-l">
          {stale}
          <div className="min-h-0 flex-1">{panel}</div>
        </aside>
      ) : null}
      <Dialog open={Boolean(artifact) && !wide} onOpenChange={(open) => { if (!open) close?.(); }}>
        {!wide && shown ? (
          <DialogContent showCloseButton={false} aria-describedby={undefined} onOpenAutoFocus={focusSelf} onEscapeKeyDown={(event) => { if (inRename(event)) event.preventDefault(); }} onCloseAutoFocus={(event) => {
            if (!focusAfterClose.current) return;
            event.preventDefault();
            focusAfterClose.current = false;
            focusComposer();
          }} className="inset-0 top-0 left-0 flex h-dvh w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-0 p-0 sm:max-w-none">
            <DialogTitle className="sr-only">Artifact</DialogTitle>
            {stale}
            <div className="min-h-0 flex-1">{panel}</div>
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}
