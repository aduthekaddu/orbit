"use client";

import { createContext, useContext, useRef, useState, useSyncExternalStore, type ClipboardEvent, type DragEvent, type ReactNode } from "react";
import { ComposerPrimitive, useAui, useAuiEvent, useAuiState } from "@assistant-ui/react";
import { ArrowClockwiseIcon, CaretDownIcon, PaperclipIcon, XIcon } from "@phosphor-icons/react";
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

const roundButton =
  "relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full border text-muted-foreground transition-colors duration-150 ease-orbit outline-none hover:border-border-strong hover:text-foreground focus-visible:ring-focus focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50";

/** The native file picker. Paste and drop reach the same adapter. */
export function AttachButton({ files, disabled = false, className }: { files: ComposerFiles; disabled?: boolean; className?: string }) {
  const input = useRef<HTMLInputElement>(null);
  if (!files.enabled) return null;
  return (
    <>
      <button type="button" aria-label="Attach files" disabled={disabled} onClick={() => input.current?.click()} className={cn(roundButton, className)}>
        <PaperclipIcon weight="regular" className="size-4" />
      </button>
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
    <div aria-hidden className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-[inherit] border-2 border-dashed border-ring bg-popover/90 text-sm text-foreground">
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

/** The chips above the input. On a phone more than two fold behind a count that also says how many failed. */
export function DraftAttachments({ files }: { files: ComposerFiles }) {
  const desktop = useDesktop();
  const [expanded, setExpanded] = useState(false);
  const { chips, caps, problem } = files;
  if (chips.length === 0 && !problem) return null;
  const allowances = chipAllowances(chips);
  const foldable = !desktop && chips.length > 2;
  const failed = blockedCount(chips, caps);
  const shown = !foldable || expanded;
  return (
    <div className="flex flex-col gap-2 px-2.5 pt-2.5">
      {problem ? <p role="alert" className="px-1 text-meta text-destructive">{problem}</p> : null}
      {foldable ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className={cn("flex min-h-touch items-center gap-1.5 self-start rounded-md px-2 text-meta outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50", failed > 0 ? "text-destructive" : "text-muted-foreground")}
        >
          <span aria-live="polite" className="tabular-nums">{chips.length} files{failed > 0 ? `, ${failed} failed` : ""}</span>
          <CaretDownIcon weight="regular" className={cn("size-3.5 transition-transform duration-150 ease-orbit", expanded && "rotate-180")} />
        </button>
      ) : null}
      {shown && chips.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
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

const iconButton =
  "flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 ease-orbit outline-none hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:size-11 [&_svg]:size-3.5";

function ChipMeta({ chip, block, allowance }: { chip: DraftChip; block: ChipBlock | null; allowance: { included: number; total: number } | null }) {
  const openPicker = useOpenModelPicker();
  if (block?.type === "busy") return <span className="text-muted-foreground">Uploading</span>;
  if (block?.type === "failed") return <span role="alert" className="text-destructive">{block.message}</span>;
  if (block?.type === "legacy") return <span role="alert" className="text-destructive">Older attachment</span>;
  if (block?.type === "gone") return <span role="alert" className="text-destructive">{block.state === "deleted" ? "File deleted" : "File missing"}</span>;
  if (block?.type === "capability") {
    return (
      <span role="alert" className="text-destructive">
        {CAPABILITY_COPY[block.kind][block.supported === false ? "false" : "null"]}
        {openPicker ? (
          <>
            {" · "}
            <button type="button" onClick={openPicker} className="cursor-pointer rounded-sm text-foreground underline decoration-sun underline-offset-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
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
    <span className="tabular-nums text-muted-foreground">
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
    <li className="relative flex w-64 max-w-full min-w-0 items-center gap-2.5 rounded-xl border bg-surface-sunken py-1.5 pr-1 pl-1.5">
      <FileTile kind={chip.kind} src={preview} muted={block !== null && block.type !== "busy" && block.type !== "capability"} />
      <div className="flex min-w-0 flex-1 flex-col text-meta">
        <span className="line-clamp-2 break-all text-foreground">{chip.name}</span>
        <ChipMeta chip={chip} block={block} allowance={allowance} />
      </div>
      {block?.type === "failed" && block.retry && adapter ? (
        <button type="button" aria-label={`Retry ${chip.name}`} onClick={() => adapter.retry(chip.id)} className={iconButton}>
          <ArrowClockwiseIcon weight="regular" />
        </button>
      ) : null}
      <button type="button" aria-label={`Remove ${chip.name}`} onClick={() => void aui.attachment.remove()} className={iconButton}>
        <XIcon weight="regular" />
      </button>
      {block?.type === "busy" ? <span aria-hidden className="shimmer absolute inset-x-3 bottom-0 h-0.5 rounded-full" /> : null}
    </li>
  );
}
