"use client";

import { useState } from "react";
import { Highlight } from "prism-react-renderer";
import { CaretDownIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { ScrollFade } from "@/components/ui/scroll-fade";
import { orbitCodeTheme } from "./code-theme";

// Past this many lines a block opens capped at COLLAPSED_LINES, so one answer cannot become a wall of code.
const COLLAPSE_AFTER = 20;
const COLLAPSED_LINES = 14;

export const codeHeaderClass = "mt-4 flex h-8 pointer-coarse:h-11 items-center justify-between rounded-t-lg border border-b-0 bg-surface-sunken pr-1 pl-3 transition-colors duration-150 ease-orbit";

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
    <div className={cn("overflow-hidden border bg-surface-sunken", standalone ? "rounded-lg" : "mb-4 rounded-b-lg")}>
      <div className="relative">
        <ScrollFade
          axis="x"
          fade="var(--surface-sunken)"
          className={cn(capped && "overflow-hidden")}
          style={capped ? { maxHeight: `calc(${COLLAPSED_LINES} * 1.5rem + 0.75rem)` } : undefined}
        >
          <Highlight code={source} language={language} theme={orbitCodeTheme}>
            {({ tokens, getLineProps, getTokenProps }) => (
              <pre className={cn("px-3 py-3 font-mono text-code", wrapped ? "w-full whitespace-pre-wrap break-words" : "w-max min-w-full")}>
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
          <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-surface-sunken" />
        )}
      </div>
      {collapsible && (
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
          className="flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 border-t text-meta text-muted-foreground transition-colors duration-150 ease-orbit outline-none hover:bg-accent hover:text-foreground focus-visible:ring-focus focus-visible:ring-ring/50 focus-visible:ring-inset pointer-coarse:min-h-touch"
        >
          {expanded ? "Show less" : <span><span className="num">{lines - COLLAPSED_LINES}</span> more lines</span>}
          <CaretDownIcon weight="regular" className={cn("size-3 transition-transform duration-200 ease-orbit", expanded && "rotate-180")} />
        </button>
      )}
    </div>
  );
}
