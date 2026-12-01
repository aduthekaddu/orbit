Doc ID: orbit/adr-0004

# 0004. Save a reply stopped before any visible part as its Stopped mark alone

Status: Proposed (in PR #372, waiting for the owner)

## Context and problem

`finishChatReply` saved only a reply with visible content: text, reasoning or a tool part. A Stop before the first token saved nothing. The live reply showed no **Stopped** label, and a reload showed only the prompt, with no way to try again (#311). `ARCHITECTURE.md` said that a stop before visible content leaves the head on the saved prompt.

## Decision

When you stop a new reply (a send, a Retry or a Regenerate) before any visible part, the server saves the reply with one `data-reply-end` part whose reason is `stopped`. `onEnd` drops the invisible parts, such as an empty text part, so no empty text reaches the next turn's model. A Stop that lands before `streamText`, while the turn loads its tools, saves the same mark from the catch in `POST /api/chat` and streams the saved reply id.

A Continue keeps the reply it continues. A run that `DELETE /api/chats/[id]` discarded saves nothing. A provider failure before any visible part still saves nothing.

## Alternatives and why rejected

- Remove the empty reply from the live page and show **Retry** under the prompt: a reload could not show **Stopped**, because nothing is saved, and the page would need a new state.

## Consequences

- A live reply and a reload show the same turn: **Stopped** and **Regenerate**.
- A Regenerate stopped this early saves an empty **Stopped** sibling, and the chat opens on it. The earlier replies stay as siblings.
- The model never sees the marker-only reply, because `convertToModelMessages` leaves out data parts.
- `docs/architecture/ChatTurn.tla` stores the status `stopped` for this row. No model rule fails yet if this saving is switched off.
