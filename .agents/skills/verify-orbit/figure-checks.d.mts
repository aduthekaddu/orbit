export const CONTAINERS: number[];
export const WINDOWS: [number, number][];
export const SWEEP: { from: number; to: number; step: number };
export const ROOT_SIZES: number[];
export const TEXT_SIZE_CONTAINERS: number[];
export function check(options: { touch: boolean }): { figures: number; fails: string[] };
export function redrawLag(hostSelector: string): Promise<string[]>;
export function audit(): { small: string[]; low: string[]; overflow: boolean };
export const TRAPS: { name: string; html: string; expect: string[]; touch?: boolean }[];
