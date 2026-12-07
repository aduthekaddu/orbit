"use client";

import { useEffect, useState } from "react";
import type { ListedFile } from "@/lib/files/store";
import { useChatFilesStore } from "./chat-files";
import { DeleteFileDialog, FileListView, useFileList } from "./file-list";

/** The chat's sent files on every branch, newest first. Delete marks every chip of the file as deleted at once. */
export function ChatFilesPanel({ chatId, onNavigate }: { chatId: string; onNavigate: () => void }) {
  const files = useChatFilesStore();
  const query = { chat: chatId };
  const { list, load, showMore, drop } = useFileList();
  const [deleting, setDeleting] = useState<ListedFile | null>(null);
  useEffect(() => load({ chat: chatId }), [chatId, load]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 scrollbar-thin">
      <FileListView
        list={list}
        emptyText="No files"
        filtered={false}
        showChat={false}
        onRetry={() => load(query)}
        onShowMore={() => showMore(query)}
        onDelete={setDeleting}
        onNavigate={onNavigate}
      />
      <DeleteFileDialog
        file={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={(id) => {
          setDeleting(null);
          drop(id);
          files?.markDeleted(id);
        }}
      />
    </div>
  );
}
