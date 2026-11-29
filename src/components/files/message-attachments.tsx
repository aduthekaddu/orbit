"use client";

import { useAuiState } from "@assistant-ui/react";
import { DownloadSimpleIcon } from "@phosphor-icons/react";
import { fileUrl } from "@/lib/files/limits";
import { attachmentFileId, formatSize, kindOfMediaType, type ComposerAttachment, type KnownFile } from "@/lib/file-chips";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useKnownFile } from "./chat-files";
import { FileTile } from "./file-tile";

/** What a sent chip shows: a file this chat stores, one deleted or missing since, or an older attachment with no reference. */
export type SentFileView =
  | { state: "sent"; id: string; name: string; kind: KnownFile["kind"]; size: number | null }
  | { state: "deleted" | "missing"; id: string; name: string; kind: KnownFile["kind"] }
  | { state: "legacy"; name: string; kind: KnownFile["kind"] };

export function sentFileView(attachment: ComposerAttachment, known: KnownFile | undefined): SentFileView {
  const id = attachmentFileId(attachment);
  const kind = known?.kind ?? kindOfMediaType(attachment.content?.[0]?.mimeType ?? attachment.contentType);
  const name = known?.name ?? attachment.name;
  if (!id) return { state: "legacy", name, kind };
  if (known && known.state !== "sent") return { state: known.state, id, name, kind };
  return { state: "sent", id, name, kind, size: known?.size ?? null };
}

const STATE_LABEL = { deleted: "File deleted", missing: "File missing", legacy: "Older attachment" } as const;

const action = "text-muted-foreground hover:text-foreground pointer-coarse:size-11";

/** One sent file. Only a raster image the server sniffed has a preview; every stored file downloads with its full bytes. */
export function SentFileChip({ view }: { view: SentFileView }) {
  const sent = view.state === "sent" ? view : null;
  const preview = sent?.kind === "image" ? `${fileUrl(sent.id)}?preview=1` : null;
  const download = sent ? (
    <a href={fileUrl(sent.id)} download={sent.name} aria-label={`Download ${sent.name}`} className={cn(buttonVariants({ variant: "ghost", size: "icon-xs" }), action)}>
      <DownloadSimpleIcon weight="regular" />
    </a>
  ) : null;
  return (
    <li className="flex w-56 max-w-full min-w-0 items-center gap-2.5 rounded-xl border bg-surface-raised py-1.5 pr-1 pl-1.5">
      {sent && preview ? (
        <Dialog>
          <DialogTrigger aria-label={`Preview ${view.name}`} className="shrink-0 cursor-zoom-in rounded-lg outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
            <FileTile kind="image" src={preview} />
          </DialogTrigger>
          <DialogContent aria-describedby={undefined} className="flex max-h-[calc(100dvh-2rem)] flex-col gap-3 p-3 sm:max-w-3xl">
            <DialogTitle className="min-w-0 pr-8 text-sm leading-snug font-medium break-words">{view.name}</DialogTitle>
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-lg bg-canvas">
              <img src={preview} alt={view.name} className="max-h-[70dvh] max-w-full object-contain" />
            </div>
            <div className="flex justify-end gap-2">
              <DialogClose asChild>
                <Button data-autofocus variant="ghost" size="sm" className="pointer-coarse:h-11">Close</Button>
              </DialogClose>
              <a href={fileUrl(sent.id)} download={sent.name} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "pointer-coarse:h-11")}>
                <DownloadSimpleIcon weight="regular" />
                Download
              </a>
            </div>
          </DialogContent>
        </Dialog>
      ) : (
        <FileTile kind={view.kind} muted={view.state !== "sent"} />
      )}
      <div className="flex min-w-0 flex-1 flex-col text-meta">
        <span className={cn("line-clamp-2 break-all", view.state === "sent" ? "text-foreground" : "text-muted-foreground")}>{view.name}</span>
        <span className="tabular-nums text-muted-foreground">
          {view.state === "sent" ? (view.size === null ? null : formatSize(view.size)) : STATE_LABEL[view.state]}
        </span>
      </div>
      {download}
    </li>
  );
}

function SentAttachment({ attachment }: { attachment: ComposerAttachment }) {
  const known = useKnownFile(attachmentFileId(attachment));
  return <SentFileChip view={sentFileView(attachment, known)} />;
}

/** The files of a sent user message, outside the folded text, so a file-only prompt still shows what it sent. */
export function MessageAttachments() {
  const attachments = useAuiState((state) => state.message.attachments) as readonly ComposerAttachment[] | undefined;
  if (!attachments || attachments.length === 0) return null;
  return (
    <ul aria-label="Files" className="flex max-w-[min(85%,calc(100%-4rem))] flex-wrap justify-end gap-2 pointer-coarse:max-w-[85%]">
      {attachments.map((attachment, index) => (
        <SentAttachment key={attachmentFileId(attachment) ?? `older-${index}`} attachment={attachment} />
      ))}
    </ul>
  );
}
