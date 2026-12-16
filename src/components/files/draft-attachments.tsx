"use client";

import { createContext, useContext, useRef, useState, useSyncExternalStore, type ClipboardEvent, type DragEvent, type ReactNode } from "react";
import { ComposerPrimitive, useAui, useAuiEvent, useAuiState } from "@assistant-ui/react";
import { ArrowClockwiseIcon, CaretDownIcon, PaperclipIcon, WarningCircleIcon, WarningIcon, XIcon } from "@phosphor-icons/react";
import { ATTACH_ACCEPT, FILE_LIMITS, fileUrl } from "@/lib/files/limits";
import {
  attachable,
  CAPABILITY_COPY,
  chipAllowances,
  chipBlock,
  composerReadiness,
  draftChip,
  formatCount,
  formatSize,
  TOO_MANY_FILES,
  type ChipBlock,
  type ComposerAttachment,
  type DraftChip,
} from "@/lib/file-chips";
import { useDesktop } from "@/components/use-desktop";
import { useChoiceCaps, useOpenModelPicker } from "@/components/chat/model-picker";
import { buttonVariants } from "@/components/ui/button";
import { WordTip } from "@/components/chat/icon-action";
import { cn } from "@/lib/utils";
import { FileTile, useObjectUrl } from "./file-tile";
import type { UploadAdapter } from "./upload-adapter";
import { useKnownFiles } from "./chat-files";

const UploadsContext = createContext<UploadAdapter | null>(null);

export function UploadsProvider({ adapter, children }: { adapter: UploadAdapter; children: ReactNode }) {
  return <UploadsContext.Provider value={adapter}>{children}</UploadsContext.Provider>;
}

/** The attachment adapter of the chat that holds this composer, or null outside one. */
export function useUploadAdapter() {
  return useContext(UploadsContext);
}

const noSubscribe = () => () => {};
const zero = () => 0;

function hasFiles(event: DragEvent) {
  return event.dataTransfer.types.includes("Files");
}

/**
 * The files of the composer in scope: the thread composer or an inline edit. Each composer gates its own sends, so a
 * failed upload in a draft never blocks an edit, Stop, or a reconnect.
 */
