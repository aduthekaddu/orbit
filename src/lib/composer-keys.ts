type ComposerKey = Pick<KeyboardEvent, "key" | "shiftKey" | "isComposing">;

/** `stop` ends the reply on the server, as the Stop button does. `hold` swallows the key. `null` leaves it to the composer. */
export type ComposerKeyAction = "stop" | "hold" | null;

/**
 * What Escape and Enter do in the chat composer while a reply is running. The composer's own Escape only aborts the
 * browser's request, so the server would keep writing a reply the page no longer shows and refuse the next send. Its
 * own Enter adds a newline to a draft it cannot send yet.
 */
export function composerKeyAction(event: ComposerKey, reply: { running: boolean; canStop: boolean }): ComposerKeyAction {
  if (event.isComposing || !reply.running) return null;
  if (event.key === "Escape") return reply.canStop ? "stop" : "hold";
  if (event.key === "Enter" && !event.shiftKey) return "hold";
  return null;
}
