type ComposerKey = Pick<KeyboardEvent, "key" | "shiftKey" | "isComposing" | "keyCode">;

/**
 * `stop` ends the reply on the server, as the Stop button does. `cancel` takes back a send that has not left the
 * browser yet. `hold` swallows the key. `null` leaves it to the composer.
 */
export type ComposerKeyAction = "stop" | "cancel" | "hold" | null;

// A keydown that ends an IME composition can arrive after compositionend, with isComposing false and keyCode 229:
// the Enter that commits a candidate does in Safari. It belongs to the input method.
const composing = (event: ComposerKey) => event.isComposing || event.keyCode === 229;

/**
 * What Escape and Enter do in the chat composer. The composer's own Escape only aborts the browser's request, so
 * while a reply runs the server would keep writing a reply the page no longer shows and refuse the next send. Its
 * own Enter adds a newline to a draft it cannot send yet. Before the reply runs, Escape still takes back a send that
 * is preparing its attachments.
 */
export function composerKeyAction(event: ComposerKey, reply: { running: boolean; canStop: boolean; canCancel: boolean }): ComposerKeyAction {
  if (composing(event)) return null;
  if (!reply.running) return event.key === "Escape" && reply.canCancel ? "cancel" : null;
  if (event.key === "Escape") return reply.canStop ? "stop" : "hold";
  if (event.key === "Enter" && !event.shiftKey) return "hold";
  return null;
}
