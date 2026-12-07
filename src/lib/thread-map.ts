export type Turn = { id: string; text: string };

/** The turn the reader is in: the last prompt whose top has crossed the anchor line. */
export function currentTurnIndex(tops: number[], anchor: number) {
  let current = 0;
  tops.forEach((top, index) => {
    if (top <= anchor) current = index;
  });
  return current;
}

/** Each turn runs from its prompt to the next prompt; it is visible while that span overlaps the viewport. */
export function visibleTurns(tops: number[], end: number, viewTop: number, viewBottom: number) {
  return tops.map((top, index) => {
    const bottom = tops[index + 1] ?? end;
    return bottom > viewTop && top < viewBottom;
  });
}

export function turnLabel(text: string) {
  return text.trim().split("\n")[0].slice(0, 120);
}

type ThreadMessage = { id: string; role: string; content: readonly { type: string; text?: string }[] };

/**
 * The thread's prompts as one string. A store selector that returns it gives the same value on every streamed token,
 * so the map renders again only when a prompt is added, removed, or edited.
 */
export function turnsKey(messages: readonly ThreadMessage[]) {
  return JSON.stringify(
    messages
      .filter((message) => message.role === "user")
      .map((message) => [message.id, turnLabel(message.content.map((part) => (part.type === "text" ? part.text ?? "" : "")).join(" "))]),
  );
}

export function turnsFromKey(key: string): Turn[] {
  return (JSON.parse(key) as [string, string][]).map(([id, text]) => ({ id, text }));
}

export type MapPosition = { current: number; visible: boolean[] };

export function samePosition(a: MapPosition, b: MapPosition) {
  return a.current === b.current && a.visible.length === b.visible.length && a.visible.every((shown, index) => shown === b.visible[index]);
}

type ShortcutKey = Pick<KeyboardEvent, "altKey" | "shiftKey" | "metaKey" | "ctrlKey" | "key" | "isComposing">;

/** The prompt index Alt+Arrow jumps to, or null when the key combination belongs to the page. */
export function shortcutTarget(event: ShortcutKey, current: number, count: number) {
  if (event.isComposing || !event.altKey || event.shiftKey || event.metaKey || event.ctrlKey) return null;
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return null;
  if (count <= 0) return null;
  return Math.max(0, Math.min(count - 1, current + (event.key === "ArrowUp" ? -1 : 1)));
}

/** A thread needs this many prompts before it gets a map. */
export const MIN_TURNS = 3;
