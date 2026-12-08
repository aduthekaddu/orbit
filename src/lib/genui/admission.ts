import { COMPONENT_TYPES } from "./component-names";
import { quoted } from "./quote";

/**
 * The one gate every `render_ui` spec passes before any schema reads it: from a model's tool call (`new`), from a stored
 * message or a share (`stored`). Pure, no zod, never throws, and it reads the input once with explicit stacks, so a deep
 * or wide input costs a bounded walk. The first failure is the one line returned.
 */
export type AdmissionProfile = "new" | "stored";

export const MAX_SPEC_CHARS = 100_000;
/** A stored spec may be as large as a share snapshot. */
export const MAX_STORED_CHARS = 5 * 1024 * 1024;
export const MAX_NESTING = 12;
export const MAX_SPEC_ELEMENTS = 2_000;
export const MAX_CHILD_REFS = 4_000;
export const MAX_CHILDREN = 200;
export const MAX_DEPTH = 8;
/** A child two parents share is drawn under both, so a small spec can double what it draws at every level (#407). */
export const MAX_DRAWN = 500;
const MAX_TYPE_CHARS = 40;
const MAX_KEY_CHARS = 80;
/** Names that reach Object.prototype when used as keys (#402). */
export const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(["constructor", "__proto__", "prototype"]);
const KNOWN_TYPES = new Set(COMPONENT_TYPES);

/**
 * What each profile holds a spec to. A model's call meets every bound. A stored reply was written by code with no tree
 * bounds, so it keeps only those that stop runaway work: its size, its nesting, loops on the path it draws, and at most
 * the 2,000 elements drawn that the old tool let a view hold (#411). What the code before figures drew still draws; a
 * view that shares children until it draws thousands (#407) does not. `null` is no bound.
 */
type Limits = {
  chars: number;
  elements: number | null;
  refs: number | null;
  children: number | null;
  keyChars: number | null;
  depth: number | null;
  drawn: number;
  repeat: "refused" | "kept";
  /** Whether a loop among elements the root never reaches is refused. Nothing walks them, so a stored reply keeps one. */
  loops: "every" | "drawn";
};

const LIMITS: Record<AdmissionProfile, Limits> = {
  new: { chars: MAX_SPEC_CHARS, elements: MAX_SPEC_ELEMENTS, refs: MAX_CHILD_REFS, children: MAX_CHILDREN, keyChars: MAX_KEY_CHARS, depth: MAX_DEPTH, drawn: MAX_DRAWN, repeat: "refused", loops: "every" },
  stored: { chars: MAX_STORED_CHARS, elements: null, refs: null, children: null, keyChars: null, depth: null, drawn: MAX_SPEC_ELEMENTS, repeat: "kept", loops: "drawn" },
};

const count = (value: number) => value.toLocaleString("en-US");

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function kindOf(value: unknown) {
  return value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
}

type Open = { value: unknown[] | Record<string, unknown>; keys: string[] | null; next: number; depth: number };

/**
 * Counts characters as the plan does (key and string lengths, 8 per number), plus 2 for each object or list and 1 for
 * each of its entries, and nesting, stopping at the caps. A list is charged for every entry before any is read, so a
 * long list over the cap costs one step, and an open list is read where it stands, never copied onto the stack.
 */
function sizeIssue(input: unknown, cap: number): string | null {
  let chars = 0;
  const open: Open[] = [];
  const visit = (value: unknown, depth: number): string | null => {
    if (typeof value === "string") chars += value.length;
    else if (typeof value === "number" || typeof value === "boolean" || value === null) chars += 8;
    else if (typeof value === "object") {
      if (depth > MAX_NESTING) return `spec: nested deeper than ${MAX_NESTING} levels`;
      const keys = Array.isArray(value) ? null : Object.keys(value);
      chars += 2 + (keys ?? (value as unknown[])).length;
      open.push({ value: value as Open["value"], keys, next: 0, depth });
    }
    return chars > cap ? `spec: more than ${count(cap)} characters` : null;
  };
  let issue = visit(input, 1);
  while (issue === null && open.length > 0) {
    const top = open[open.length - 1];
    if (top.next >= (top.keys ?? (top.value as unknown[])).length) {
      open.pop();
      continue;
    }
    const at = top.next++;
    if (top.keys === null) issue = visit((top.value as unknown[])[at], top.depth + 1);
    else {
      chars += top.keys[at].length;
      issue = visit((top.value as Record<string, unknown>)[top.keys[at]], top.depth + 1);
    }
  }
  return issue;
}

