import { FORBIDDEN_KEYS, MAX_NESTING } from "./admission";
import { isFigureType } from "./component-names";

/**
 * The head of a `render_ui` call while its arguments stream: the root element's type, and for a figure its kind and
 * title. The scan keeps its place between chunks, so each character is read once, and it builds no value but the
 * head's own short strings. A string or a number still arriving is never returned, so a title never shows "Bal"
 * before it becomes "Balance". The text is the browser's re-encoding of the decoded call (assistant-ui writes back what
 * the AI SDK decoded), so it repeats no key; when it changes before the scan's place, the scan starts over.
 */
export type Head = { root?: string; type?: string; kind?: string; title?: string };
/**
 * `closed`: the head is whole, and the text before `end` holds it. `unreadable`: the text is not JSON or nests past
 * 12, so nothing more is read.
 */
export type HeadRead = { head: Head; closed: boolean; end: number; unreadable: boolean };

/** The longest head string kept: a title is at most 80 characters, a type 40, an element key 80. */
const MAX_HEAD_STRING = 120;
const HEAD_PROPS = new Set(["kind", "title", "v"]);

type Frame = { array: boolean; key: string; expect: "key" | "colon" | "value" | "comma"; empty: boolean };
type Token = { kind: "string" | "literal"; start: number; escaped: boolean; keep: boolean; isKey: boolean };
type ElementHead = { type?: string; kind?: string; title?: string; done?: boolean };

export type HeadScan = {
  /** The last text read, and the place the scan reached in it. */
  text: string;
  pos: number;
  stack: Frame[];
  token: Token | null;
  root: string | undefined;
  elements: Map<string, ElementHead>;
  ended: "head" | "unreadable" | "complete" | null;
  /** Characters read in all, across chunks. */
  scanned: number;
};

export function newHeadScan(): HeadScan {
  return { text: "", pos: 0, stack: [], token: null, root: undefined, elements: new Map(), ended: null, scanned: 0 };
}

const pathOf = (stack: Frame[]) => stack.map((frame) => frame.key);
/** Whether a string at this path is part of the head, so its text is kept. */
const keeps = (path: string[]) =>
  (path.length === 1 && path[0] === "root") ||
  (path.length === 3 && path[0] === "elements" && path[2] === "type") ||
  (path.length === 4 && path[0] === "elements" && path[2] === "props" && (path[3] === "kind" || path[3] === "title"));

function arrived(scan: HeadScan, path: string[], value: string | null) {
  if (path.length === 1 && path[0] === "root" && value !== null) scan.root = value;
  if (path[0] !== "elements" || path.length < 3) return;
  const target = scan.elements.get(path[1]) ?? scan.elements.set(path[1], {}).get(path[1])!;
  if (path.length === 3 && path[2] === "type" && value !== null) target.type = value;
  if (path.length === 3 && path[2] === "props") target.done = true;
  if (path.length === 4 && path[2] === "props" && value !== null) {
    if (path[3] === "kind") target.kind = value;
    if (path[3] === "title") target.title = value;
  }
}

/** Whether the head is whole: a root that cannot name an element, a root that is not a figure, or a figure's props done. */
function whole(scan: HeadScan) {
  if (scan.root === undefined) return false;
  if (FORBIDDEN_KEYS.has(scan.root)) return true;
  const root = scan.elements.get(scan.root);
  return root?.type !== undefined && (root.done === true || !isFigureType(root.type));
}

function headOf(scan: HeadScan): HeadRead {
  const head: Head = {};
  const read = { head, closed: false, end: scan.pos, unreadable: scan.ended === "unreadable" };
  if (scan.root === undefined) return read;
  head.root = scan.root;
  // A root that cannot name an element will be refused whole; it never gets a frame, and nothing more is read.
  if (FORBIDDEN_KEYS.has(scan.root)) return { ...read, closed: true };
  const root = scan.elements.get(scan.root);
  if (root?.type === undefined) return read;
  head.type = root.type;
  if (root.kind !== undefined) head.kind = root.kind;
  if (root.title !== undefined) head.title = root.title;
  return { ...read, closed: scan.ended === "head" || whole(scan) };
}

/**
 * Reads `text` on from where the last read stopped, when it goes on from the text read before, else from its start.
 * Returns the head so far. Never throws.
 */
