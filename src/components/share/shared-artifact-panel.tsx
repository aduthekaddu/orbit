"use client";

import { useCallback, useEffect, useState } from "react";
import { XIcon } from "@phosphor-icons/react";
import type { ArtifactKind } from "@/lib/artifacts/detect";
import { cn } from "@/lib/utils";
import { ArtifactFrame } from "@/components/artifacts/artifact-frame";
import { PanelBar, TOUCH_ICON } from "@/components/artifacts/panel-chrome";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { ScrollFade } from "@/components/ui/scroll-fade";
import { useDesktop } from "@/components/use-desktop";

/** A preview runs artifacts locally, since no public frame exists before publishing. A published copy uses its frame URL. */
export type ArtifactFrames = "preview" | { token: string };

/** `index` is the artifact's place in `snapshot.artifacts`, which numbers the public frame. */
export type SharedArtifact = { key: string; index: number; title: string; kind: ArtifactKind; code: string };

/** Runs the reviewed block in the chat's sandboxed srcDoc, the way the public frame route builds it. */
function LocalFrame({ artifact, onError, onClose }: { artifact: SharedArtifact; onError: (message: string) => void; onClose: () => void }) {
  const [document, setDocument] = useState<string | null>(null);
  const { kind, code } = artifact;
  useEffect(() => {
    let active = true;
    async function prepare() {
      const { artifactDocument, artifactSource } = await import("@/lib/artifacts/document");
      let html: string;
      try {
        html = artifactDocument(kind, artifactSource(kind, code));
      } catch {
        html = artifactDocument("html", "<p>Artifact could not be rendered.</p>");
      }
      if (active) setDocument(html);
    }
    void prepare();
    return () => { active = false; };
  }, [kind, code]);
  if (document === null) return <span role="status" className="sr-only">Loading preview</span>;
  return <ArtifactFrame document={document} onError={onError} onClose={onClose} />;
}

function Frame({ artifact, frames, onClose }: { artifact: SharedArtifact; frames: ArtifactFrames; onClose: () => void }) {
  const [error, setError] = useState("");
  const onError = useCallback((message: string) => setError(message), []);
  return (
    <>
      <div className="min-h-0 flex-1">
        {frames === "preview"
          ? <LocalFrame artifact={artifact} onError={onError} onClose={onClose} />
          : <ArtifactFrame src={`/s/${frames.token}/frame/${artifact.index}`} onError={onError} onClose={onClose} />}
      </div>
      {error ? (
        <div role="alert" className="shrink-0 border-t text-sm text-destructive">
          <ScrollFade axis="y" fade="var(--bg-raised)" scrollerClassName="max-h-40 p-3">
            <pre className="whitespace-pre-wrap break-words">{error}</pre>
          </ScrollFade>
        </div>
      ) : null}
    </>
  );
}

export function SharedArtifactPanel({ artifact, frames, onClose, returnFocus }: {
  artifact: SharedArtifact | null;
  frames: ArtifactFrames;
  onClose: () => void;
  returnFocus: () => void;
}) {
  const desktop = useDesktop();
  return (
    <Dialog open={artifact !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      {artifact ? (
        <DialogContent
          showCloseButton={false}
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            returnFocus();
          }}
          className={cn(
            "top-0 flex h-dvh max-w-none translate-y-0 flex-col gap-0 rounded-none p-0 sm:max-w-none",
            desktop ? "right-0 left-auto w-[min(48rem,100vw)] translate-x-0 border-0 border-l" : "left-0 w-screen translate-x-0 border-0",
          )}
        >
          <PanelBar>
            <DialogTitle className="min-w-0 flex-1 truncate text-title font-title leading-5 text-foreground max-[720px]:px-1">{artifact.title}</DialogTitle>
            <Button data-autofocus variant="ghost" size="icon" aria-label="Close" onClick={onClose} className={cn("max-[720px]:size-10", TOUCH_ICON)}><XIcon weight="bold" className="size-4.5" /></Button>
          </PanelBar>
          <Frame key={artifact.index} artifact={artifact} frames={frames} onClose={onClose} />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
