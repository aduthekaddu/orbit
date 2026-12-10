import { CheckIcon, CopyIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { z } from "zod";
import { activityMark } from "@/components/chat/activity-line";
import { useCopy } from "@/components/chat/use-copy";
import { Button } from "@/components/ui/button";
import { ScrollFade } from "@/components/ui/scroll-fade";
import { codeRunFailed, codeRunOutcome, runCodeInputSchema, runCodeOutputSchema, type CodeRunOutcome, type RunCodeOutput } from "@/lib/sandbox/spec";
import { stripTerminalControls } from "@/lib/sandbox/terminal";
import { cn } from "@/lib/utils";
import { cardRule } from "./card-shell";

const errorSchema = z.union([z.object({ ok: z.literal(false).optional(), error: z.string() }), z.string().min(1)]);
const codeLabels = { source: "Source code", stdout: "Standard output", stderr: "Standard error" };
const copyLabels = { source: "Copy source", stdout: "Copy standard output", stderr: "Copy standard error" };
const copiedLabels = { source: "Source copied", stdout: "Standard output copied", stderr: "Standard error copied" };
const FADE = "var(--bg-sunken)";

function CopyCode({ text, kind }: { text: string; kind: keyof typeof codeLabels }) {
  const { copied, failed, copy } = useCopy();
  return (
    <>
      <span aria-live="polite" className="sr-only">{copied ? copiedLabels[kind] : failed ? "Copy failed" : ""}</span>
      <Button type="button" variant="ghost" size="icon-sm" onClick={() => copy(text)} aria-label={copyLabels[kind]} className="absolute top-1.5 right-1.5 z-10 bg-sunken">
        {copied ? <CheckIcon weight="bold" className="size-3.5" /> : failed ? <WarningCircleIcon weight="bold" className="size-3.5 text-destructive" /> : <CopyIcon weight="bold" className="size-3.5" />}
      </Button>
    </>
  );
}

/** A region of the card: Commit Mono 13.5/21 on the card's own surface, with its edges fading into it. */
function CodeText({ text, kind, label, ruled }: { text: string; kind: keyof typeof codeLabels; label?: string; ruled: boolean }) {
  return (
    <div className={cn("relative min-w-0", ruled && cardRule)}>
      {label && <p className="px-4 pt-3 text-meta text-tertiary">{label}</p>}
      <ScrollFade axis="y" fade={FADE} className="min-w-0" scrollerClassName="max-h-tool-content" scrollerLabel={codeLabels[kind]}>
        <ScrollFade axis="x" fade={FADE} className="min-w-0" scrollerLabel={`${codeLabels[kind]} horizontal scroll`}>
          <pre data-code-stdout={kind === "stdout" ? "" : undefined} data-code-stderr={kind === "stderr" ? "" : undefined} className={cn("w-max min-w-full px-4 pr-12 font-mono text-code", label ? "pt-1 pb-3" : "py-3")}>
            <code>{text}</code>
          </pre>
        </ScrollFade>
      </ScrollFade>
      {text ? <CopyCode text={text} kind={kind} /> : null}
    </div>
  );
}

function formatDuration(durationMs: number) {
  const ms = Math.round(durationMs);
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function outcomeLabel(outcome: CodeRunOutcome) {
  switch (outcome.kind) {
    case "stopped": return "Stopped";
    case "timed-out": return "Timed out";
    case "out-of-memory": return `Out of memory (exit ${outcome.exitCode})`;
    case "killed": return "Killed";
    case "exited": return `Exit ${outcome.exitCode}`;
  }
}

function describeRun(output: RunCodeOutput) {
  const outcome = codeRunOutcome(output);
  return { primary: outcomeLabel(outcome), duration: formatDuration(output.durationMs), failed: codeRunFailed(outcome) };
}

export function CodeRun({ input, output }: { input: unknown; output: unknown }) {
  const parsedInput = runCodeInputSchema.safeParse(input);
  const parsedOutput = runCodeOutputSchema.safeParse(output);
  const error = errorSchema.safeParse(output);
  const run = parsedOutput.success ? describeRun(parsedOutput.data) : null;
  const stdout = parsedOutput.success ? stripTerminalControls(parsedOutput.data.stdout) : "";
  const stderr = parsedOutput.success ? stripTerminalControls(parsedOutput.data.stderr) : "";
  return (
    <div className="min-w-0">
      {parsedInput.success && <CodeText text={parsedInput.data.code} kind="source" ruled={false} />}
      {error.success ? (
        <ScrollFade axis="y" fade={FADE} className={cn("min-w-0", cardRule)} scrollerClassName="max-h-tool-content" scrollerLabel="Code error">
          <p data-code-error className="px-4 py-3 text-activity whitespace-pre-wrap break-words text-destructive">{typeof error.data === "string" ? error.data : error.data.error}</p>
        </ScrollFade>
      ) : parsedOutput.success && run ? (
        <>
          {stdout.trim() && <CodeText text={stdout} kind="stdout" label="stdout" ruled />}
          {stderr.trim() && <CodeText text={stderr} kind="stderr" label="stderr" ruled />}
          <div className={cn("flex flex-wrap gap-x-2 gap-y-1 px-4 py-3 text-meta text-muted-foreground tabular-nums", cardRule)}>
            <span className={run.failed ? "text-destructive" : undefined}>{run.primary}</span>
            <span className={activityMark}>{run.duration}</span>
            {parsedOutput.data.truncated && <span className={activityMark}>Output truncated</span>}
          </div>
        </>
      ) : output !== undefined ? <p className={cn("px-4 py-3 text-activity text-destructive", cardRule)}>Code returned an invalid result</p> : null}
    </div>
  );
}
