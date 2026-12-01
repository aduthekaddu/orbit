/** A draft's address. It gets a chats row only when its first message commits. */
export function draftPath(id: string) {
  return `/c/${id}?new`;
}

/** Where `/` and the sidebar's home link go: the newest chat, or the given draft when there is none. */
export function homePath(chats: readonly { id: string }[], draftId: string) {
  return chats[0] ? `/c/${chats[0].id}` : draftPath(draftId);
}

/** A version 4 UUID from crypto.getRandomValues, because crypto.randomUUID needs a secure context and Orbit may be served over plain HTTP. */
export function newDraftId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
