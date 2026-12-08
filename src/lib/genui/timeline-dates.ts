// Timeline dates (docs/slices/25.md, "Derived values"): YYYY, YYYY-MM or YYYY-MM-DD in the proleptic Gregorian calendar,
// read by arithmetic from their parts, never through Date and never in a time zone. Scaffold for slice 25c.

/** A date as a period of whole days: `start` is its first day and `end` the day after its last, counted from 0000-01-01. */
export type TimelineDate = { year: number; month: number | null; day: number | null; start: number; end: number };

/** `form`: not YYYY, YYYY-MM or YYYY-MM-DD. `day`: the right form, but no such month or day. */
export type DateRead = { ok: true; date: TimelineDate } | { ok: false; reason: "form" | "day" };

export function readTimelineDate(_text: string): DateRead {
  return { ok: false, reason: "form" };
}

/** Where a date sits on the axis: the middle of its period, in days. */
export const datePosition = (date: TimelineDate) => (date.start + date.end) / 2;

export function shortDate(_date: TimelineDate): string {
  return "";
}

export function longDate(_date: TimelineDate): string {
  return "";
}
