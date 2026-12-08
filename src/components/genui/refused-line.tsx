"use client";

/** A spec that cannot be drawn: one quiet line with Show data. Scaffold: draws nothing. */
export function RefusedLine(_props: { noun: string; error: string; raw: unknown; shared: boolean }) {
  return null;
}

/** What Show data opens: every error line, then the raw JSON. Scaffold: draws nothing. */
export function RefusedSource(_props: { error: string; raw: unknown }) {
  return null;
}
