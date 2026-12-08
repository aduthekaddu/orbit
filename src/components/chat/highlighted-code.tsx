"use client";

import { useState } from "react";
import { Highlight } from "prism-react-renderer";
import { CaretDownIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { ScrollFade } from "@/components/ui/scroll-fade";
import { buttonVariants } from "@/components/ui/button";
import { orbitCodeTheme } from "./code-theme";

// Past this many lines a block opens capped at COLLAPSED_LINES, so one answer cannot become a wall of code.
const COLLAPSE_AFTER = 20;
const COLLAPSED_LINES = 14;

/** A code block's head (proto/core/css/reply.css .code-head): 40px, 48px on touch; the look is in src/app/thread.css. */
export const codeHeaderClass = "code-head";

/** `standalone` is a block shown without a header above it, such as a schema on /tools, so every corner is round. */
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
    <div className={cn("code-body", standalone && "code-alone")}>
      <div className="relative">
        <ScrollFade
          axis="x"
          fade="var(--bg-sunken)"
          // Capped, the scroller itself shrinks to the cap, so its inside focus outline is not cut off at the fold.
          className={cn(capped && "flex flex-col overflow-hidden")}
          scrollerClassName={cn(capped && "overflow-y-hidden")}
          style={capped ? { maxHeight: `calc(${COLLAPSED_LINES} * var(--text-code--line-height) + 1rem)` } : undefined}
        >
          <Highlight code={source} language={language} theme={orbitCodeTheme}>
            {({ tokens, getLineProps, getTokenProps }) => (
              <pre className={cn(wrapped ? "w-full whitespace-pre-wrap break-words" : "w-max min-w-full")}>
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
          className={cn(buttonVariants({ variant: "ghost", size: "xs" }), "mx-auto mb-2 flex focus-visible:outline-offset-[-2px] pointer-coarse:h-11")}
        >
          {expanded ? "Show less" : <span><span className="tabular-nums">{lines - COLLAPSED_LINES}</span> more lines</span>}
          <CaretDownIcon weight="bold" className={cn("size-3 transition-transform duration-(--dur-4) ease-out", expanded && "rotate-180")} />
        </button>
      )}
    </div>
  );
}
