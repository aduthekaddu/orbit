"use client";

import { useState, type CSSProperties } from "react";
import { Highlight } from "prism-react-renderer";
import { CaretDownIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { ScrollFade } from "@/components/ui/scroll-fade";
import { buttonVariants } from "@/components/ui/button";
import { orbitCodeTheme, threadCodeTheme } from "./code-theme";

// Past this many lines a block opens capped at COLLAPSED_LINES, so one answer cannot become a wall of code.
const COLLAPSE_AFTER = 20;
const COLLAPSED_LINES = 14;

/** A code block's head (proto/core/css/reply.css .code-head): 40px, 48px on touch; the look is in src/app/thread.css. */
export const codeHeaderClass = "code-head";

/**
 * `standalone` is a block shown without a header above it, such as a schema on /tools. It keeps the look it had before
 * the thread's restyle (stage 27): that look belongs to the thread and the shared thread, and /tools is restyled in its
 * own stage.
 */
export function HighlightedCode({ code, language, wrapped = false, standalone = false }: {
  code: string;
  language: string;
  wrapped?: boolean;
  standalone?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const source = code.replace(/\n$/, "");
  const lines = source.split("\n").length;
  const collapsible = lines > COLLAPSE_AFTER;
  const capped = collapsible && !expanded;
  return (
    <div className={standalone ? "overflow-hidden rounded-lg border bg-sunken" : "code-body"}>
      <div className="relative">
        <ScrollFade
          axis="x"
          fade="var(--bg-sunken)"
          // Capped, the scroller itself shrinks to the cap, so its inside focus outline is not cut off at the fold.
          className={cn(capped && "flex flex-col overflow-hidden", capped && !standalone && "code-capped")}
          scrollerClassName={cn(capped && "overflow-y-hidden")}
          style={capped ? (standalone ? { maxHeight: `calc(${COLLAPSED_LINES} * var(--text-code--line-height) + 0.75rem)` } : ({ "--code-cap": COLLAPSED_LINES } as CSSProperties)) : undefined}
        >
          <Highlight code={source} language={language} theme={standalone ? orbitCodeTheme : threadCodeTheme}>
            {({ tokens, getLineProps, getTokenProps }) => (
              <pre className={cn(standalone && "px-3 py-3 font-mono text-code", wrapped ? "w-full whitespace-pre-wrap break-words" : "w-max min-w-full")}>
                <code>
                  {tokens.map((line, i) => (
                    <div key={i} {...getLineProps({ line })}>
                      {line.map((token, key) => (
                        <span key={key} {...getTokenProps({ token })} />
                      ))}
                    </div>
                  ))}
                </code>
              </pre>
            )}
          </Highlight>
        </ScrollFade>
        {capped && (
          <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-sunken" />
        )}
      </div>
      {collapsible && (
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
          className={cn(
            standalone
              ? "flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 border-t text-meta text-muted-foreground transition-colors duration-150 ease-out hover:bg-fill-hover hover:text-foreground focus-visible:outline-offset-[-2px] pointer-coarse:min-h-touch"
              : cn(buttonVariants({ variant: "ghost", size: "xs" }), "mx-auto mb-2 flex focus-visible:outline-offset-[-2px] pointer-coarse:h-11"),
          )}
        >
          {expanded ? "Show less" : <span><span className="tabular-nums">{lines - COLLAPSED_LINES}</span> more lines</span>}
          <CaretDownIcon weight={standalone ? "regular" : "bold"} className={cn("size-3 transition-transform ease-out", standalone ? "duration-200" : "duration-(--dur-4)", expanded && "rotate-180")} />
        </button>
      )}
    </div>
  );
}
