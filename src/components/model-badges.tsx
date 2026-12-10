import { BrainIcon, FilePdfIcon, ImageIcon, WrenchIcon, type IconWeight } from "@phosphor-icons/react";
import { contextLabel } from "@/lib/model-picker";
import type { ModelCaps } from "@/lib/model-list";
import { cn } from "@/lib/utils";

const icon = "size-3.5 shrink-0";

// Only what the provider said a model can do gets a badge, so an unknown capability shows nothing.
export function ModelBadges({ caps, id, className, weight = "regular" }: { caps: ModelCaps; id?: string; className?: string; weight?: IconWeight }) {
  return (
    <span id={id} className={cn("flex shrink-0 items-center gap-1.5 text-muted-foreground", className)}>
      {caps.images ? <ImageIcon weight={weight} role="img" aria-label="Images" className={icon} /> : null}
      {caps.pdf ? <FilePdfIcon weight={weight} role="img" aria-label="PDFs" className={icon} /> : null}
      {caps.tools ? <WrenchIcon weight={weight} role="img" aria-label="Tools" className={icon} /> : null}
      {caps.reasoning ? <BrainIcon weight={weight} role="img" aria-label="Reasoning" className={icon} /> : null}
      {caps.contextTokens ? <span className="tabular-nums text-meta">{contextLabel(caps.contextTokens)}</span> : null}
    </span>
  );
}
