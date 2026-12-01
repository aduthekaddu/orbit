/** A saved chat mounts only its latest messages, and more as the reader scrolls up. */
export const WINDOW_MESSAGES = 12;
export const WINDOW_STEP = 12;

// A window starts on a prompt, so the first turn in it is whole and the thread map can tell which prompts are above it.
export function promptAtOrBefore(roles: readonly string[], index: number) {
  let start = Math.max(0, Math.min(index, roles.length - 1));
  while (start > 0 && roles[start] !== "user") start -= 1;
  return start;
}

/** The first mounted message when a chat opens. `hit` is the message a URL names, or -1. */
export function openingStart(roles: readonly string[], hit: number) {
  const latest = roles.length <= WINDOW_MESSAGES ? 0 : promptAtOrBefore(roles, roles.length - WINDOW_MESSAGES);
  if (hit < 0 || hit >= latest) return latest;
  return promptAtOrBefore(roles, hit - 2);
}

/** The first mounted message after the reader reaches the top of the window. */
export function earlierStart(roles: readonly string[], start: number) {
  return start <= 0 ? 0 : promptAtOrBefore(roles, start - WINDOW_STEP);
}

type Role = "user" | "assistant" | "system";

const ROLE_CODES: Record<Role, string> = { user: "u", assistant: "a", system: "s" };
const ROLES: Record<string, Role> = { u: "user", a: "assistant", s: "system" };

/** One string for a thread's messages, so a component can subscribe to the list without rendering on each streamed token. */
export function messageKey(messages: readonly { id: string; role: Role }[]) {
  return JSON.stringify(messages.map((message) => [ROLE_CODES[message.role], message.id]));
}

export function readMessageKey(key: string) {
  const entries = JSON.parse(key) as [string, string][];
  return { ids: entries.map(([, id]) => id), roles: entries.map(([code]) => ROLES[code]) };
}

/** The earliest of the messages a URL names that this thread holds, or -1. */
export function focusIndex(ids: readonly string[], wanted: readonly (string | null | undefined)[]) {
  const found = wanted.map((id) => (id ? ids.indexOf(id) : -1)).filter((index) => index >= 0);
  return found.length === 0 ? -1 : Math.min(...found);
}

/**
 * A thread grows at its end as the chat goes on, and a finished reply takes its saved id in place of the one it streamed
 * under. Any other change is another branch, or a reply swapped for a sibling that has more after it.
 */
export function branchChanged(before: readonly string[], after: readonly string[]) {
  const kept = before.length === after.length ? before.length - 1 : before.length;
  return after.length < kept || before.slice(0, kept).some((id, index) => after[index] !== id);
}
