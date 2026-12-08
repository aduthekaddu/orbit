// A refusal names what the model wrote, so its retry can fix it, but never repeats a long input back: a figure's own
// checks run after zod has recorded a field's length issue, and a reference is checked before any length.

/** The most of a model-written name a refusal repeats: the length of the longest id. */
const MOST = 40;

/** A model-written name as a refusal shows it: whole up to 40 characters, then cut with "…". */
export function shortName(value: unknown) {
  const text = String(value);
  if (text.length <= MOST) return text;
  const head = text.slice(0, MOST);
  return `${/[\uD800-\uDBFF]$/.test(head) ? head.slice(0, -1) : head}…`;
}

/** A model-written name in quotes, at most 40 characters of it. */
export const quoted = (value: unknown) => `'${shortName(value)}'`;
