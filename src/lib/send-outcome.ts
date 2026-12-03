/**
 * What the browser knows about one new prompt it sent. Only two ends are certain without a reply: the request never
 * left, or the route answered that its chat does not hold the prompt. Every other failure leaves the prompt on the
 * thread, and an answer that settles the send leaves no state at all.
 */
export type SendOutcome =
  | { kind: "waiting"; replaces: string | null }
  | { kind: "sent"; replaces: string | null }
  | { kind: "unsent"; replaces: string | null }
  | { kind: "refused"; replaces: string | null; error: string };

export type SendEvent =
  | { type: "stopped" }
  | { type: "left" }
  | { type: "saved-nothing"; error: string }
  | { type: "settled" };

/**
 * A prompt to take off the thread and put back in the composer, with the server's reason when it refused. An edit
 * names the saved message it replaces, so the thread can return to that message's branch.
 */
export type TakeBack = { prompt: string; replaces: string | null; error: string | null };

/** The next state of one prompt, or null once the send is settled and the prompt stays where it is. */
export function nextSendOutcome(state: SendOutcome, event: SendEvent): SendOutcome | null {
  switch (event.type) {
    case "stopped":
      return state.kind === "waiting" ? { ...state, kind: "unsent" } : state;
    case "left":
      return state.kind === "waiting" ? { ...state, kind: "sent" } : state;
    case "saved-nothing":
      return state.kind === "sent" ? { ...state, kind: "refused", error: event.error } : state;
    case "settled":
      return null;
  }
}

function takeBackOf(prompt: string, state: SendOutcome): TakeBack | null {
  if (state.kind === "unsent") return { prompt, replaces: state.replaces, error: null };
  if (state.kind === "refused") return { prompt, replaces: state.replaces, error: state.error };
  return null;
}

export type SendOutcomes = ReturnType<typeof createSendOutcomes>;

/** One outcome per prompt id, so a request's answer can only change the prompt its own request carried. */
export function createSendOutcomes() {
  const outcomes = new Map<string, SendOutcome>();
  let handler: ((back: TakeBack) => void) | null = null;
  return {
    begin(prompt: string | null, replaces: string | null) {
      if (prompt !== null) outcomes.set(prompt, { kind: "waiting", replaces });
    },
    record(prompt: string | null, event: SendEvent) {
      const state = prompt === null ? undefined : outcomes.get(prompt);
      if (prompt === null || !state) return;
      const next = nextSendOutcome(state, event);
      if (next) outcomes.set(prompt, next);
      else outcomes.delete(prompt);
    },
    /** Called from the SDK's onFinish, which runs after an error or an abort too, before any later send can start. */
    finish() {
      for (const [prompt, state] of [...outcomes]) {
        const back = takeBackOf(prompt, state);
        if (!back) continue;
        outcomes.delete(prompt);
        handler?.(back);
      }
    },
    onTakeBack(next: (back: TakeBack) => void) {
      handler = next;
      return () => {
        if (handler === next) handler = null;
      };
    },
  };
}
