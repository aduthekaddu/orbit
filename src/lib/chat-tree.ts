import type { UIMessage } from "ai";

export type StoredMessage = UIMessage & { parentId: string | null };

export function pathTo(messages: StoredMessage[], headId: string | null): StoredMessage[] {
  const byId = new Map(messages.map((message) => [message.id, message]));
  const path: StoredMessage[] = [];
  const seen = new Set<string>();
  let id = headId;
  while (id !== null) {
    const message = byId.get(id);
    if (!message || seen.has(id)) return [];
    seen.add(id);
    path.push(message);
    id = message.parentId;
  }
  return path.reverse();
}

// `messages` must be in creation order, as `messageRepository` returns them.
export function focusedHead(
  messages: readonly { id: string; parentId: string | null }[],
  storedHeadId: string | null,
  messageId: string | null | undefined,
): string | null {
  if (!messageId) return storedHeadId;
  const byId = new Map(messages.map((message) => [message.id, message]));
  if (!byId.has(messageId)) return storedHeadId;
  const seen = new Set<string>();
  let id: string | null = messageId;
  while (id !== null) {
    if (seen.has(id)) return storedHeadId;
    seen.add(id);
    const message = byId.get(id);
    if (!message) return storedHeadId;
    id = message.parentId;
  }
  const active = new Set<string>();
  const seenActive = new Set<string>();
  id = storedHeadId;
  while (id !== null && !seenActive.has(id)) {
    seenActive.add(id);
    active.add(id);
    id = byId.get(id)?.parentId ?? null;
  }
  if (active.has(messageId)) return storedHeadId;
  const below = new Set([messageId]);
  let head = messageId;
  for (const message of messages) {
    if (message.parentId === null || !below.has(message.parentId)) continue;
    below.add(message.id);
    head = message.id;
  }
  return head;
}

// `messages` must be in creation order. Returns every leaf but the head, oldest first, or none when the head has
// messages below it.
export function otherLeaves(
  messages: readonly { id: string; parentId: string | null }[],
  headId: string | null,
): string[] {
  const parents = new Set(messages.map((message) => message.parentId));
  if (headId === null || parents.has(headId)) return [];
  return messages.filter((message) => message.id !== headId && !parents.has(message.id)).map((message) => message.id);
}

export function isPath(messages: Pick<StoredMessage, "id" | "parentId">[], incoming: { id: string }[]): boolean {
  const byId = new Map(messages.map((message) => [message.id, message]));
  let parentId: string | null = null;
  const seen = new Set<string>();
  for (const message of incoming) {
    const saved = byId.get(message.id);
    if (!saved || saved.parentId !== parentId || seen.has(message.id)) return false;
    seen.add(message.id);
    parentId = message.id;
  }
  return true;
}

export function toRepository(messages: StoredMessage[], headId: string | null) {
  return {
    headId,
    messages: messages.map(({ parentId, ...message }) => ({ parentId, message })),
  };
}
