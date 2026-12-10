import { useId } from "react";
import { domainTile } from "@/lib/tools/domain-tile";
import type { SearchRun } from "@/lib/tools/search-output";
import { cn } from "@/lib/utils";

/** A domain's letter on its own chart color. Computed locally, so nothing is fetched from the site. */
export function DomainTile({ url, className }: { url: string; className?: string }) {
  const { letter, tone } = domainTile(url);
  return (
    <span
      data-tile
      aria-hidden
      style={{ "--tile": `var(--data-${tone})` } as React.CSSProperties}
      className={cn(
        "flex shrink-0 items-center justify-center bg-[color-mix(in_oklab,var(--tile)_20%,var(--bg-page))] font-semibold text-[color-mix(in_oklab,var(--tile)_50%,var(--ink))]",
        className,
      )}
    >
      {letter}
    </span>
  );
}

/** One result: a row of a tile, the title that is the link and its host, with the snippet under it. */
export const sourceRow =
  "group/source rounded-md px-2 text-muted-foreground transition-colors duration-(--dur-1) hover:bg-fill-hover hover:text-foreground";
export const sourceLink = "flex min-h-8.5 min-w-0 items-center gap-2.5 rounded-md pointer-coarse:min-h-touch focus-visible:outline-offset-[-2px]";

export function SearchResults({ run }: { run: SearchRun }) {
  const id = useId();
  if (run.state === "invalid") return <p className="text-activity text-destructive">Search returned an invalid result</p>;
  if (run.state === "failed") return <p className="text-activity text-destructive">{run.error}</p>;
  return (
    <ul className="-ml-2 flex flex-col">
      {run.results.map((result, index) => {
        const domain = new URL(result.url).hostname.replace(/^www\./, "");
        return (
          <li key={result.url} className={sourceRow}>
            {/* The link is named by its title, or by the host when there is no title. The host is its description. */}
            <a href={result.url} target="_blank" rel="noopener noreferrer nofollow" aria-labelledby={`${id}-t${index}`} aria-describedby={result.title ? `${id}-h${index}` : undefined} className={sourceLink}>
              <DomainTile url={result.url} className="size-4 rounded-[4px] text-[0.625rem] leading-none" />
              <span id={`${id}-t${index}`} data-source-title className="tool-source-title">{result.title || domain}</span>
              <span id={`${id}-h${index}`} data-source-host className="tool-source-host">{domain}</span>
            </a>
            {/* The padding sits outside the clamped paragraph, so no part of a third line shows in it. */}
            {result.snippet && (
              <div className="pb-1.5 pl-[1.625rem]">
                <p className="line-clamp-2 text-meta break-words">{result.snippet}</p>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
