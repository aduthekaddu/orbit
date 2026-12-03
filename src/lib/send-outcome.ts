/**
 * What the browser knows about one new prompt it sent. Only two ends are certain without a reply: the request never
 * left, or the route answered that its chat does not hold the prompt. A request the page stopped after it left may or
 * may not have reached the server. Every other failure leaves the prompt on the thread, and an answer that settles the
 * send leaves no state at all. Each state keeps the prompt's text, so a chat that closed can still put it back.
 */
export type SendOutcome =
  | { kind: "waiting"; replaces: string | null; text: string }
  | { kind: "sent"; replaces: string | null; text: string }
  | { kind: "unsent"; replaces: string | null; text: string }
  | { kind: "refused"; replaces: string | null; text: string; error: string }
  | { kind: "cut"; replaces: string | null; text: string };

export type SendEvent =
  | { type: "stopped" }
  | { type: "left" }
  | { type: "saved-nothing"; error: string }
  | { type: "cut" }
  | { type: "settled" };

/**
 * A prompt to put back where the person writes. One the server saved nothing of leaves the thread for the composer, with
 * the server's reason when it refused, and an edit names the saved message it replaces so the thread can return to that
 * message's branch. One whose request the page stopped after it left may be saved, so only a closed chat takes it back.
 */
export type TakeBack =
  | { saved: "no"; prompt: string; replaces: string | null; error: string | null; text: string }
  | { saved: "maybe"; prompt: string; text: string };

/** The next state of one prompt, or null once the send is settled and the prompt stays where it is. */
export function nextSendOutcome(state: SendOutcome, event: SendEvent): SendOutcome | null {
  switch (event.type) {
    case "stopped":
      return state.kind === "waiting" ? { ...state, kind: "unsent" } : state;
    case "left":
      return state.kind === "waiting" ? { ...state, kind: "sent" } : state;
    case "saved-nothing":
      return state.kind === "sent" ? { ...state, kind: "refused", error: event.error } : state;
    case "cut":
      return state.kind === "sent" ? { ...state, kind: "cut" } : null;
    case "settled":
      return null;
  }
}

function takeBackOf(prompt: string, state: SendOutcome): TakeBack | null {
  if (state.kind === "unsent") return { saved: "no", prompt, replaces: state.replaces, error: null, text: state.text };
  if (state.kind === "refused") return { saved: "no", prompt, replaces: state.replaces, error: state.error, text: state.text };
  if (state.kind === "cut") return { saved: "maybe", prompt, text: state.text };
  return null;
}

export type SendOutcomes = ReturnType<typeof createSendOutcomes>;

/** One outcome per prompt id, so a request's answer can only change the prompt its own request carried. */
export function createSendOutcomes() {
  const outcomes = new Map<string, SendOutcome>();
  let composer: ((back: Extract<TakeBack, { saved: "no" }>) => void) | null = null;
  let closed: ((back: TakeBack) => void) | null = null;
  return {
    begin(prompt: string | null, replaces: string | null, text: string) {
      if (prompt !== null) outcomes.set(prompt, { kind: "waiting", replaces, text });
    },
    record(prompt: string | null, event: SendEvent) {
      const state = prompt === null ? undefined : outcomes.get(prompt);
      if (prompt === null || !state) return;
      const next = nextSendOutcome(state, event);
      if (next) outcomes.set(prompt, next);
      else outcomes.delete(prompt);
    },
    /**
     * Called from the SDK's onFinish, which runs after an error or an abort too, before any later send can start. An
     * open composer takes back what the server saved nothing of. Once the chat closed, everything goes to `afterClose`.
     */
    finish() {
      for (const [prompt, state] of [...outcomes]) {
        const back = takeBackOf(prompt, state);
        if (!back) continue;
        outcomes.delete(prompt);
        if (!composer) closed?.(back);
        else if (back.saved === "no") composer(back);
      }
    },
    onTakeBack(next: (back: Extract<TakeBack, { saved: "no" }>) => void) {
      composer = next;
      return () => {
        if (composer === next) composer = null;
      };
    },
    /** Where prompts go back once the chat's composer closed. */
    afterClose(next: (back: TakeBack) => void) {
      closed = next;
    },
  };
}
