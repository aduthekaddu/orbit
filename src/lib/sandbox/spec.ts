// The browser imports this file through the run cards. Container options, which need Node, live in container.ts.
import { z } from "zod";

export const RUN_TIMEOUT_SECONDS = 10;

export const runCodeInputSchema = z.object({
  language: z.enum(["python", "javascript"]),
  code: z.string().max(20_000),
});

export const runCodeOutputSchema = z.object({
  stdout: z.string(),
  stderr: z.string(),
  exitCode: z.number().int().nullable(),
  durationMs: z.number().nonnegative(),
  timedOut: z.boolean(),
  truncated: z.boolean(),
  cancelled: z.boolean().optional(),
  oomKilled: z.boolean().optional(),
});

export type RunCodeInput = z.infer<typeof runCodeInputSchema>;
export type RunCodeOutput = z.infer<typeof runCodeOutputSchema>;

export type CodeRunOutcome =
  | { kind: "stopped" }
  | { kind: "timed-out" }
  | { kind: "out-of-memory"; exitCode: number | null }
  | { kind: "killed" }
  | { kind: "exited"; exitCode: number };

export function codeRunOutcome(output: RunCodeOutput): CodeRunOutcome {
  if (output.cancelled) return { kind: "stopped" };
  if (output.timedOut) return { kind: "timed-out" };
  if (output.oomKilled) return { kind: "out-of-memory", exitCode: output.exitCode };
  if (output.exitCode === null) return { kind: "killed" };
  return { kind: "exited", exitCode: output.exitCode };
}

export function codeRunFailed(outcome: CodeRunOutcome): boolean {
  return outcome.kind !== "stopped" && !(outcome.kind === "exited" && outcome.exitCode === 0);
}
