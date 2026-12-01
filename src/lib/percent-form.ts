// A key as it reads when any of its characters is percent-encoded, once or twice, in either hex case. It is matched in
// the text as written, so a "%" just before the key cannot shift where a decoder starts each escape. A form writes a
// space as "+", and a second encoding turns that "+" into "%2B".

const hexDigits = (nibble: number) => {
  const digit = nibble.toString(16);
  return digit === digit.toUpperCase() ? digit : digit + digit.toUpperCase();
};

type Spelling = { literals: string[]; escapes: number[][] };

function spellingOf(ch: string): Spelling {
  const bytes = Array.from(Buffer.from(ch, "utf8"));
  if (ch === " ") return { literals: [" ", "+"], escapes: [[0x20], [0x2b]] };
  return { literals: [ch], escapes: [bytes] };
}

function patternOf(secret: string): RegExp {
  const hex = (byte: number) => byte.toString(16).padStart(2, "0").replace(/[a-f]/g, (digit) => `[${digit}${digit.toUpperCase()}]`);
  const chars = Array.from(secret, (ch) => {
    const { literals, escapes } = spellingOf(ch);
    const written = literals.map((literal) => literal.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"));
    const escaped = escapes.map((bytes) => bytes.map((byte) => `%(?:25)?${hex(byte)}`).join(""));
    return `(?:${[...written, ...escaped].join("|")})`;
  });
  return new RegExp(chars.join(""), "g");
}

// The nondeterministic automaton for the same pattern, one slot of states per character of the key. The states between
// slots are numbered first, so the states a long near match keeps reachable are a few runs of numbers.
type Edge = { on: string; to: number };

function automatonOf(secret: string): { edges: Edge[][]; accept: number; longest: number } {
  const chars = Array.from(secret);
  const edges: Edge[][] = Array.from({ length: chars.length + 1 }, () => []);
  const node = () => edges.push([]) - 1;
  const link = (from: number, to: number, on: string) => edges[from].push({ on, to });
  let longest = 0;
  chars.forEach((ch, at) => {
    const entry = at;
    const exit = at + 1;
    const { literals, escapes } = spellingOf(ch);
    let slot = 0;
    for (const literal of literals) {
      slot = Math.max(slot, literal.length);
      let from = entry;
      for (let i = 0; i < literal.length; i++) {
        const to = i === literal.length - 1 ? exit : node();
        link(from, to, literal[i]);
        from = to;
      }
    }
    for (const bytes of escapes) {
      slot = Math.max(slot, 5 * bytes.length);
      let from = entry;
      bytes.forEach((byte, index) => {
        const to = index === bytes.length - 1 ? exit : node();
        const percent = node();
        const two = node();
        const five = node();
        const high = node();
        link(from, percent, "%");
        link(percent, two, "2");
        link(two, five, "5");
        link(five, high, hexDigits(byte >> 4));
        link(percent, high, hexDigits(byte >> 4));
        link(high, to, hexDigits(byte & 15));
        from = to;
      });
    }
    longest += slot;
  });
  return { edges, accept: chars.length, longest };
}

const MATCHED = -1;
// Past this many node numbers kept in memoised states, they are dropped and built again as the text needs them.
const MAX_CACHED_NODES = 1 << 24;
// A text this short against a key this long is searched with the pattern alone. It runs natively, and at this size its
// worst case, a long near match at every position, is still short.
const DIRECT_WORK = 200_000;

// Searches a text for the key. The pattern, tried at each position, takes time in the text times the key when a long
// run of the text nearly matches the key at every position. For a long text, a memoised automaton finds where matches
// end in time that grows with the text, and the pattern then runs only on the short stretch before each end.
export class PercentForm {
  readonly #pattern: RegExp;
  readonly #secret: string;
  readonly #direct: number;
  #automaton: ReturnType<typeof automatonOf> | undefined;
  #sets: Int32Array[] = [];
  #marks: Int32Array | undefined;
  #generation = 0;
  #steps: Map<number, number>[] = [];
  #known = new Map<string, number>();
  #cached = 0;

  constructor(secret: string, directWork = DIRECT_WORK) {
    this.#secret = secret;
    this.#pattern = patternOf(secret);
    this.#direct = Math.floor(directWork / Math.max(1, secret.length));
  }

  test(src: string): boolean {
    if (src.length <= this.#direct) {
      this.#pattern.lastIndex = 0;
      return this.#pattern.test(src);
    }
    return this.#ends(src, true).length > 0;
  }

  forEachMatch(src: string, onMatch: (at: number, length: number) => void) {
    const pattern = this.#pattern;
    if (src.length <= this.#direct) {
      pattern.lastIndex = 0;
      for (let found = pattern.exec(src); found; found = pattern.exec(src)) onMatch(found.index, found[0].length);
      return;
    }
    const reach = this.#build().longest;
    let resume = 0;
    for (const end of this.#ends(src, false)) {
      const from = Math.max(resume, end - reach);
      pattern.lastIndex = 0;
      const found = pattern.exec(src.slice(from, end));
      if (found) onMatch(from + found.index, found[0].length);
      else onMatch(from, end - from);
      resume = end;
    }
  }

  #build() {
    this.#automaton ??= automatonOf(this.#secret);
    return this.#automaton;
  }

  #forget() {
    this.#sets = [];
    this.#steps = [];
    this.#known = new Map();
    this.#cached = 0;
  }

  // A state is the set of automaton states a match may have reached, kept as runs of consecutive numbers.
  #intern(ids: readonly number[]): number {
    const runs: number[] = [];
    for (const id of ids) {
      if (runs.length > 0 && id === runs[runs.length - 1] + 1) runs[runs.length - 1] = id;
      else runs.push(id, id);
    }
    const key = runs.join(",");
    let state = this.#known.get(key);
    if (state === undefined) {
      state = this.#sets.length;
      this.#sets.push(Int32Array.from(runs));
      this.#steps.push(new Map());
      this.#known.set(key, state);
      this.#cached += runs.length + 1;
    }
    return state;
  }

  #expand(runs: Int32Array): number[] {
    const ids: number[] = [];
    for (let r = 0; r < runs.length; r += 2) for (let id = runs[r]; id <= runs[r + 1]; id++) ids.push(id);
    return ids;
  }

  // The state after one character, from the states that a match may have reached or may start from here.
  #step(state: number, code: number): number {
    const { edges, accept } = this.#build();
    const marks = (this.#marks ??= new Int32Array(edges.length));
    const ch = String.fromCharCode(code);
    const generation = ++this.#generation;
    const next: number[] = [];
    let ordered = true;
    let matched = false;
    const visit = (from: number) => {
      for (const edge of edges[from]) {
        if (edge.on.length === 1 ? edge.on !== ch : !edge.on.includes(ch)) continue;
        if (edge.to === accept) matched = true;
        else if (marks[edge.to] !== generation) {
          marks[edge.to] = generation;
          if (next.length > 0 && edge.to < next[next.length - 1]) ordered = false;
          next.push(edge.to);
        }
      }
    };
    visit(0);
    const runs = this.#sets[state];
    for (let r = 0; r < runs.length && !matched; r += 2) for (let id = runs[r]; id <= runs[r + 1]; id++) visit(id);
    if (matched) {
      this.#steps[state].set(code, MATCHED);
      return MATCHED;
    }
    if (!ordered) next.sort((a, b) => a - b);
    const id = this.#intern(next);
    this.#steps[state].set(code, id);
    return id;
  }

  // Where matches end, each search starting again where the last match ended.
  #ends(src: string, first: boolean): number[] {
    const ends: number[] = [];
    this.#forget();
    let state = this.#intern([]);
    for (let i = 0; i < src.length; i++) {
      const code = src.charCodeAt(i);
      let next = this.#steps[state].get(code);
      if (next === undefined) {
        if (this.#cached > MAX_CACHED_NODES) {
          const kept = this.#expand(this.#sets[state]);
          this.#forget();
          state = this.#intern(kept);
        }
        next = this.#step(state, code);
      }
      if (next === MATCHED) {
        ends.push(i + 1);
        if (first) return ends;
        state = this.#intern([]);
      } else {
        state = next;
      }
    }
    return ends;
  }
}
