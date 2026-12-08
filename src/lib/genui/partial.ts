import { FORBIDDEN_KEYS, MAX_NESTING, MAX_SPEC_CHARS } from "./admission";
import { isFigureType } from "./component-names";

/**
 * A reader for a `render_ui` call's arguments while they stream, ported from the prototype's parsePartial
 * (proto/figures/js/stream.js). It keeps only complete values: an array drops an element cut short, and a string or a
 * number still arriving is never returned, so a row never shows 12 before it becomes 125. It refuses a duplicate key in
 * one object, nesting past 12 and text over the spec cap, each with a SyntaxError that names the position.
 */
const CUT = Symbol("cut");
const LITERAL = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;

type Read = { value: unknown; complete: boolean };

class Reader {
  i = 0;
  complete = true;
  lastCut = false;
  depth = 0;

  constructor(readonly src: string, readonly watch?: { stopBefore(path: readonly string[]): boolean; read(path: readonly string[], value: unknown): void }) {
    if (src.length > MAX_SPEC_CHARS) throw new SyntaxError(`more than ${MAX_SPEC_CHARS.toLocaleString("en-US")} characters`);
  }

  ws() {
    while (this.i < this.src.length && " \t\n\r".includes(this.src[this.i])) this.i++;
  }

  end() {
    return this.i >= this.src.length;
  }

  cut() {
    this.complete = false;
    this.lastCut = true;
    this.i = this.src.length;
  }

  enter() {
    if (++this.depth > MAX_NESTING) throw new SyntaxError(`nested deeper than ${MAX_NESTING} levels at ${this.i}`);
  }

  value(path: readonly string[]): unknown {
    this.ws();
    if (this.end()) throw CUT;
    this.lastCut = false;
    const c = this.src[this.i];
    if (c === "{") return this.object(path);
    if (c === "[") return this.array(path);
    if (c === '"') return this.string();
    return this.literal();
  }

