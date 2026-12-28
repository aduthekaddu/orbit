"use client";

import { useCallback, useMemo, useState } from "react";
import { MarkdownTextPrimitive } from "@assistant-ui/react-markdown";
import { useAui, useAuiState } from "@assistant-ui/react";
import { textPartIndex } from "@/lib/chat-parts";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";
import { rehypeCodeBlocks } from "@/lib/markdown-code";
import { useChatHandle } from "./chat-handle";
import { CodeEditContext } from "./code-edit-context";
import { CodeHeader, SyntaxHighlighter } from "./code-block";
import { markdownElements, TableHost } from "./markdown-elements";
import { useSaveMessageText } from "./use-save-message";

export const components = { ...markdownElements, CodeHeader, SyntaxHighlighter };
const remarkPlugins = [remarkGfm];

const rehypePlugins = [rehypeCodeBlocks];

export function MarkdownText({ className, editable = false }: { className?: string; editable?: boolean }) {
  const aui = useAui();
  const chat = useChatHandle();
  const partText = useAuiState((s) => (s.part.type === "text" ? s.part.text : ""));
  const textOrdinal = useAuiState((s) => {
    const query = aui.part.query;
    if (s.part.type !== "text" || !query || !("index" in query) || typeof query.index !== "number") return undefined;
    return s.message.parts.slice(0, query.index).filter((part) => part.type === "text").length;
  });
  const messageId = useAuiState((s) => s.message.id);
  const running = useAuiState((s) => s.message.status?.type === "running");
  const [active, setActive] = useState<number | null>(null);
  const [wrapped, setWrapped] = useState<ReadonlySet<number>>(() => new Set());
  const toggleWrap = useCallback((index: number) => setWrapped((current) => {
    const next = new Set(current);
    if (!next.delete(index)) next.add(index);
    return next;
  }), []);
  const { save, saving, error } = useSaveMessageText();
  const tableHost = useMemo(() => ({ shared: false, streaming: running }), [running]);

  const codeEdit = useMemo(
    () => ({
      enabled: editable && Boolean(messageId) && !running,
      streaming: running,
      text: partText, textOrdinal, active, setActive, messageId, saving, error, wrapped, toggleWrap,
      save: (id: string, text: string) => {
        // Read at save time. Reading the live chat while rendering would render every reply again on each token.
        const sourceMessage = chat()?.messages.find((message) => message.id === messageId);
        const sourceIndex = sourceMessage && textOrdinal !== undefined ? textPartIndex(sourceMessage.parts, textOrdinal) : undefined;
        if (sourceIndex === undefined) return Promise.resolve(false);
        return save(id, text, sourceIndex);
      },
    }),
    [editable, messageId, running, partText, textOrdinal, active, save, saving, error, chat, wrapped, toggleWrap],
  );

  return (
    <CodeEditContext.Provider value={codeEdit}>
      <TableHost.Provider value={tableHost}>
        <MarkdownTextPrimitive
          remarkPlugins={remarkPlugins}
          rehypePlugins={rehypePlugins}
          components={components}
          className={cn("reply-prose font-reply", className)}
        />
      </TableHost.Provider>
    </CodeEditContext.Provider>
  );
}
