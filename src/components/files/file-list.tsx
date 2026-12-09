"use client";

import { useReducer } from "react";
import Link from "next/link";
import { z } from "zod";
import { DownloadSimpleIcon, TrashIcon } from "@phosphor-icons/react";
import { Alert } from "@/components/page/failure";
import { RowControls, RowShell, RowText } from "@/components/page/row";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useShown } from "@/components/use-shown";
import { FILE_KINDS, fileUrl } from "@/lib/files/limits";
import type { FileList, ListedFile } from "@/lib/files/store";
import { formatSize } from "@/lib/file-chips";
import { requestJson, useLatestRequest } from "@/lib/request-json";
import { idleSubmit, submitTransition } from "@/lib/submit-state";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { chatLabel } from "@/components/chat/chat-row-menu";
import { cn } from "@/lib/utils";
import { formatDay, useInBrowser } from "@/components/browser-date";
import { useCursorList, type CursorList } from "@/components/use-cursor-list";
import { FileTile } from "./file-tile";

const listedFile = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(FILE_KINDS),
  mediaType: z.string(),
  size: z.number(),
  textChars: z.number().nullable(),
  createdAt: z.string(),
  chatId: z.string(),
  chatTitle: z.string(),
  messageId: z.string(),
}) satisfies z.ZodType<ListedFile>;

const fileListBody = z.object({ items: z.array(listedFile), nextCursor: z.string().nullable() }) satisfies z.ZodType<FileList>;

function listUrl(query: { q?: string; chat?: string }, cursor?: string) {
  const params = new URLSearchParams();
  const q = query.q?.trim();
  if (q) params.set("q", q);
  if (query.chat) params.set("chat", query.chat);
  if (cursor) params.set("cursor", cursor);
  const search = params.toString();
  return search ? `/api/files?${search}` : "/api/files";
}

function fileKey(file: ListedFile) {
  return file.id;
}

export function useFileList(initial?: FileList) {
  return useCursorList({ initial, url: listUrl, parse: fileListBody, keyOf: fileKey });
}

export function messageHref(file: Pick<ListedFile, "chatId" | "messageId">) {
  return `/c/${encodeURIComponent(file.chatId)}?m=${encodeURIComponent(file.messageId)}`;
}

const rowAction = "pointer-coarse:size-11";

/** A sent file: its name links to the message that first sent it. Download and Delete never hide behind hover. */
export function FileRow({ file, showChat, onDelete, onNavigate }: { file: ListedFile; showChat: boolean; onDelete: (file: ListedFile) => void; onNavigate?: () => void }) {
  const inBrowser = useInBrowser();
  return (
    <RowShell as="li" note hover data-file-row={file.id}>
      <div className="flex min-w-0 flex-[1_1_10rem] items-center gap-3">
        <FileTile kind={file.kind} src={file.kind === "image" ? `${fileUrl(file.id)}?preview=1` : null} className="size-8 rounded-md border-0 bg-fill-hover" />
        <RowText
          className="flex-1"
          title={<Link href={messageHref(file)} onClick={onNavigate} className="rounded-sm text-foreground underline-offset-2 hover:underline">{file.name}</Link>}
          note={
            <span className="flex min-w-0 flex-wrap gap-x-1 tabular-nums">
              <span className="shrink-0">{formatSize(file.size)}</span>
              {inBrowser ? <><span aria-hidden>·</span><span className="shrink-0">{formatDay(file.createdAt)}</span></> : null}
              {showChat ? <><span aria-hidden>·</span><span className="min-w-0 wrap-anywhere">{chatLabel(file.chatTitle)}</span></> : null}
            </span>
          }
        />
      </div>
      <RowControls className="gap-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <a href={fileUrl(file.id)} download={file.name} aria-label={`Download ${file.name}`} className={cn(buttonVariants({ variant: "ghost", size: "icon" }), rowAction)}>
              <DownloadSimpleIcon weight="bold" />
            </a>
          </TooltipTrigger>
          <TooltipContent>Download</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={`Delete ${file.name}`} onClick={() => onDelete(file)} className={rowAction}>
              <TrashIcon weight="bold" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Delete</TooltipContent>
        </Tooltip>
      </RowControls>
    </RowShell>
  );
}

