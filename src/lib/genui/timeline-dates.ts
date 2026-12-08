// Timeline dates (docs/slices/25.md, "Derived values"): YYYY, YYYY-MM or YYYY-MM-DD in the proleptic Gregorian calendar,
// read by arithmetic from their parts, never through Date and never in a time zone, so the server and every browser
// agree. A year is written as people write it, from one to four digits, as the prototype reads it.

/** A date as a period of whole days: `start` is its first day and `end` the day after its last, counted from 0000-01-01. */
export type TimelineDate = { year: number; month: number | null; day: number | null; start: number; end: number };

/** `form`: not YYYY, YYYY-MM or YYYY-MM-DD. `day`: the right form, but no such month or day. */
export type DateRead = { ok: true; date: TimelineDate } | { ok: false; reason: "form" | "day" };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const FORM = /^(-?\d{1,4})(?:-(\d{2})(?:-(\d{2}))?)?$/;

const mod = (value: number, by: number) => ((value % by) + by) % by;
const leap = (year: number) => (mod(year, 4) === 0 && mod(year, 100) !== 0) || mod(year, 400) === 0;
const daysIn = (year: number, month: number) => (month === 2 ? (leap(year) ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31);

/** The day number of a date in the proleptic Gregorian calendar, 0 for 0000-01-01 (Hinnant's days_from_civil). */
function dayNumber(year: number, month: number, day: number) {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yearOfEra = y - era * 400;
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146097 + dayOfEra + 60;
}

export function readTimelineDate(text: string): DateRead {
  const parts = FORM.exec(text);
  if (!parts) return { ok: false, reason: "form" };
  const year = Number(parts[1]) || 0;
  const month = parts[2] === undefined ? null : Number(parts[2]);
  const day = parts[3] === undefined ? null : Number(parts[3]);
  if (month !== null && (month < 1 || month > 12)) return { ok: false, reason: "day" };
  if (month !== null && day !== null && (day < 1 || day > daysIn(year, month))) return { ok: false, reason: "day" };
  if (month === null) return { ok: true, date: { year, month, day, start: dayNumber(year, 1, 1), end: dayNumber(year + 1, 1, 1) } };
  if (day === null) return { ok: true, date: { year, month, day, start: dayNumber(year, month, 1), end: month === 12 ? dayNumber(year + 1, 1, 1) : dayNumber(year, month + 1, 1) } };
  const start = dayNumber(year, month, day);
  return { ok: true, date: { year, month, day, start, end: start + 1 } };
}

/** Where a date sits on the axis: the middle of its period, in days. */
export const datePosition = (date: TimelineDate) => (date.start + date.end) / 2;

/** A year as written, with a true minus sign before the years before year 0. */
const yearText = (year: number) => (year < 0 ? `−${-year}` : String(year));

/** "May 1961", or the year alone: the date line under an event's title. */
export function shortDate(date: TimelineDate): string {
  return date.month === null ? yearText(date.year) : `${MONTHS[date.month - 1].slice(0, 3)} ${yearText(date.year)}`;
}

/** "May 25, 1961", "May 1961" or "1961": the day a focused event says. */
export function longDate(date: TimelineDate): string {
  if (date.month === null) return yearText(date.year);
  if (date.day === null) return `${MONTHS[date.month - 1]} ${yearText(date.year)}`;
  return `${MONTHS[date.month - 1]} ${date.day}, ${yearText(date.year)}`;
}
