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
  "rounded-md px-2 text-muted-foreground transition-colors duration-(--dur-1) hover:bg-fill-hover hover:text-foreground";
export const sourceLink = "flex min-h-8.5 min-w-0 items-center gap-2.5 rounded-md focus-visible:outline-offset-[-2px]";

export function SearchResults({ run }: { run: SearchRun }) {
  if (run.state === "invalid") return <p className="text-activity text-destructive">Search returned an invalid result</p>;
  if (run.state === "failed") return <p className="text-activity text-destructive">{run.error}</p>;
  return (
    <ul className="-ml-2 flex flex-col">
      {run.results.map((result) => {
        const domain = new URL(result.url).hostname.replace(/^www\./, "");
        return (
          <li key={result.url} className={sourceRow}>
            <a href={result.url} target="_blank" rel="noopener noreferrer nofollow" className={sourceLink}>
              <DomainTile url={result.url} className="size-4 rounded-[4px] text-[0.625rem] leading-none" />
              <span data-source-title className="min-w-0 truncate">{result.title || domain}</span>
              <span data-source-host className="shrink-0 text-meta text-tertiary">{domain}</span>
            </a>
            {result.snippet && <p className="line-clamp-2 pb-1.5 pl-[1.625rem] text-meta break-words">{result.snippet}</p>}
          </li>
        );
      })}
    </ul>
  );
}
