"use client";

import { useEffect, useRef, useState } from "react";
import type { FileList, ListedFile } from "@/lib/files/store";
import { PageFrame } from "@/components/page/page-frame";
import { Section } from "@/components/page/section";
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
    return (
      <PageFrame title="Files">
        <p className="mt-3 text-sm text-muted-foreground">No files</p>
      </PageFrame>
    );
  }
  return (
    <PageFrame title="Files">
      <Section>
        <Input type="search" aria-label="Search files" placeholder="Search" value={q} onChange={(event) => search(event.target.value)} className="mb-1" />
        <FileListView
          list={list}
          emptyText="No files"
          filtered={filtered}
          showChat
          onRetry={() => load(filtered ? { q } : {})}
          onShowMore={() => showMore(filtered ? { q } : {})}
          onDelete={setDeleting}
        />
      </Section>
      <DeleteFileDialog
        file={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={(id) => {
          setDeleting(null);
          drop(id);
        }}
      />
    </PageFrame>
  );
}
