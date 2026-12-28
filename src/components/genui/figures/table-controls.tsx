"use client";

import { ArrowDownIcon, ArrowUpIcon, CheckIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { COPIED_MS, copyText } from "@/components/chat/use-copy";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  csvFileName,
  type CopyCsvState,
  type CsvResult,
  type DownloadCsvState,
  type TableCapabilities,
} from "@/lib/genui/table-data";
import { cn } from "@/lib/utils";

export function SortHeaderButton({
  active,
  direction,
  alignRight = false,
  onClick,
  className,
  children,
}: {
  active: boolean;
  direction?: "ascending" | "descending";
  alignRight?: boolean;
  onClick: () => void;
  className?: string;
  children: ReactNode;
}) {
  const Arrow = active && direction === "descending" ? ArrowDownIcon : ArrowUpIcon;
  return (
    <button
      type="button"
      className={cn(
        "-mx-1.5 inline-flex h-7 items-center gap-1 rounded-sm px-1.5 hover:bg-fill-hover hover:text-foreground pointer-coarse:h-10",
        alignRight && "flex-row-reverse",
        active && "text-foreground",
        className,
      )}
      onClick={onClick}
    >
      {children}
      <Arrow aria-hidden weight="bold" className={cn("size-3 shrink-0", active ? "opacity-100" : "opacity-0")} />
    </button>
  );
}

export function TableActions({
  capabilities,
  onExpand,
  getCsv,
  caption,
}: {
  capabilities: TableCapabilities;
  onExpand: () => void;
  getCsv: () => CsvResult;
  caption?: string | null;
}) {
  const [copyState, setCopyState] = useState<CopyCsvState>({ kind: "idle" });
  const [downloadState, setDownloadState] = useState<DownloadCsvState>({ kind: "idle" });
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const downloadTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => {
    clearTimeout(copyTimer.current);
    clearTimeout(downloadTimer.current);
  }, []);

  const showExpand = capabilities.expand.kind === "allowed";
  if (!showExpand && !capabilities.copyCsv && !capabilities.downloadCsv) return null;

  function scheduleCopyReset() {
    clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopyState({ kind: "idle" }), COPIED_MS);
  }

  function scheduleDownloadReset() {
    clearTimeout(downloadTimer.current);
    downloadTimer.current = setTimeout(() => setDownloadState({ kind: "idle" }), COPIED_MS);
  }

  function handleCopy() {
    const csv = getCsv();
    if (!csv.ok) {
      setCopyState({ kind: "failed" });
      scheduleCopyReset();
      return;
    }
    void copyText(typeof navigator === "undefined" ? undefined : navigator.clipboard, csv.text).then((ok) => {
      setCopyState({ kind: ok ? "copied" : "failed" });
      scheduleCopyReset();
    });
  }

  function handleDownload() {
    const csv = getCsv();
    if (!csv.ok) {
      setDownloadState({ kind: "failed" });
      scheduleDownloadReset();
      return;
    }
    try {
      const blob = new Blob([csv.text], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = csvFileName(caption);
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      setDownloadState({ kind: "downloaded" });
    } catch {
      setDownloadState({ kind: "failed" });
    }
    scheduleDownloadReset();
  }

  return (
    <div data-table-actions="" className="flex flex-wrap items-center justify-end gap-1 pb-1">
      {showExpand ? (
        <Button type="button" variant="ghost" size="xs" className="pointer-coarse:h-11" onClick={onExpand}>
          Expand
        </Button>
      ) : null}
      {capabilities.copyCsv ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="pointer-coarse:h-11"
          data-done={copyState.kind === "copied" ? "" : undefined}
          onClick={handleCopy}
        >
          {copyState.kind === "copied" ? (
            <>
              <CheckIcon weight="bold" aria-hidden className="size-3.5" />
              Copied
            </>
          ) : copyState.kind === "failed" ? (
            "Not copied"
          ) : (
            "Copy CSV"
          )}
        </Button>
      ) : null}
      {capabilities.downloadCsv ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="pointer-coarse:h-11"
          data-done={downloadState.kind === "downloaded" ? "" : undefined}
          onClick={handleDownload}
        >
          {downloadState.kind === "downloaded" ? (
            <>
              <CheckIcon weight="bold" aria-hidden className="size-3.5" />
              Downloaded
            </>
          ) : downloadState.kind === "failed" ? (
            "Not downloaded"
          ) : (
            "Download CSV"
          )}
        </Button>
      ) : null}
    </div>
  );
}

export function TableExpandDialog({
  open,
  onOpenChange,
  title,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden sm:max-w-[min(60rem,calc(100%-2rem))]"
        style={{ "--fig-table-fade": "var(--bg-raised)", "--table-fade": "var(--bg-raised)" } as CSSProperties}
      >
        <DialogTitle className="pr-8">{title}</DialogTitle>
        {open ? <div className="min-h-0 min-w-0 overflow-y-auto">{children}</div> : null}
      </DialogContent>
    </Dialog>
  );
}
