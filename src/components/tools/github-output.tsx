import { githubLinks } from "@/lib/tools/github-links";
import { GenericOutput } from "./generic-output";

export function GithubOutput({ output, input }: { output: unknown; input?: unknown }) {
  const links = githubLinks(output, input);
  if (links.length === 0) return <GenericOutput output={output} />;
  return (
    <ul className="space-y-2">
      {links.map((link) => (
        <li key={link.href} className="min-w-0 text-sm">
          <a href={link.href} target="_blank" rel="noopener noreferrer nofollow" className="break-words text-foreground underline decoration-brand/50 underline-offset-4 hover:decoration-brand">{link.title}</a>
        </li>
      ))}
    </ul>
  );
}