  string(): string {
    let j = this.i + 1;
    let out = "";
    while (j < this.src.length) {
      const ch = this.src[j];
      if (ch === '"') {
        this.i = j + 1;
        return out;
      }
      if (ch === "\\") {
        if (j + 1 >= this.src.length) throw CUT;
        const e = this.src[j + 1];
        if (e === "u") {
          if (j + 5 >= this.src.length) throw CUT;
          out += String.fromCharCode(parseInt(this.src.slice(j + 2, j + 6), 16));
          j += 6;
          continue;
        }
        out += ({ n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" } as Record<string, string>)[e] ?? e;
        j += 2;
        continue;
      }
      out += ch;
      j++;
    }
    throw CUT;
  }

  literal(): unknown {
    LITERAL.lastIndex = this.i;
    const match = LITERAL.exec(this.src);
    if (!match) {
      if (/^(-|t|tr|tru|f|fa|fal|fals|n|nu|nul)$/.test(this.src.slice(this.i))) throw CUT;
      throw new SyntaxError(`unexpected '${this.src[this.i]}' at ${this.i}`);
    }
    // A number may still grow, so one at the end of the text is not returned.
    if (this.i + match[0].length >= this.src.length) throw CUT;
    this.i += match[0].length;
    return JSON.parse(match[0]);
  }

  array(path: readonly string[]): unknown[] {
    this.enter();
    this.i++;
    const out: unknown[] = [];
    for (;;) {
      this.ws();
      if (this.end()) return this.close(out, true);
      if (this.src[this.i] === "]") {
        this.i++;
        return this.close(out, false);
      }
      let v: unknown;
      try {
        v = this.value(path);
      } catch (error) {
        if (error !== CUT) throw error;
        this.cut();
        return this.close(out, true);
      }
      if (this.lastCut) return this.close(out, true);
      out.push(v);
      this.ws();
      if (this.end()) return this.close(out, true);
      if (this.src[this.i] === ",") {
        this.i++;
        continue;
      }
      if (this.src[this.i] === "]") {
        this.i++;
        return this.close(out, false);
      }
      throw new SyntaxError(`expected , or ] at ${this.i}`);
    }
  }

  object(path: readonly string[]): Record<string, unknown> {
    this.enter();
    this.i++;
    const out: Record<string, unknown> = {};
    for (;;) {
      this.ws();
      if (this.end()) return this.close(out, true);
      if (this.src[this.i] === "}") {
        this.i++;
        return this.close(out, false);
      }
      const at = this.i;
      if (this.src[this.i] !== '"') throw new SyntaxError(`expected a key at ${this.i}`);
      let key: string;
      try {
        key = this.string();
      } catch (error) {
        if (error !== CUT) throw error;
        this.cut();
        return this.close(out, true);
      }
      if (Object.hasOwn(out, key)) throw new SyntaxError(`duplicate key '${key}' at ${at}`);
      this.ws();
      if (this.end()) return this.close(out, true);
      if (this.src[this.i] !== ":") throw new SyntaxError(`expected : at ${this.i}`);
      this.i++;
      if (this.watch?.stopBefore([...path, key])) throw new Stop();
      let v: unknown;
      try {
        v = this.value([...path, key]);
      } catch (error) {
        if (error !== CUT) throw error;
        this.cut();
        return this.close(out, true);
      }
      // A list still growing is kept with its complete items; a cut string or number is not.
      Object.defineProperty(out, key, { value: v, enumerable: true, configurable: true, writable: true });
      if (this.lastCut) return this.close(out, true);
      this.watch?.read([...path, key], v);
      this.ws();
      if (this.end()) return this.close(out, true);
      if (this.src[this.i] === ",") {
        this.i++;
        continue;
      }
      if (this.src[this.i] === "}") {
        this.i++;
        return this.close(out, false);
      }
      throw new SyntaxError(`expected , or } at ${this.i}`);
    }
  }

  close<T>(value: T, cut: boolean): T {
    this.depth--;
    if (cut) {
      this.complete = false;
      this.lastCut = true;
      this.i = this.src.length;
    } else this.lastCut = false;
    return value;
  }
}

class Stop extends Error {}

export function parsePartial(text: string): Read {
  const reader = new Reader(text);
  let value: unknown;
  try {
    value = reader.value([]);
  } catch (error) {
    if (error === CUT) return { value: undefined, complete: false };
    throw error;
  }
  reader.ws();
  return { value, complete: reader.complete && reader.end() };
}

/** The root element's type, and for a figure its kind and title, as far as they have arrived. */
export type Head = { root?: string; type?: string; kind?: string; title?: string };
/** `end` is where the read stopped: the text before it holds the whole head once `closed`. */
export type HeadRead = { head: Head; closed: boolean; end: number };

const HEAD_PROPS = new Set(["kind", "title", "v"]);

/**
 * Reads the head of a call from its arguments so far, and stops reading at the first field past it: a data field of
 * the root element's props, the end of its props, or, for a root that is not a figure, its type. Key order is a hint:
 * a head that arrives late is read at completion by the strict parse, never here.
 */
export function readHead(text: string): HeadRead {
  let root: string | undefined;
  let stopped = false;
  // What each element's head holds, by element key, as its fields complete. The root may arrive after its element.
  const seen = new Map<string, { type?: string; kind?: string; title?: string; done?: boolean }>();
  const of = (key: string) => seen.get(key) ?? seen.set(key, {}).get(key)!;
  const reader = new Reader(text, {
    read(path, value) {
      if (path.length === 1 && path[0] === "root" && typeof value === "string") root = value;
      if (path[0] === "elements" && path.length >= 3) {
        const element = of(path[1]);
        if (path.length === 3 && path[2] === "type" && typeof value === "string") element.type = value;
        if (path.length === 3 && path[2] === "props") element.done = true;
        if (path.length === 4 && path[2] === "props" && typeof value === "string") {
          if (path[3] === "kind") element.kind = value;
          if (path[3] === "title") element.title = value;
        }
      }
      // A root that is not a figure has no head past its type.
      const type = root === undefined ? undefined : seen.get(root)?.type;
      if (type === undefined || isFigureType(type)) return;
      stopped = true;
      throw new Stop();
    },
    stopBefore(path) {
      if (root === undefined || path.length !== 4 || path[0] !== "elements" || path[1] !== root || path[2] !== "props" || HEAD_PROPS.has(path[3])) return false;
      stopped = true;
      return true;
    },
  });
  try {
    reader.value([]);
  } catch (error) {
    if (!(error instanceof Stop) && error !== CUT) throw error;
  }
  const head: Head = {};
  const end = reader.i;
  if (root === undefined) return { head, closed: false, end };
  head.root = root;
  // A root that cannot name an element will be refused whole; it never gets a frame, and nothing more is read.
  if (FORBIDDEN_KEYS.has(root)) return { head, closed: true, end };
  const element = seen.get(root);
  if (element?.type === undefined) return { head, closed: false, end };
  head.type = element.type;
  if (element.kind !== undefined) head.kind = element.kind;
  if (element.title !== undefined) head.title = element.title;
  // A root that is not a figure has no frame to wait for, and a figure's head ends at its first data field or its props.
  return { head, closed: stopped || element.done === true || !isFigureType(element.type), end };
}