type Element = { type: string; children: string[]; repeat: boolean };

function readElement(key: string, value: unknown, limits: Limits): Element | string {
  if (FORBIDDEN_KEYS.has(key)) return `elements.${key}: '${key}' cannot name an element`;
  if (limits.keyChars !== null && key.length > limits.keyChars) return `elements: a key longer than ${limits.keyChars} characters`;
  if (!isPlainObject(value)) return `elements.${key}: not an element`;
  const { type, props, children, repeat } = value;
  if (typeof type !== "string" || type.length === 0 || type.length > MAX_TYPE_CHARS) return `elements.${key}.type: expected a component name of at most ${MAX_TYPE_CHARS} characters`;
  if (!isPlainObject(props)) return `elements.${key}.props: expected an object of props`;
  if (repeat !== undefined && limits.repeat === "refused") return `elements.${key}.repeat: a view has no list to repeat over`;
  if (children !== undefined && !Array.isArray(children)) return `elements.${key}.children: expected a list of element keys`;
  const list = (children ?? []) as unknown[];
  if (limits.children !== null && list.length > limits.children) return `elements.${key}.children: ${count(list.length)} children, more than the ${limits.children} one element can hold`;
  for (const child of list) {
    if (typeof child !== "string" || child.length === 0 || (limits.keyChars !== null && child.length > limits.keyChars)) {
      return `elements.${key}.children: expected element keys${limits.keyChars === null ? "" : ` of at most ${limits.keyChars} characters`}`;
    }
  }
  return { type, children: list as string[], repeat: repeat !== undefined };
}

const loop = (key: string, path: string[], child: string) =>
  `elements.${key}.children: ${child} is an ancestor of its own child (${[...path.slice(path.indexOf(child)), child].join(" > ")})`;

/**
 * Cycle, depth and expanded nodes in one walk from the root. A child is walked once (memoized), and its longest path
 * and its drawn count are kept, so a node reached first by a short path still counts its longest one, and a child two
 * parents share counts once per parent. Counts are clamped one past the cap, so the sums stay small. Returns the first
 * failure, or the keys the root reaches.
 */
function treeIssue(root: string, elements: Map<string, Element>, limits: Limits): string | ReadonlySet<string> {
  const drawn = new Map<string, number>();
  const depth = new Map<string, number>();
  const open = new Set<string>();
  const path: string[] = [];
  const stack: { key: string; next: number }[] = [{ key: root, next: 0 }];
  const tooDeep = `spec: nested elements deeper than ${limits.depth}`;
  const tooMany = `spec: more than the ${count(limits.drawn)} a view can draw`;
  open.add(root);
  path.push(root);
  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    const element = elements.get(frame.key)!;
    // A stored repeat draws no rows, so its children are never drawn (validateDrawn empties them).
    const children = element.repeat ? [] : element.children;
    if (frame.next < children.length) {
      const child = children[frame.next++];
      if (open.has(child)) return loop(frame.key, path, child);
      if (drawn.has(child)) continue;
      open.add(child);
      path.push(child);
      stack.push({ key: child, next: 0 });
      if (limits.depth !== null && path.length > limits.depth) return tooDeep;
      // Each element on the path is drawn, so a path longer than the cap draws more than it.
      if (path.length > limits.drawn) return tooMany;
      continue;
    }
    let total = 1;
    let longest = 0;
    for (const child of children) {
      total = Math.min(limits.drawn + 1, total + (drawn.get(child) ?? 0));
      longest = Math.max(longest, depth.get(child) ?? 0);
    }
    drawn.set(frame.key, total);
    depth.set(frame.key, longest + 1);
    if (limits.depth !== null && longest + path.length > limits.depth) return tooDeep;
    if (total > limits.drawn) return tooMany;
    stack.pop();
    path.pop();
    open.delete(frame.key);
  }
  return new Set(drawn.keys());
}

