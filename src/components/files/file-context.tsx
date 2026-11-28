import type { DataMessagePartComponent } from "@assistant-ui/react";
import { OMIT_REASONS, type FileContext, type FileOutcome, type OmitReason } from "@/lib/files/limits";
import { formatCount } from "@/lib/file-chips";

const OMITTED: Record<OmitReason, string> = {
  deleted: "file deleted",
  missing: "file missing",
  unsupported: "this model can't read this kind of file",
  "unknown-support": "this model may not read this kind of file",
  budget: "over the file allowance for this reply",
  invalid: "the saved copy can't be read",
  "too-large": "too large",
  unavailable: "older attachment",
};

/** The line for one file of the prompt, or null when the model got all of it. */
export function outcomeLine(outcome: FileOutcome): string | null {
  if (outcome.status === "omitted") return `${outcome.name} left out: ${OMITTED[outcome.reason]}`;
  const { includedChars, totalChars } = outcome;
  if (includedChars === undefined || totalChars === undefined || includedChars >= totalChars) return null;
  return `${outcome.name}: ${formatCount(includedChars)} of ${formatCount(totalChars)} characters included`;
}

export function earlierLine({ omitted, partial, budgetPartial = partial }: FileContext["earlier"]): string | null {
  const changes = [
    ...(budgetPartial > 0 ? [`${formatCount(budgetPartial)} shortened`] : []),
    ...(omitted > 0 ? [`${formatCount(omitted)} left out`] : []),
  ];
  return changes.length > 0 ? `Earlier files: ${changes.join(", ")}` : null;
}

function isFileContext(data: unknown): data is FileContext {
  if (!data || typeof data !== "object") return false;
  const { current, earlier } = data as Partial<FileContext>;
  return Array.isArray(current) && current.every((outcome) => outcome && typeof outcome.name === "string" && (outcome.status === "included" || (outcome.status === "omitted" && OMIT_REASONS.includes(outcome.reason))))
    && !!earlier && typeof earlier.partial === "number" && typeof earlier.omitted === "number";
}

/** What Orbit supplied from the branch's files for this reply. A file the model got in full needs no line. */
export const FileContextLine: DataMessagePartComponent<unknown> = ({ data }) => {
  if (!isFileContext(data)) return null;
  const lines = [...data.current.map(outcomeLine), earlierLine(data.earlier)].filter((line): line is string => line !== null);
  if (lines.length === 0) return null;
  return (
    <ul data-file-context className="mb-2 flex flex-col gap-0.5 text-meta text-muted-foreground">
      {lines.map((line, index) => <li key={index} className="tabular-nums break-words">{line}</li>)}
    </ul>
  );
};
