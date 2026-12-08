/**
 * Reads the head of a `render_ui` call while its arguments stream: the root element's `type`, and its `kind` and
 * `title`. Scaffold: reads nothing.
 */
export type Head = { root?: string; type?: string; kind?: string; title?: string };
export type HeadRead = { head: Head; closed: boolean };

export function readHead(_text: string): HeadRead {
  return { head: {}, closed: false };
}

export function parsePartial(_text: string): { value: unknown; complete: boolean } {
  return { value: undefined, complete: false };
}
