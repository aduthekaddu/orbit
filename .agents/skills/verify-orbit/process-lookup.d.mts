export type LookupName = "proc" | "ps";

export type ProcessEntry = { pid: number; command: string; cwd: string };

export type ProcessLookup = {
  name: LookupName;
  startTime(pid: number): string;
  group(pid: number): number | null;
  cwd(pid: number): string | null;
  /** Only the proc lookup has it: /proc keeps each argument apart. */
  hasArgument?(pid: number, argument: string): boolean | null;
  listeners(port: number): number[];
  automaticPortRange(): [number, number] | null;
  processes(): ProcessEntry[];
};

export function lookupName(platform?: string, env?: Record<string, string | undefined>): LookupName;
export function processLookup(name?: LookupName): ProcessLookup;