export function useComposerFiles() {
  const aui = useAui();
  const adapter = useContext(UploadsContext);
  useSyncExternalStore(adapter?.subscribe ?? noSubscribe, adapter?.version ?? zero, zero);
  const files = useKnownFiles();
  const caps = useChoiceCaps();
  const attachments = useAuiState((state) => state.composer.attachments) as readonly ComposerAttachment[];
  const [refusal, setRefusal] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const chips = attachments.map((attachment) => draftChip(attachment, adapter?.chip(attachment.id), files));
  const readiness = composerReadiness(chips, caps);
  // A refused file belongs to the draft that tried to add it, so the reason goes once that draft is sent.
  useAuiEvent("composer.send", () => setRefusal(null));

  function addFiles(list: readonly File[]) {
    if (!adapter || list.length === 0) return;
    let room = FILE_LIMITS.filesPerMessage - aui.composer.getState().attachments.length;
    let next: string | null = null;
    for (const file of list) {
      if (!attachable(file)) {
        next = `Can't attach ${file.name || "this file"}`;
        continue;
      }
      if (room <= 0) {
        next = TOO_MANY_FILES;
        continue;
      }
      room--;
      // A failure shows on the chip, which the adapter adds before it uploads.
      aui.composer.addAttachment(file).catch(() => {});
    }
    setRefusal(next);
  }

  return {
    enabled: adapter !== null,
    chips,
    caps,
    ready: readiness.ready,
    problem: readiness.problem ?? refusal,
    addFiles,
    dragging,
    onPaste(event: ClipboardEvent) {
      const pasted = [...event.clipboardData.files];
      if (pasted.length === 0 || !adapter) return;
      if (!event.clipboardData.getData("text/plain")) event.preventDefault();
      addFiles(pasted);
    },
    dropHandlers: {
      onDragEnter(event: DragEvent) {
        if (!adapter || !hasFiles(event)) return;
        event.preventDefault();
        setDragging(true);
      },
      onDragOver(event: DragEvent) {
        if (!adapter || !hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      },
      onDragLeave(event: DragEvent) {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        setDragging(false);
      },
      onDrop(event: DragEvent) {
        setDragging(false);
        if (!adapter || !hasFiles(event)) return;
        event.preventDefault();
        addFiles([...event.dataTransfer.files]);
      },
    },
    /** A removal the server could not confirm. Only the thread composer shows it. */
    notice: adapter?.notice() ?? null,
  };
}

export type ComposerFiles = ReturnType<typeof useComposerFiles>;

// The ghost button's look at the composer's size (proto/core/css/composer.css .cmp-btn): 32px, 40px on touch, an icon
// and a word that gives way to the icon alone under 500px of composer.
export const composerButtonClass = cn(
  buttonVariants({ variant: "ghost" }),
  "cmp-btn h-[var(--cmp-ctl,2rem)] gap-1.5 pr-2.5 pl-2 font-ui [&_svg]:size-4 @max-[31.25rem]/composer:w-[var(--cmp-ctl,2rem)] @max-[31.25rem]/composer:px-0",
);

/** The native file picker. Paste and drop reach the same adapter. */
export function AttachButton({ files, disabled = false }: { files: ComposerFiles; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  if (!files.enabled) return null;
  return (
    <>
      <WordTip label="Attach files">
        <button type="button" aria-label="Attach files" disabled={disabled} onClick={() => input.current?.click()} className={composerButtonClass}>
          <PaperclipIcon weight="bold" aria-hidden />
          <span className="cmp-word">Attach</span>
        </button>
      </WordTip>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        tabIndex={-1}
        accept={ATTACH_ACCEPT}
        onChange={(event) => {
          const picked = [...(event.target.files ?? [])];
          event.target.value = "";
          files.addFiles(picked);
        }}
      />
    </>
  );
}

/** Shown over the composer while files are dragged over it. */
export function DropTarget({ files }: { files: ComposerFiles }) {
  if (!files.dragging) return null;
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-[inherit] border border-dashed border-border-strong bg-card/90 text-sm text-foreground">
      Drop files
    </div>
  );
}

function blockedCount(chips: readonly DraftChip[], caps: ComposerFiles["caps"]) {
  return chips.filter((chip) => {
    const block = chipBlock(chip, caps);
    return block !== null && block.type !== "busy";
  }).length;
}

export function DraftAttachments({ files }: { files: ComposerFiles }) {
  return (
    <>
      <div role="status" aria-atomic="false" className="sr-only">
        {files.chips.map((chip) => {
          if (chip.source !== "upload") return null;
          const { status } = chip.state;
          if (status !== "uploading" && status !== "ready") return null;
          return <div key={chip.id}>{`${status === "ready" ? "Uploaded" : "Uploading"} ${chip.name}`}</div>;
        })}
      </div>
      <AttachmentList files={files} />
    </>
  );
}

/** The chips above the input. On a phone more than two fold behind a count that also says how many failed. */
function AttachmentList({ files }: { files: ComposerFiles }) {
  const desktop = useDesktop();
  const [expanded, setExpanded] = useState(false);
  const { chips, caps } = files;
  if (chips.length === 0) return null;
  const allowances = chipAllowances(chips);
  const foldable = !desktop && chips.length > 2;
  const failed = blockedCount(chips, caps);
  const shown = !foldable || expanded;
  return (
    <div className="cmp-files-box">
      {foldable ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          // The words stay, so a narrow composer does not shrink this button to the icon-only square of its neighbors.
          className={cn(composerButtonClass, "h-auto min-h-touch w-auto px-2 text-meta @max-[31.25rem]/composer:w-auto @max-[31.25rem]/composer:px-2", failed > 0 ? "text-destructive" : "text-muted-foreground")}
        >
          <span aria-live="polite" className="tabular-nums">{chips.length} files{failed > 0 ? `, ${failed} failed` : ""}</span>
          <CaretDownIcon weight="bold" className={cn("size-3.5 transition-transform duration-(--dur-2) ease-out", expanded && "rotate-180")} />
        </button>
      ) : null}
      {shown ? (
        <ul className="cmp-files">
          <ComposerPrimitive.Attachments>
            {({ attachment }) => {
              const index = chips.findIndex((chip) => chip.id === attachment.id);
              const chip = chips[index];
              return chip ? <DraftChipRow chip={chip} block={chipBlock(chip, caps)} allowance={allowances[index] ?? null} file={attachment.file} /> : null;
            }}
          </ComposerPrimitive.Attachments>
        </ul>
      ) : null}
    </div>
  );
}

