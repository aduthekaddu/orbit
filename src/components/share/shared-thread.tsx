"use client";

import { useMemo, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Element, ElementContent } from "hast";
import { PaperclipIcon } from "@phosphor-icons/react";
import { artifactKey } from "@/lib/artifacts/detect";
import { extractArtifactBlocks } from "@/lib/artifacts/extract";
import { rehypeCodeBlocks } from "@/lib/markdown-code";
import type { ShareMessage, SharePart, ShareSnapshot } from "@/lib/share/contract";
import { cn } from "@/lib/utils";
import { ArtifactCard } from "@/components/chat/artifact-card";
import { codeHeaderClass, HighlightedCode } from "@/components/chat/highlighted-code";
import { markdownElements } from "@/components/chat/markdown-elements";
import { ReadOnlyWidget } from "@/components/genui/render-ui";
import { SharedArtifactPanel, type ArtifactFrames, type SharedArtifact } from "./shared-artifact-panel";

const remarkPlugins = [remarkGfm];
const rehypePlugins = [rehypeCodeBlocks];

type Cards = ReadonlyMap<string, SharedArtifact>;

/**
 * The snapshot's artifacts by block key. Blocks come from extractArtifactBlocks, as in the public frame route, so a card
 * opens exactly the code its frame runs. A listed key with no matching block stays an ordinary code block.
 */
function artifactCards(snapshot: ShareSnapshot): Cards {
  const listed = new Map(snapshot.artifacts.map(({ key, title }, index) => [key, { index, title }]));
  const cards = new Map<string, SharedArtifact>();
  for (const message of snapshot.messages) {
    if (message.role !== "assistant") continue;
    for (const block of extractArtifactBlocks(message.parts)) {
      const key = artifactKey(message.id, block.textOrdinal, block.blockIndex);
      const entry = listed.get(key);
      if (entry) cards.set(key, { ...entry, kind: block.kind, code: block.code });
    }
  }
  return cards;
}

function textOf(node: ElementContent): string {
  if (node.type === "text") return node.value;
  return "children" in node ? node.children.map(textOf).join("") : "";
}

function CodeBlock({ node, cardFor, onOpen }: { node: Element | undefined; cardFor: (index: number) => SharedArtifact | undefined; onOpen: (artifact: SharedArtifact) => void }) {
  const code = node?.children.find((child): child is Element => child.type === "element" && child.tagName === "code");
  if (!code) return null;
  const index = code.properties["data-code-index"];
  const card = typeof index === "number" ? cardFor(index) : undefined;
  if (card) return <ArtifactCard kind={card.kind} title={card.title} streaming={false} onOpen={() => onOpen(card)} />;
  const className = code.properties.className;
  const classes = Array.isArray(className) ? className.join(" ") : String(className ?? "");
  const language = /(?:^|\s)language-([^\s]+)/.exec(classes)?.[1] ?? "";
  return (
    <>
      <div className={codeHeaderClass}>
        <span className="font-mono text-meta text-muted-foreground">{language || "text"}</span>
      </div>
      <HighlightedCode code={textOf(code)} language={language} />
    </>
  );
}

function ReplyText({ text, messageId, textOrdinal, cards, onOpen }: {
  text: string;
  messageId: string;
  textOrdinal: number;
  cards: Cards;
  onOpen: (artifact: SharedArtifact) => void;
}) {
  const components = useMemo<Components>(() => ({
    ...markdownElements,
    pre: ({ node }) => <CodeBlock node={node} cardFor={(index) => cards.get(artifactKey(messageId, textOrdinal, index))} onOpen={onOpen} />,
  }), [cards, messageId, textOrdinal, onOpen]);
  return (
    <div className="font-reply text-prose break-words [&>:first-child]:mt-0 [&>:last-child]:mb-0">
      <Markdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}>{text}</Markdown>
    </div>
  );
}

const chip = "inline-flex h-7 w-fit max-w-full min-w-0 items-center gap-1.5 rounded-full border bg-surface-sunken px-2.5 text-meta text-muted-foreground";

const TOOL_LINE = {
  succeeded: (label: string) => label,
  failed: (label: string) => `${label} failed`,
  cancelled: (label: string) => `${label} stopped`,
} satisfies Record<Extract<SharePart, { type: "tool" }>["outcome"], (label: string) => string>;

function MessageView({ message, cards, onOpen }: { message: ShareMessage; cards: Cards; onOpen: (artifact: SharedArtifact) => void }) {
  const user = message.role === "user";
  let textOrdinal = 0;
  const parts = message.parts.map((part, index) => {
    switch (part.type) {
      case "text": {
        const ordinal = textOrdinal++;
        return user ? (
          <div key={index} className="max-w-[85%] min-w-0 rounded-2xl border bg-surface-raised px-3.5 py-2 text-prose break-words whitespace-pre-wrap">{part.text}</div>
        ) : (
          <ReplyText key={index} text={part.text} messageId={message.id} textOrdinal={ordinal} cards={cards} onOpen={onOpen} />
        );
      }
      case "widget":
        return <div key={index} className="min-w-0"><ReadOnlyWidget spec={part.spec} /></div>;
      case "tool":
        return <p key={index} className={chip}><span className="truncate">{TOOL_LINE[part.outcome](part.label)}</span></p>;
      case "file":
        return <p key={index} className={chip}><PaperclipIcon weight="regular" aria-hidden className="size-3.5 shrink-0" />File not shared</p>;
    }
  });
  return (
    <div data-message-role={message.role} className={cn("flex w-full min-w-0 flex-col gap-3", user && "items-end")}>
      {parts}
    </div>
  );
}

/** The Share preview and the public page both render this, so the owner reviews exactly what a reader sees. */
export function SharedThread({ snapshot, artifacts }: { snapshot: ShareSnapshot; artifacts: ArtifactFrames }) {
  const cards = useMemo(() => artifactCards(snapshot), [snapshot]);
  const [open, setOpen] = useState<SharedArtifact | null>(null);
  return (
    <div className="mx-auto flex w-full max-w-chat min-w-0 flex-col gap-8">
      {snapshot.messages.map((message) => <MessageView key={message.id} message={message} cards={cards} onOpen={setOpen} />)}
      <SharedArtifactPanel artifact={open} frames={artifacts} onClose={() => setOpen(null)} />
    </div>
  );
}
