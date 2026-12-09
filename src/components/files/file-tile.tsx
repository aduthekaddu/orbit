"use client";

import { useEffect, useState } from "react";
import { FilePdfIcon, FileTextIcon, ImageIcon } from "@phosphor-icons/react";
import type { FileKind } from "@/lib/files/limits";
import { cn } from "@/lib/utils";

export const KIND_ICON = { image: ImageIcon, pdf: FilePdfIcon, text: FileTextIcon } satisfies Record<FileKind, unknown>;

/** A 36px tile: the image itself when there is a source for it, else the kind's icon. */
export function FileTile({ kind, src, muted = false, className }: { kind: FileKind; src?: string | null; muted?: boolean; className?: string }) {
  const Icon = KIND_ICON[kind];
  // A preview that fails to load, such as a file deleted in another tab, falls back to the icon.
  const [broken, setBroken] = useState<string | null>(null);
  const shown = src && broken !== src ? src : null;
  return (
    <span aria-hidden className={cn("flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-card text-muted-foreground", muted && "opacity-60", className)}>
      {shown ? (
        <img src={shown} alt="" className="size-full object-cover" onError={() => setBroken(shown)} />
      ) : (
        <Icon weight="light" className="size-[18px]" />
      )}
    </span>
  );
}

/** An object URL for a local file, revoked when the chip unmounts or the file changes. */
export function useObjectUrl(file: File | undefined | null) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) return;
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => {
      URL.revokeObjectURL(next);
      setUrl(null);
    };
  }, [file]);
  return url;
}
