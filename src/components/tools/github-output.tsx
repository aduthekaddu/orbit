import { githubLinks } from "@/lib/tools/github-links";
import { GenericOutput } from "./generic-output";
import { sourceLink, sourceRow } from "./search-results";

export function GithubOutput({ output, input }: { output: unknown; input?: unknown }) {
  const links = githubLinks(output, input);
  if (links.length === 0) return <GenericOutput output={output} />;
  return (
    <ul className="-ml-2 flex flex-col">
      {links.map((link) => (
        <li key={link.href} className={sourceRow}>
          <a href={link.href} target="_blank" rel="noopener noreferrer nofollow" className={sourceLink}>
            <span data-source-title className="tool-source-title">{link.title}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}
