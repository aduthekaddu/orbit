"use client";

import { createContext, useContext, type ComponentProps } from "react";
import { ScrollFade } from "@/components/ui/scroll-fade";

// Each element's look comes from .reply-prose in src/app/thread.css (proto/core/css/reply.css): the spacing between
// blocks is one rule on the root, so no element carries margins of its own and plain elements need no component.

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
        className={className}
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

// A table scrolls sideways in its own box, rules only, with the first column held (proto/core/css/table.css). The
// scroller takes keyboard focus, so a reader without a pointer can scroll it; its outline sits 4px out, in the gutter.
function Table({ node: _node, className, ...props }: ComponentProps<"table"> & { node?: unknown }) {
  return (
    <div className="md-table">
      <ScrollFade axis="x" fade="var(--bg-page)" data-table-fade="" scrollerLabel="Table" scrollerClassName="rounded-[2px] focus-visible:outline-offset-4">
        <table className={className} {...props} />
      </ScrollFade>
    </div>
  );
}

// The bullets are drawn by thread.css, which sets list-style: none; Safari then stops announcing the list, so the role is explicit.
function BulletList({ node: _node, ...props }: ComponentProps<"ul"> & { node?: unknown }) {
  return <ul role="list" {...props} />;
}

/** How a reply's Markdown looks, without code blocks, for the chat and for a shared copy alike. */
export const markdownElements = { a: Link, img: ImageLink, table: Table, ul: BulletList };