/** A loop among the elements the root never reaches. None of them is drawn, but a model's call is refused for one. */
function unreachedLoop(elements: Map<string, Element>, reached: ReadonlySet<string>): string | null {
  const done = new Set(reached);
  for (const start of elements.keys()) {
    if (done.has(start)) continue;
    const open = new Set([start]);
    const path = [start];
    const stack = [{ key: start, next: 0 }];
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      const { children } = elements.get(frame.key)!;
      if (frame.next < children.length) {
        const child = children[frame.next++];
        if (open.has(child)) return loop(frame.key, path, child);
        if (done.has(child)) continue;
        open.add(child);
        path.push(child);
        stack.push({ key: child, next: 0 });
        continue;
      }
      stack.pop();
      path.pop();
      open.delete(frame.key);
      done.add(frame.key);
    }
  }
  return null;
}

function gate(input: unknown, limits: Limits): string | null {
  if (!isPlainObject(input)) return "spec: expected an object with root and elements";
  const { root, elements } = input;
  if (!isPlainObject(elements)) return `elements: expected an object of elements, not ${kindOf(elements)}`;
  if (typeof root !== "string" || root.length === 0) return "root: expected the key of an element";
  const size = sizeIssue(input, limits.chars);
  if (size) return size;
  const keys = Object.keys(elements);
  if (limits.elements !== null && keys.length > limits.elements) return `elements: ${count(keys.length)} elements, more than the ${count(limits.elements)} a view can hold`;
  const read = new Map<string, Element>();
  let refs = 0;
  for (const key of keys) {
    const element = readElement(key, elements[key], limits);
    if (typeof element === "string") return element;
    refs += element.children.length;
    read.set(key, element);
  }
  if (FORBIDDEN_KEYS.has(root) || !Object.hasOwn(elements, root)) return `root: ${quoted(root)} is not an element`;
  for (const [key, element] of read) {
    for (const child of element.children) {
      if (FORBIDDEN_KEYS.has(child) || !Object.hasOwn(elements, child)) return `elements.${key}.children: ${quoted(child)} is not an element`;
    }
  }
  if (limits.refs !== null && refs > limits.refs) return `elements: ${count(refs)} child references, more than the ${count(limits.refs)} a view can hold`;
  for (const [key, element] of read) {
    if (FORBIDDEN_KEYS.has(element.type) || !KNOWN_TYPES.has(element.type)) return `elements.${key}.type: unknown component ${element.type}`;
  }
  const reached = treeIssue(root, read, limits);
  if (typeof reached === "string") return reached;
  return limits.loops === "every" ? unreachedLoop(read, reached) : null;
}

export function admitSpec(input: unknown, profile: AdmissionProfile): string | null {
  try {
    return gate(input, LIMITS[profile]);
  } catch {
    return "spec: could not be read";
  }
}

/** How many elements a view draws, counting a child once per parent that shows it. */
export function drawnCount({ root, elements }: { root: string; elements: Record<string, { children?: string[] }> }): number {
  const counts = new Map<string, number>();
  const visit = (key: string): number => {
    const known = counts.get(key);
    if (known !== undefined) return known;
    const total = (elements[key]?.children ?? []).reduce((sum, child) => Math.min(MAX_DRAWN + 1, sum + visit(child)), 1);
    counts.set(key, total);
    return total;
  };
  return visit(root);
}
