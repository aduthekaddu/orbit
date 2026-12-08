/**
 * The one gate every `render_ui` spec passes before any schema reads it. Scaffold: the bounds are named, the gate
 * admits everything.
 */
export type AdmissionProfile = "new" | "stored";

export const MAX_SPEC_CHARS = 100_000;
export const MAX_STORED_CHARS = 5 * 1024 * 1024;
export const MAX_NESTING = 12;
export const MAX_SPEC_ELEMENTS = 2_000;
export const MAX_CHILD_REFS = 4_000;
export const MAX_CHILDREN = 200;
export const MAX_DEPTH = 8;
export const MAX_DRAWN = 500;

export function admitSpec(_input: unknown, _profile: AdmissionProfile): string | null {
  return null;
}

export function admitPartial(_argsText: string): string | null {
  return null;
}

export function drawnCount(_spec: { root: string; elements: Record<string, { children?: string[] }> }): number {
  return 0;
}
