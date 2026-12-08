"use client";

import { useAuiState } from "@assistant-ui/react";
import { DownloadSimpleIcon } from "@phosphor-icons/react";
import { fileUrl } from "@/lib/files/limits";
import { attachmentFileId, formatSize, kindOfMediaType, type ComposerAttachment, type KnownFile } from "@/lib/file-chips";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useKnownFile } from "./chat-files";
import { KIND_ICON } from "./file-tile";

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

// A sent file (proto/core/css/message.css .bubble-file): a 24px badge, the name in ink and the size in tertiary ink on
// one line, on the page color with a hairline ring.
const chip = "flex w-fit max-w-full min-w-0 items-center gap-2 rounded-md bg-background py-[0.3125rem] pr-1 pl-1.5 text-meta inset-ring inset-ring-line";
const badge = "flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-sm bg-fill-selected text-muted-foreground";
const action = "size-6 rounded-sm text-muted-foreground hover:text-foreground";

function Badge({ view, src }: { view: SentFileView; src?: string | null }) {
  const Icon = KIND_ICON[view.kind];
  return (
    <span aria-hidden className={cn(badge, view.state !== "sent" && "opacity-60")}>
      {src ? <img src={src} alt="" className="size-full object-cover" /> : <Icon weight="bold" className="size-3.5" />}
    </span>
  );
}

/** One sent file. Only a raster image the server sniffed has a preview; every stored file downloads with its full bytes. */
export function SentFileChip({ view }: { view: SentFileView }) {
  const sent = view.state === "sent" ? view : null;
  const preview = sent?.kind === "image" ? `${fileUrl(sent.id)}?preview=1` : null;
  const download = sent ? (
    <a href={fileUrl(sent.id)} download={sent.name} aria-label={`Download ${sent.name}`} className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), action)}>
      <DownloadSimpleIcon weight="bold" className="size-3.5" />
    </a>
  ) : (
    <span aria-hidden className="w-1.5 shrink-0" />
  );
  const meta = view.state === "sent" ? (view.size === null ? null : formatSize(view.size)) : STATE_LABEL[view.state];
  return (
    <li className={chip}>
      {sent && preview ? (
        <Dialog>
          <DialogTrigger aria-label={`Preview ${view.name}`} className="shrink-0 cursor-zoom-in rounded-sm">
            <Badge view={view} src={preview} />
          </DialogTrigger>
          <DialogContent aria-describedby={undefined} className="flex max-h-[calc(100dvh-2rem)] flex-col gap-3 p-3 sm:max-w-3xl">
            <DialogTitle className="min-w-0 pr-8 text-sm leading-snug font-medium break-words">{view.name}</DialogTitle>
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-lg bg-sunken">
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
        <Badge view={view} />
      )}
      <span className="flex min-w-0 items-baseline gap-1">
        <span className={cn("min-w-0 truncate font-label", view.state === "sent" ? "text-foreground" : "text-muted-foreground")}>{view.name}</span>
        {meta ? <span className="shrink-0 whitespace-nowrap tabular-nums text-tertiary">{meta}</span> : null}
      </span>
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
    <ul aria-label="Files" className="flex max-w-[min(85%,calc(100%-4rem))] flex-wrap justify-end gap-1.5 pointer-coarse:max-w-[85%]">
      {attachments.map((attachment, index) => (
        <SentAttachment key={attachmentFileId(attachment) ?? `older-${index}`} attachment={attachment} />
      ))}
    </ul>
  );
}