export function scanHead(scan: HeadScan, text: string): HeadRead {
  const token = scan.token;
  // A literal cut at the end is read again from its start: the decoded call can write it differently once whole.
  const from = token?.kind === "literal" ? token.start : scan.pos;
  // The text before that place must be as it was, all of it: a key the model sent twice rewrites text far behind it.
  if (text.length < from || !text.startsWith(scan.text.slice(0, from))) {
    Object.assign(scan, { ...newHeadScan(), scanned: scan.scanned });
  }
  if (scan.ended) return headOf(scan);
  let i = scan.pos;
  if (scan.token?.kind === "literal") {
    i = scan.token.start;
    scan.token = null;
  }
  const start = i;
  let stoppedAt: number | null = null;
  const stop = (why: NonNullable<HeadScan["ended"]>, at: number) => {
    scan.ended = why;
    stoppedAt = at;
  };
  for (; i < text.length && !scan.ended; i++) {
    const c = text[i];
    const top = scan.stack.at(-1);
    const current = scan.token;
    if (current?.kind === "string") {
      if (current.escaped) current.escaped = false;
      else if (c === "\\") current.escaped = true;
      else if (c === '"') {
        scan.token = null;
        const raw = text.slice(current.start, i + 1);
        let value: string | null = null;
        if (current.keep && raw.length <= MAX_HEAD_STRING + 2) {
          try {
            value = JSON.parse(raw) as string;
          } catch {
            // The scan accepts any character after a backslash and any character in a string, so a bad escape or a raw control character is found here.
            stop("unreadable", i);
            continue;
          }
        }
        if (current.isKey) {
          top!.key = value ?? raw.slice(1, -1);
          top!.expect = "colon";
        } else {
          arrived(scan, pathOf(scan.stack), value);
          top!.expect = "comma";
          if (whole(scan)) stop("head", i + 1);
        }
      }
      continue;
    }
    if (current?.kind === "literal") {
      if (/[0-9a-zA-Z.+-]/.test(c)) continue;
      scan.token = null;
      top!.expect = "comma";
    }
    if (c === " " || c === "\n" || c === "\r" || c === "\t") continue;
    if (!top) {
      if (c === "{") scan.stack.push({ array: false, key: "", expect: "key", empty: true });
      else stop("unreadable", i);
      continue;
    }
    if (top.expect === "colon") {
      if (c !== ":") {
        stop("unreadable", i);
        continue;
      }
      top.expect = "value";
      // The head ends at the root's first data field: nothing past it is read.
      const path = pathOf(scan.stack);
      if (path.length === 4 && path[0] === "elements" && path[1] === scan.root && path[2] === "props" && !HEAD_PROPS.has(path[3])) stop("head", i + 1);
      continue;
    }
    const closes = c === (top.array ? "]" : "}");
    if (top.expect === "comma" || (closes && top.empty)) {
      if (c === "," && top.expect === "comma") {
        top.expect = top.array ? "value" : "key";
        continue;
      }
      if (!closes) {
        stop("unreadable", i);
        continue;
      }
      scan.stack.pop();
      const parent = scan.stack.at(-1);
      if (!parent) {
        stop("complete", i + 1);
        continue;
      }
      arrived(scan, pathOf(scan.stack), null);
      parent.expect = "comma";
      if (whole(scan)) stop("head", i + 1);
      continue;
    }
    top.empty = false;
    if (top.expect === "key") {
      if (c === '"') scan.token = { kind: "string", start: i, escaped: false, keep: true, isKey: true };
      else stop("unreadable", i);
      continue;
    }
    // A value starts.
    if (c === "{" || c === "[") {
      if (scan.stack.length >= MAX_NESTING) stop("unreadable", i);
      else scan.stack.push({ array: c === "[", key: "", expect: c === "[" ? "value" : "key", empty: true });
    } else if (c === '"') scan.token = { kind: "string", start: i, escaped: false, keep: keeps(pathOf(scan.stack)), isKey: false };
    else if (/[-0-9tfn]/.test(c)) scan.token = { kind: "literal", start: i, escaped: false, keep: false, isKey: false };
    else stop("unreadable", i);
  }
  const reached = stoppedAt ?? Math.min(i, text.length);
  scan.scanned += Math.max(0, reached - start);
  scan.pos = reached;
  scan.text = text;
  return headOf(scan);
}

/** The head of a whole or cut call, read in one pass. */
export function readHead(text: string): HeadRead {
  return scanHead(newHeadScan(), text);
}
