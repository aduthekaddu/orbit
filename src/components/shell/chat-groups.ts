const DAY_MS = 86_400_000;

const buckets = [
  { label: "Today", maxDaysAgo: 0 },
  { label: "Yesterday", maxDaysAgo: 1 },
  { label: "Previous 7 days", maxDaysAgo: 7 },
  { label: "Previous 30 days", maxDaysAgo: 30 },
  { label: "Older", maxDaysAgo: Infinity },
] as const;

export type ChatGroup<T> = { label: (typeof buckets)[number]["label"]; chats: T[] };

/** The reader's calendar date, as whole days since 1970-01-01 in `timeZone`. */
export type Today = { readonly timeZone: string; readonly day: number };

const dateFormats = new Map<string, Intl.DateTimeFormat>();

/** The calendar date of `instant` in `timeZone`, as whole days since 1970-01-01. */
export function calendarDay(instant: number, timeZone: string) {
  let format = dateFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", { timeZone, calendar: "gregory", year: "numeric", month: "numeric", day: "numeric" });
    dateFormats.set(timeZone, format);
  }
  const parts = format.formatToParts(instant);
  const part = (type: "year" | "month" | "day") => Number(parts.find((item) => item.type === type)?.value);
  return Date.UTC(part("year"), part("month") - 1, part("day")) / DAY_MS;
}

export function todayIn(timeZone: string, now: number): Today {
  return { timeZone, day: calendarDay(now, timeZone) };
}

// A tap re-renders the sidebar with the same chats, and a date format costs about 20 microseconds a chat, so a long
// list pays milliseconds on a phone. The key holds the instant's text and the zone, which fix the day.
const MAX_CACHED_DAYS = 4_000;
const chatDays = new Map<string, number>();

function chatDay(updatedAt: string, timeZone: string) {
  const key = `${timeZone}|${updatedAt}`;
  let day = chatDays.get(key);
  if (day === undefined) {
    if (chatDays.size >= MAX_CACHED_DAYS) chatDays.clear();
    day = calendarDay(Date.parse(updatedAt), timeZone);
    chatDays.set(key, day);
  }
  return day;
}

export function groupChatsByRecency<T extends { updatedAt: string }>(chats: T[], today: Today): ChatGroup<T>[] {
  const groups: ChatGroup<T>[] = buckets.map((bucket) => ({ label: bucket.label, chats: [] }));
  for (const chat of chats) {
    const daysAgo = today.day - chatDay(chat.updatedAt, today.timeZone);
    groups[buckets.findIndex((bucket) => daysAgo <= bucket.maxDaysAgo)].chats.push(chat);
  }
  return groups.filter((group) => group.chats.length > 0);
}
