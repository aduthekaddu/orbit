"use client";

import { useEffect, useRef, useState } from "react";
import type { FileList, ListedFile } from "@/lib/files/store";
import { Figure } from "@/components/figure";
import { Input } from "@/components/ui/input";
import { DeleteFileDialog, FileListView, firstFilePage, useFileList } from "./file-list";

const SEARCH_DELAY_MS = 150;

/** `/files`: the owner's sent files, newest first, with a literal name search and Show more. */
export function FileLibrary({ initial }: { initial: FileList }) {
  const { list, setList, load, showMore, drop } = useFileList(firstFilePage(initial));
  const [q, setQ] = useState("");
  const query = useRef("");
  const timer = useRef<number | undefined>(undefined);
  const [deleting, setDeleting] = useState<ListedFile | null>(null);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // A refresh sends a new first page, which replaces the list unless a search is open.
  useEffect(() => {
    if (query.current.trim() === "") setList(firstFilePage(initial));
  }, [initial, setList]);

  function search(next: string) {
    setQ(next);
    query.current = next;
    window.clearTimeout(timer.current);
    if (next.trim() === "") {
      load({});
      return;
    }
    // Loading from the first keystroke, so the old results never read as the answer to the new search.
    setList((current) => ({ status: "loading", previous: current.status === "done" ? current.items : current.status === "loading" ? current.previous : [] }));
    timer.current = window.setTimeout(() => load({ q: next }), SEARCH_DELAY_MS);
  }

  const filtered = q.trim() !== "";
  if (list.status === "done" && list.items.length === 0 && !filtered) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto pt-[8vh] scrollbar-thin">
        <h1 className="sr-only">Files</h1>
        <div className="w-40 animate-rise">
          <Figure name="stack" />
        </div>
        <p className="mt-6 text-sm text-muted-foreground">No files</p>
      </div>
    );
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
