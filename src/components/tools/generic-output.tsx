import { ScrollFade } from "@/components/ui/scroll-fade";
import { cn } from "@/lib/utils";
import { sunkenSurface } from "./card-shell";

export function GenericOutput({ output }: { output: unknown }) {
  return (
    <ScrollFade axis="y" fade="var(--bg-sunken)" className={cn("rounded-lg", sunkenSurface)} scrollerClassName="max-h-tool-content" scrollerLabel="Output">
      <pre className="px-4 py-3 whitespace-pre-wrap break-words font-mono text-code text-foreground">{JSON.stringify(output, null, 2)}</pre>
    </ScrollFade>
  );
}
