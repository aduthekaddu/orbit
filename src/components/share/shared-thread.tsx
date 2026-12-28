"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Element, ElementContent } from "hast";
import { FileIcon, WrenchIcon } from "@phosphor-icons/react";
import { z } from "zod";
import { artifactKey } from "@/lib/artifacts/detect";
import { extractArtifactBlocks } from "@/lib/artifacts/extract";
import { rehypeCodeBlocks } from "@/lib/markdown-code";
import type { ShareMessage, SharePart, ShareSnapshot } from "@/lib/share/contract";
import { cn } from "@/lib/utils";
import { ArtifactCard } from "@/components/chat/artifact-card";
import { codeHeaderClass, HighlightedCode } from "@/components/chat/highlighted-code";
import { markdownElements, TableHost } from "@/components/chat/markdown-elements";
import { DATA_HEIGHT, FigureHost } from "@/components/genui/figure-frame";
import { STATIC_DRAWINGS } from "@/components/genui/figures/static";
import { useClient } from "@/components/genui/use-figure-enter";
import { ReadOnlyWidget } from "@/components/genui/render-ui";
import { DESKTOP_QUERY } from "@/components/use-desktop";
import { SharedArtifactPanel, type ArtifactFrames, type SharedArtifact } from "./shared-artifact-panel";

const remarkPlugins = [remarkGfm];
const rehypePlugins = [rehypeCodeBlocks];
const SHARED_TABLE = { shared: true, streaming: false } as const;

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
      if (entry) cards.set(key, { key, ...entry, kind: block.kind, code: block.code });
    }
  }
  return cards;
}

function textOf(node: ElementContent): string {
  if (node.type === "text") return node.value;
  return "children" in node ? node.children.map(textOf).join("") : "";
}

type OpenArtifact = (artifact: SharedArtifact, event: MouseEvent<HTMLButtonElement>) => void;

const artifactEntry = z.object({ sharedArtifact: z.string() });

function CodeBlock({ node, cardFor, onOpen }: { node: Element | undefined; cardFor: (index: number) => SharedArtifact | undefined; onOpen: OpenArtifact }) {
  const code = node?.children.find((child): child is Element => child.type === "element" && child.tagName === "code");
  if (!code) return null;
  const index = code.properties["data-code-index"];
  const card = typeof index === "number" ? cardFor(index) : undefined;
  if (card) return <ArtifactCard kind={card.kind} title={card.title} streaming={false} onOpen={(event) => onOpen(card, event)} />;
  const className = code.properties.className;
  const classes = Array.isArray(className) ? className.join(" ") : String(className ?? "");
  const language = /(?:^|\s)language-([^\s]+)/.exec(classes)?.[1] ?? "";
  return (
    <>
      <div className={codeHeaderClass}>
        <span className="code-lang">{language || "text"}</span>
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
  onOpen: OpenArtifact;
}) {
  const components = useMemo<Components>(() => ({
    ...markdownElements,
    pre: ({ node }) => <CodeBlock node={node} cardFor={(index) => cards.get(artifactKey(messageId, textOrdinal, index))} onOpen={onOpen} />,
  }), [cards, messageId, textOrdinal, onOpen]);
  return (
    <div className="reply-prose font-reply">
      <TableHost.Provider value={SHARED_TABLE}>
        <Markdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}>{text}</Markdown>
      </TableHost.Provider>
    </div>
  );
}

/** A tool call or a file as the thread's activity line, read-only: 14/22 tertiary text with a 14px icon, no caret. */
const line = "flex w-fit max-w-full min-w-0 items-center gap-2 text-activity text-tertiary";

const TOOL_LINE = {
  succeeded: (label: string) => label,
  failed: (label: string) => `${label} failed`,
  cancelled: (label: string) => `${label} stopped`,
} satisfies Record<Extract<SharePart, { type: "tool" }>["outcome"], (label: string) => string>;

