// Cookies, not localStorage, so the server renders the sidebar as the browser will and nothing jumps on load.
export const SIDEBAR_COOKIE = "orbit-sidebar";
// The browser's time zone, so the server can group chats by the reader's days.
export const TIME_ZONE_COOKIE = "orbit-time-zone";

export function saveSidebarCookie(name: typeof SIDEBAR_COOKIE | typeof TIME_ZONE_COOKIE, value: string) {
  document.cookie = `${name}=${value}; path=/; max-age=31536000; samesite=lax`;
}

// IANA zone names run to about 30 characters.
const TIME_ZONE_MAX = 64;

/** The saved zone, or null when the cookie is missing or holds no zone this runtime knows. */
export function parseTimeZone(value: string | undefined): string | null {
  if (!value || value.length > TIME_ZONE_MAX) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
  return value;
}
