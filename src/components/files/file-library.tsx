"use client";

import { useEffect, useRef, useState } from "react";
import type { FileList, ListedFile } from "@/lib/files/store";
import { EmptyPage } from "@/components/empty-page";
import { Input } from "@/components/ui/input";
import { DeleteFileDialog, FileListView, useFileList } from "./file-list";

/** `/files`: the owner's sent files, newest first, with a literal name search and Show more. */
export function FileLibrary({ initial }: { initial: FileList }) {
  const { list, replacePage, load, showMore, drop } = useFileList(initial);
  const [q, setQ] = useState("");
  const query = useRef("");
  const [deleting, setDeleting] = useState<ListedFile | null>(null);
  // A refresh sends a new first page, which replaces the list unless a search is open.
  useEffect(() => {
    if (query.current.trim() === "") replacePage(initial, { cancel: false });
  }, [initial, replacePage]);

  function search(next: string) {
    setQ(next);
    query.current = next;
    load({ q: next }, { rows: "clear", delay: next.trim() === "" ? undefined : "search" });
  }

  const filtered = q.trim() !== "";
  if (list.status === "done" && list.data.items.length === 0 && !filtered) {
    return <EmptyPage figure="stack" title="Files" label="No files" />;
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
      <div className="mx-auto flex w-full max-w-page flex-col gap-4 px-4 pt-6 pb-10 sm:px-6 sm:pt-10">
        <h1 className="text-xl font-semibold tracking-tight max-md:hidden">Files</h1>
        <Input type="search" aria-label="Search files" placeholder="Search" value={q} onChange={(event) => search(event.target.value)} />
        <div className="-mx-2">
          <FileListView
            list={list}
            emptyText="No files"
            filtered={filtered}
            showChat
            onRetry={() => load(filtered ? { q } : {})}
            onShowMore={() => showMore(filtered ? { q } : {})}
            onDelete={setDeleting}
          />
        </div>
      </div>
      <DeleteFileDialog
        file={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={(id) => {
          setDeleting(null);
          drop(id);
        }}
      />
    </div>
  );
}