function ChipMeta({ chip, block, allowance }: { chip: DraftChip; block: ChipBlock | null; allowance: { included: number; total: number } | null }) {
  const openPicker = useOpenModelPicker();
  if (block?.type === "busy") return <span className="file-meta">Uploading</span>;
  if (block?.type === "failed") return <span role="alert" className="file-meta">{block.message}</span>;
  if (block?.type === "legacy") return <span role="alert" className="file-meta">Older attachment</span>;
  if (block?.type === "gone") return <span role="alert" className="file-meta">{block.state === "deleted" ? "File deleted" : "File missing"}</span>;
  if (block?.type === "capability") {
    return (
      <span role="alert" className="file-meta">
        {CAPABILITY_COPY[block.kind][block.supported === false ? "false" : "null"]}
        {openPicker ? (
          <>
            {" · "}
            <button type="button" onClick={openPicker} className="cursor-pointer rounded-sm text-foreground underline decoration-(--accent-soft) underline-offset-2">
              Choose model
            </button>
          </>
        ) : null}
      </span>
    );
  }
  const size = chip.source === "upload" && chip.state.status === "ready" ? chip.state.receipt.size : chip.source === "kept" ? chip.known?.size ?? null : null;
  const partial = allowance && allowance.included < allowance.total;
  return (
    <span className="file-meta">
      {partial ? `${formatCount(allowance.included)} of ${formatCount(allowance.total)} characters` : size !== null ? formatSize(size) : null}
    </span>
  );
}

function DraftChipRow({ chip, block, allowance, file }: { chip: DraftChip; block: ChipBlock | null; allowance: { included: number; total: number } | null; file: File | undefined }) {
  const aui = useAui();
  const adapter = useContext(UploadsContext);
  const local = useObjectUrl(chip.source === "upload" && chip.kind === "image" ? file : null);
  const preview = chip.source === "kept" && chip.kind === "image" && chip.known?.state === "sent" ? `${fileUrl(chip.fileId)}?preview=1` : local;
  return (
    <li className="file-chip">
      <FileTile kind={chip.kind} src={preview} muted={block !== null && block.type !== "busy" && block.type !== "capability"} className="size-7 rounded-md border-0 bg-fill-selected text-muted-foreground [&_svg]:size-4" />
      <div className="file-text">
        <span className="file-name">{chip.name}</span>
        <ChipMeta chip={chip} block={block} allowance={allowance} />
      </div>
      {block?.type === "failed" && block.retry && adapter ? (
        <button type="button" aria-label={`Retry ${chip.name}`} onClick={() => adapter.retry(chip.id)} className="chip-x">
          <ArrowClockwiseIcon weight="bold" />
        </button>
      ) : null}
      <button type="button" aria-label={`Remove ${chip.name}`} onClick={() => void aui.attachment.remove()} className="chip-x">
        <XIcon weight="bold" />
      </button>
      {block?.type === "busy" ? <span aria-hidden className="shimmer absolute inset-x-3 bottom-0 h-0.5 rounded-full" /> : null}
    </li>
  );
}

/** One line above the bottom row: a refused send's reason (a warning), a file's or a Stop's failure (an error). */
export function ComposerNotice({ kind, children }: { kind: "warning" | "error"; children: ReactNode }) {
  const Icon = kind === "warning" ? WarningIcon : WarningCircleIcon;
  return (
    <p role="alert" data-kind={kind} className="cmp-warn">
      <Icon weight="bold" aria-hidden />
      <span className="min-w-0">{children}</span>
    </p>
  );
}
