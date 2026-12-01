/** A saved chat mounts only its latest messages, and more as the reader scrolls up. */
export const WINDOW_MESSAGES = 12;
export const WINDOW_STEP = 12;

// A window starts on a prompt, so the first turn in it is whole and the thread map can tell which prompts are above it.
export function promptAtOrBefore(roles: readonly string[], index: number) {
  let start = Math.max(0, Math.min(index, roles.length - 1));
  while (start > 0 && roles[start] !== "user") start -= 1;
  return start;
}

/** The first mounted message when a chat opens. `focusIndex` is a search hit, or -1. */
export function openingStart(roles: readonly string[], focusIndex: number) {
  const latest = roles.length <= WINDOW_MESSAGES ? 0 : promptAtOrBefore(roles, roles.length - WINDOW_MESSAGES);
  if (focusIndex < 0 || focusIndex >= latest) return latest;
  return promptAtOrBefore(roles, focusIndex - 2);
}

/** The first mounted message after the reader reaches the top of the window. */
export function earlierStart(roles: readonly string[], start: number) {
  return start <= 0 ? 0 : promptAtOrBefore(roles, start - WINDOW_STEP);
}