function MessageView({ message, cards, onOpen }: { message: ShareMessage; cards: Cards; onOpen: OpenArtifact }) {
  const user = message.role === "user";
  let textOrdinal = 0;
  const parts = message.parts.map((part, index) => {
    switch (part.type) {
      case "text": {
        const ordinal = textOrdinal++;
        return user ? (
          <div key={index} className="bubble max-w-[85%] min-w-0 whitespace-pre-wrap">{part.text}</div>
        ) : (
          <ReplyText key={index} text={part.text} messageId={message.id} textOrdinal={ordinal} cards={cards} onOpen={onOpen} />
        );
      }
      case "widget":
        return <div key={index} className="min-w-0"><FigureHost.Provider value={SHARED_FIGURES}><ReadOnlyWidget spec={part.spec} /></FigureHost.Provider></div>;
      case "tool":
        return <p key={index} data-shared-line="" className={line}><WrenchIcon aria-hidden className="size-3.5 shrink-0" /><span className="truncate">{TOOL_LINE[part.outcome](part.label)}</span></p>;
      case "file":
        return <p key={index} data-shared-line="" className={line}><FileIcon aria-hidden className="size-3.5 shrink-0" />File not shared</p>;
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
  // The panel has no trigger of its own, so closing it hands focus back to the Open button that opened it.
  const opener = useRef<HTMLButtonElement | null>(null);
  const pushed = useRef(false);
  const onOpen = useCallback<OpenArtifact>((artifact, event) => {
    opener.current = event.currentTarget;
    if (!pushed.current && !window.matchMedia(DESKTOP_QUERY).matches) {
      window.history.pushState({ sharedArtifact: artifact.key } satisfies z.input<typeof artifactEntry>, "");
      pushed.current = true;
    }
    setOpen(artifact);
  }, []);
  const onClose = useCallback(() => {
    setOpen(null);
    if (!pushed.current) return;
    pushed.current = false;
    window.history.back();
  }, []);
  useEffect(() => {
    function artifactIn(state: unknown) {
      const entry = artifactEntry.safeParse(state);
      return entry.success ? cards.get(entry.data.sharedArtifact) : undefined;
    }
    const restored = artifactIn(window.history.state);
    if (restored) {
      pushed.current = true;
      setOpen(restored);
    }
    function onPopState(event: PopStateEvent) {
      const artifact = artifactIn(event.state);
      pushed.current = artifact !== undefined;
      setOpen(artifact ?? null);
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [cards]);
  // A diagram's height follows the reader's width, which the server does not know. From the first message that holds
  // one, the server's copy is in the page but out of its flow and unseen, so nothing is painted where a diagram will push
  // it; the browser lays the diagrams out at the reader's width as it takes over, then shows them in place.
  const client = useClient();
  const late = snapshot.messages.findIndex((message) => message.parts.some((part) => part.type === "widget" && DATA_HEIGHT.has(part.spec.elements[part.spec.root]?.type ?? "")));
  const split = late < 0 ? snapshot.messages.length : late;
  return (
    <div className="relative flex w-full min-w-0 flex-col gap-10">
      {snapshot.messages.slice(0, split).map((message) => <MessageView key={message.id} message={message} cards={cards} onOpen={onOpen} />)}
      {split < snapshot.messages.length ? (
        <div data-shared-later className={cn("flex w-full min-w-0 flex-col gap-10", !client && "invisible absolute inset-x-0 top-full")}>
          {snapshot.messages.slice(split).map((message) => <MessageView key={message.id} message={message} cards={cards} onOpen={onOpen} />)}
        </div>
      ) : null}
      <SharedArtifactPanel artifact={open} frames={artifacts} onClose={onClose} returnFocus={() => opener.current?.focus()} />
    </div>
  );
}

/** A share draws its figures from its own code, read-only. */
const SHARED_FIGURES = { drawings: STATIC_DRAWINGS, shared: true };

/** A shared copy as a page: its title, one line saying what it is, and the thread. The preview and the public page differ only in that line. */
export function SharedPage({ snapshot, artifacts, heading: Heading, meta }: {
  snapshot: ShareSnapshot;
  artifacts: ArtifactFrames;
  heading: "h1" | "h3";
  meta: ReactNode;
}) {
  return (
    <article className="mx-auto flex w-full max-w-chat min-w-0 flex-col gap-7">
      <header className="flex min-w-0 flex-col gap-1.5">
        <Heading className="text-h1 text-foreground text-balance wrap-anywhere">{snapshot.title}</Heading>
        <p data-share-meta="" className="text-meta text-tertiary">{meta}</p>
      </header>
      <SharedThread snapshot={snapshot} artifacts={artifacts} />
    </article>
  );
}
