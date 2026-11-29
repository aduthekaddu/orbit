"use client";

import { createContext, useContext, type ComponentProps, type ElementType, type JSX } from "react";
import { cn } from "@/lib/utils";
import { ScrollFade } from "@/components/ui/scroll-fade";

type Tag = keyof JSX.IntrinsicElements;

function styled<T extends Tag>(tag: T, base: string) {
  const Element = tag as ElementType;
  function Styled({ node: _node, className, ...props }: ComponentProps<T> & { node?: unknown }) {
    return <Element className={cn(base, className)} {...props} />;
  }
  Styled.displayName = `md.${tag}`;
  return Styled;
}

const elementClasses = {
  h1: "mt-8 mb-3 text-h1 font-semibold tracking-tight text-balance",
  h2: "mt-8 mb-3 text-h2 font-semibold tracking-tight text-balance",
  h3: "mt-6 mb-2 text-h3 font-semibold text-balance",
  h4: "mt-6 mb-2 text-h4 font-semibold",
  h5: "mt-5 mb-1.5 text-h5 font-semibold",
  h6: "mt-5 mb-1.5 text-h6 font-medium text-muted-foreground",
  p: "my-4",
  ul: "my-4 list-disc pl-6 marker:text-muted-foreground [&_ol]:my-1.5 [&_ul]:my-1.5",
  ol: "my-4 list-decimal pl-6 marker:text-muted-foreground marker:tabular-nums [&_ol]:my-1.5 [&_ul]:my-1.5",
  li: "my-1.5 pl-1",
  blockquote: "my-4 border-l-2 border-border-strong pl-4 text-muted-foreground",
  hr: "my-8 border-t",
  strong: "font-semibold text-foreground",
  code: "rounded-sm border bg-surface-sunken px-1 py-px font-mono text-[length:max(0.85em,13px)]",
  thead: "border-b border-border-strong",
  tr: "border-b last:border-b-0",
  th: "px-3 py-2 text-left font-medium whitespace-nowrap text-muted-foreground",
  td: "px-3 py-2 align-top tabular-nums",
} as const satisfies Partial<Record<Tag, string>>;

const styledElements = Object.fromEntries(
  Object.entries(elementClasses).map(([tag, base]) => [tag, styled(tag as Tag, base)]),
);

const InLink = createContext(false);

// react-markdown empties the URL of an unsafe scheme, such as javascript:, so that link keeps only its text.
function Link({ node: _node, className, href, ...props }: ComponentProps<"a"> & { node?: unknown }) {
  if (!href) return <>{props.children}</>;
  return (
    <InLink.Provider value={true}>
      <a
        href={href}
        target="_blank"
        rel="noreferrer noopener"
        className={cn("text-foreground underline decoration-sun/50 underline-offset-2 hover:decoration-sun", className)}
        {...props}
      />
    </InLink.Provider>
  );
}

function ImageLink({ src, alt, title }: ComponentProps<"img">) {
  const inLink = useContext(InLink);
  const href = typeof src === "string" ? src : undefined;
  const label = alt?.trim() || href;
  if (!href || inLink) return label;
  return <Link href={href} title={title}>{label}</Link>;
}

function Table({ node: _node, className, ...props }: ComponentProps<"table"> & { node?: unknown }) {
  return (
    <div className="my-4 overflow-hidden rounded-lg border">
      <ScrollFade axis="x" fade="var(--background)">
        <table className={cn("w-full border-collapse text-sm", className)} {...props} />
      </ScrollFade>
    </div>
  );
}

/** How a reply's Markdown looks, without code blocks, for the chat and for a shared copy alike. */
export const markdownElements = { ...styledElements, a: Link, img: ImageLink, table: Table };