export function FileListView({ list, emptyText, filtered, showChat, onRetry, onShowMore, onDelete, onNavigate }: {
  list: CursorList<ListedFile>;
  emptyText: string;
  filtered: boolean;
  showChat: boolean;
  onRetry: () => void;
  onShowMore: () => void;
  onDelete: (file: ListedFile) => void;
  onNavigate?: () => void;
}) {
  if (list.status === "failed") {
    return (
      <Alert text="Could not load files" onRetry={onRetry} className="mt-0 py-2" />
    );
  }
  const items = list.status === "done" || list.status === "revalidating" ? list.data.items : [];
  if (list.status !== "done" && items.length === 0) {
    return (
      <div aria-busy="true">
        <span role="status" className="sr-only">Loading files</span>
        {[0, 1, 2].map((index) => (
          <div key={index} data-set-row className="flex-nowrap justify-start gap-3">
            <Skeleton className="size-8 shrink-0" />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <Skeleton className="h-3.5 w-2/3" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          </div>
        ))}
      </div>
    );
  }
  if (list.status === "done" && items.length === 0) {
    return <p className="py-3 text-sm text-muted-foreground">{filtered ? "No matching files" : emptyText}</p>;
  }
  return (
    <>
      <ul aria-busy={list.status === "revalidating"} className={cn("transition-opacity duration-(--dur-2) ease-out", list.status === "revalidating" && "opacity-60")}>
        {items.map((file) => <FileRow key={file.id} file={file} showChat={showChat} onDelete={onDelete} onNavigate={onNavigate} />)}
      </ul>
      {list.status === "done" && list.data.more === "failed" ? (
        <Alert text="Could not load files" onRetry={onShowMore} className="mt-0 py-2" />
      ) : list.status === "done" && list.data.nextCursor !== null ? (
        <div className="py-2">
          <Button variant="ghost" disabled={list.data.more === "loading"} onClick={onShowMore} className="w-full pointer-coarse:h-11">Show more</Button>
        </div>
      ) : null}
    </>
  );
}

/** Delete names the file and the chat, since every branch that sent it loses it. */
export function DeleteFileDialog({ file, onClose, onDeleted }: { file: Pick<ListedFile, "id" | "name" | "chatTitle"> | null; onClose: () => void; onDeleted: (id: string) => void }) {
  const [state, dispatch] = useReducer(submitTransition, idleSubmit);
  const latest = useLatestRequest();
  const pending = state.status === "pending";
  // The content stays mounted while the dialog plays its exit: `open` alone drives the Dialog.
  const shown = useShown(file);
  function remove() {
    if (!file || pending) return;
    dispatch({ type: "submit" });
    void requestJson(fileUrl(file.id), { method: "DELETE", signal: latest() }, {
      parse: z.unknown(),
      onOk: () => {
        dispatch({ type: "succeed" });
        onDeleted(file.id);
      },
      // An answer of 404 means the file is already gone, which is what Delete asked for.
      onFailed: (failure) => {
        if (failure.kind === "http" && failure.status === 404) {
          dispatch({ type: "succeed" });
          onDeleted(file.id);
          return;
        }
        dispatch({ type: "fail", error: (failure.kind === "http" && failure.error) || "Could not delete." });
      },
    });
  }
  return (
    <Dialog open={file !== null} onOpenChange={(open) => { if (!open && !pending) { dispatch({ type: "edit" }); onClose(); } }}>
      {shown ? (
        <DialogContent variant="calm" onEscapeKeyDown={(event) => { if (pending) event.preventDefault(); }} onInteractOutside={(event) => { if (pending) event.preventDefault(); }}>
          <DialogHeader>
            <DialogTitle className="leading-snug break-words">Delete {shown.name}?</DialogTitle>
            <DialogDescription className="break-words">Every branch of {chatLabel(shown.chatTitle)} loses this file.</DialogDescription>
          </DialogHeader>
          {state.status === "failed" ? <Alert text={state.error} className="mt-0" /> : null}
          <DialogFooter>
            <Button data-autofocus onClick={() => { dispatch({ type: "edit" }); onClose(); }} disabled={pending} className="pointer-coarse:h-11">Cancel</Button>
            <Button variant="destructive" disabled={pending} onClick={remove} className="pointer-coarse:h-11">Delete</Button>
          </DialogFooter>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
