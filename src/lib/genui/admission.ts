import { COMPONENT_TYPES } from "./component-names";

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

const count = (value: number) => value.toLocaleString("en-US");

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function kindOf(value: unknown) {
  return value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
}

/** Counts characters as the plan does (key and string lengths, 8 per number) and nesting, stopping at the caps. */
function sizeIssue(input: unknown, cap: number): string | null {
  let chars = 0;
  const stack: [unknown, number][] = [[input, 1]];
  while (stack.length > 0) {
    const [value, depth] = stack.pop()!;
    if (typeof value === "string") chars += value.length;
    else if (typeof value === "number" || typeof value === "boolean" || value === null) chars += 8;
    else if (Array.isArray(value)) {
      if (depth > MAX_NESTING) return `spec: nested deeper than ${MAX_NESTING} levels`;
      for (const item of value) stack.push([item, depth + 1]);
    } else if (typeof value === "object") {
      if (depth > MAX_NESTING) return `spec: nested deeper than ${MAX_NESTING} levels`;
      for (const key of Object.keys(value)) {
        chars += key.length;
        stack.push([(value as Record<string, unknown>)[key], depth + 1]);
      }
    }
    if (chars > cap) return `spec: more than ${count(cap)} characters`;
  }
  return null;
}

type Element = { type: string; children: string[]; repeat: boolean };

function readElement(key: string, value: unknown, profile: AdmissionProfile): Element | string {
  if (FORBIDDEN_KEYS.has(key)) return `elements.${key}: '${key}' cannot name an element`;
  if (key.length > MAX_KEY_CHARS) return `elements: a key longer than ${MAX_KEY_CHARS} characters`;
  if (!isPlainObject(value)) return `elements.${key}: not an element`;
  const { type, props, children, repeat } = value;
  if (typeof type !== "string" || type.length === 0 || type.length > MAX_TYPE_CHARS) return `elements.${key}.type: expected a component name of at most ${MAX_TYPE_CHARS} characters`;
  if (!isPlainObject(props)) return `elements.${key}.props: expected an object of props`;
  if (repeat !== undefined && profile === "new") return `elements.${key}.repeat: a view has no list to repeat over`;
  if (children !== undefined && !Array.isArray(children)) return `elements.${key}.children: expected a list of element keys`;
  const list = (children ?? []) as unknown[];
  if (list.length > MAX_CHILDREN) return `elements.${key}.children: ${count(list.length)} children, more than the ${MAX_CHILDREN} one element can hold`;
  for (const child of list) {
    if (typeof child !== "string" || child.length === 0 || child.length > MAX_KEY_CHARS) return `elements.${key}.children: expected keys of at most ${MAX_KEY_CHARS} characters`;
  }
  return { type, children: list as string[], repeat: repeat !== undefined };
}

/**
 * Cycle, depth and expanded nodes in one walk from the root. A child is walked once (memoized), and its longest path
 * and its drawn count are kept, so a node reached first by a short path still counts its longest one, and a child two
 * parents share counts once per parent. Counts are clamped at MAX_DRAWN + 1, so the sums stay small.
 */
function treeIssue(root: string, elements: Map<string, Element>, profile: AdmissionProfile): string | null {
  const drawn = new Map<string, number>();
  const depth = new Map<string, number>();
  const open = new Set<string>();
  const path: string[] = [];
  const stack: { key: string; next: number }[] = [{ key: root, next: 0 }];
  open.add(root);
  path.push(root);
  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    const element = elements.get(frame.key)!;
    // A stored repeat draws no rows, so its children are never drawn (validateDrawn empties them).
    const children = profile === "stored" && element.repeat ? [] : element.children;
    if (frame.next < children.length) {
      const child = children[frame.next++];
      if (open.has(child)) return `elements.${frame.key}.children: ${child} is an ancestor of its own child (${[...path.slice(path.indexOf(child)), child].join(" > ")})`;
      if (drawn.has(child)) continue;
      open.add(child);
      path.push(child);
      stack.push({ key: child, next: 0 });
      if (path.length > MAX_DEPTH) return `spec: nested elements deeper than ${MAX_DEPTH}`;
      continue;
    }
    let total = 1;
    let longest = 0;
    for (const child of children) {
      total = Math.min(MAX_DRAWN + 1, total + (drawn.get(child) ?? 0));
      longest = Math.max(longest, depth.get(child) ?? 0);
    }
    drawn.set(frame.key, total);
    depth.set(frame.key, longest + 1);
    if (longest + 1 + path.length - 1 > MAX_DEPTH) return `spec: nested elements deeper than ${MAX_DEPTH}`;
    if (total > MAX_DRAWN) return `spec: more than the ${MAX_DRAWN} a view can draw`;
    stack.pop();
    path.pop();
    open.delete(frame.key);
  }
  return null;
}

function gate(input: unknown, profile: AdmissionProfile): string | null {
  if (!isPlainObject(input)) return "spec: expected an object with root and elements";
  const { root, elements } = input;
  if (!isPlainObject(elements)) return `elements: expected an object of elements, not ${kindOf(elements)}`;
  if (typeof root !== "string" || root.length === 0) return "root: expected the key of an element";
  const size = sizeIssue(input, profile === "new" ? MAX_SPEC_CHARS : MAX_STORED_CHARS);
  if (size) return size;
  const keys = Object.keys(elements);
  if (profile === "new" && keys.length > MAX_SPEC_ELEMENTS) return `elements: ${count(keys.length)} elements, more than the ${count(MAX_SPEC_ELEMENTS)} a view can hold`;
  const read = new Map<string, Element>();
  let refs = 0;
  for (const key of keys) {
    const element = readElement(key, elements[key], profile);
    if (typeof element === "string") return element;
    refs += element.children.length;
    read.set(key, element);
  }
  if (FORBIDDEN_KEYS.has(root) || !Object.hasOwn(elements, root)) return `root: '${root}' is not an element`;
  for (const [key, element] of read) {
    for (const child of element.children) {
      if (FORBIDDEN_KEYS.has(child) || !Object.hasOwn(elements, child)) return `elements.${key}.children: '${child}' is not an element`;
    }
  }
  if (profile === "new" && refs > MAX_CHILD_REFS) return `elements: ${count(refs)} child references, more than the ${count(MAX_CHILD_REFS)} a view can hold`;
  for (const [key, element] of read) {
    if (FORBIDDEN_KEYS.has(element.type) || !KNOWN_TYPES.has(element.type)) return `elements.${key}.type: unknown component ${element.type}`;
  }
  return treeIssue(root, read, profile);
}

export function admitSpec(input: unknown, profile: AdmissionProfile): string | null {
  try {
    return gate(input, profile);
  } catch {
    return "spec: could not be read";
  }
}

/** The cheap check on a call's streamed arguments: the text can only grow, so its length alone refuses it early. */
export function admitPartial(argsText: string): string | null {
  return argsText.length > MAX_SPEC_CHARS ? `spec: more than ${count(MAX_SPEC_CHARS)} characters` : null;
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
