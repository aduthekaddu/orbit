import assert from "node:assert/strict";
import { test } from "node:test";
import { admitSpec, MAX_SPEC_CHARS, MAX_SPEC_ELEMENTS, MAX_STORED_CHARS } from "./admission";

type Element = { type: string; props: Record<string, unknown>; children?: string[]; repeat?: unknown };

const text = (content = "x"): Element => ({ type: "Text", props: { content }, children: [] });
const card = (children: string[]): Element => ({ type: "Card", props: { title: "Card" }, children });
const spec = (root: string, elements: Record<string, unknown>) => ({ root, elements });

function admits(input: unknown, profile: "new" | "stored" = "new") {
  const issue = admitSpec(input, profile);
  assert.equal(issue, null, `expected the gate to admit it, got ${JSON.stringify(issue)}`);
}

function refuses(input: unknown, pattern: RegExp, profile: "new" | "stored" = "new") {
  const issue = admitSpec(input, profile);
  assert.notEqual(issue, null, "expected a refusal, got null");
  assert.match(issue ?? "", pattern);
}

/** A chain root > c1 > ... of `length` elements. */
function chain(length: number) {
  const elements: Record<string, Element> = {};
  for (let i = 0; i < length; i++) elements[`c${i}`] = i === length - 1 ? text() : card([`c${i + 1}`]);
  return spec("c0", elements);
}

/** `layers` layers of `width` cards, each listing every card of the next layer, from one root. */
function layers(count: number, width: number) {
  const elements: Record<string, Element> = { l0_0: card(Array.from({ length: width }, (_, j) => `l1_${j}`)) };
  for (let layer = 1; layer < count; layer++) {
    for (let i = 0; i < width; i++) {
      elements[`l${layer}_${i}`] = layer === count - 1 ? text() : card(Array.from({ length: width }, (_, j) => `l${layer + 1}_${j}`));
    }
  }
  return spec("l0_0", elements);
}

test("characters: a decoded spec of 100,000 counted characters passes and one more is refused", () => {
  // root, the key t twice, elements, type, Text, props, content and children are 42 characters around the content; the
  // five objects and lists count 2 each and their seven entries 1 each, 17 more.
  const sized = (count: number) => spec("t", { t: { type: "Text", props: { content: "x".repeat(count - 59) }, children: [] } });
  admits(sized(MAX_SPEC_CHARS));
  refuses(sized(MAX_SPEC_CHARS + 1), /100,000 characters/);
  admits(sized(MAX_SPEC_CHARS + 1), "stored");
  refuses(sized(MAX_STORED_CHARS + 1), /5,242,880 characters/, "stored");
});

test("characters: a number counts 8 and a key counts its length", () => {
  const rows = Array.from({ length: 12_495 }, () => 1);
  // 12,495 numbers at 8 each is 99,960; with the keys around them the spec passes 100,000.
  refuses(spec("t", { t: { type: "Table", props: { columns: ["a"], rows: [rows] }, children: [] } }), /100,000 characters/);
});

test("characters: a list costs each of its entries, so 300,000 empty rows are refused before the gate reads them", () => {
  let reads = 0;
  const rows = new Proxy(Array.from({ length: 300_000 }, () => []), {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) reads += 1;
      return Reflect.get(target, key, receiver);
    },
  });
  refuses(spec("t", { t: { type: "Table", props: { columns: [], rows }, children: [] } }), /100,000 characters/);
  assert.ok(reads < 1_000, `the gate read ${reads.toLocaleString("en-US")} rows of a list it refuses`);
});

test("nesting: 12 levels pass and 13 are refused, in both profiles", () => {
  // spec, elements, t, props are four levels; each wrapper adds one.
  const nested = (levels: number) => {
    let value: unknown = 1;
    for (let i = 4; i < levels; i++) value = { a: value };
    return spec("t", { t: { type: "Text", props: { content: "x", deep: value }, children: [] } });
  };
  admits(nested(12));
  refuses(nested(13), /nested deeper than 12/);
  refuses(nested(13), /nested deeper than 12/, "stored");
});

test("nesting is checked without recursion, so a very deep input is refused, not a stack overflow", () => {
  let value: unknown = 1;
  for (let i = 0; i < 200_000; i++) value = [value];
  refuses(spec("t", { t: { type: "Text", props: { content: "x", deep: value }, children: [] } }), /nested deeper than 12/);
});

test("elements: 2,000 pass and 2,001 are refused from a model, and a stored spec keeps 2,001", () => {
  const many = (count: number) => spec("e0", Object.fromEntries(Array.from({ length: count }, (_, i) => [`e${i}`, text()])));
  admits(many(2_000));
  refuses(many(2_001), /2,001 elements, more than the 2,000/);
  admits(many(2_001), "stored");
});

test("child references: 4,000 pass and 4,001 are refused from a model", () => {
  const refs = (extra: number) => {
    const elements: Record<string, Element> = { root: text(), leaf: text() };
    for (let i = 0; i < 20; i++) elements[`c${i}`] = card(Array.from({ length: 200 }, () => "leaf"));
    if (extra) elements.more = card(Array.from({ length: extra }, () => "leaf"));
    return spec("root", elements);
  };
  admits(refs(0));
  refuses(refs(1), /4,001 child references, more than the 4,000/);
  admits(refs(1), "stored");
});

test("children in one element: 200 pass and 201 are refused from a model; a stored reply keeps 201, as the old reader did", () => {
  const wide = (count: number) => spec("card", { card: card(Array.from({ length: count }, () => "leaf")), leaf: text() });
  admits(wide(200));
  refuses(wide(201), /elements\.card\.children: 201 children, more than the 200/);
  admits(wide(201), "stored");
});

test("element shape: each element is an object with a short string type, object props and string children", () => {
  admits(spec("t", { t: { type: "Text", props: { content: "x" } } }));
  refuses(spec("t", { t: "Text" }), /elements\.t: not an element/);
  refuses(spec("t", { t: [] }), /elements\.t: not an element/);
  refuses(spec("t", { t: { type: 7, props: {} } }), /elements\.t\.type/);
  refuses(spec("t", { t: { type: "T".repeat(41), props: {} } }), /elements\.t\.type/);
  refuses(spec("t", { t: { type: "Text", props: [] } }), /elements\.t\.props/);
  refuses(spec("t", { t: { type: "Text" } }), /elements\.t\.props/);
  refuses(spec("t", { t: { type: "Text", props: {}, children: "a" } }), /elements\.t\.children/);
  refuses(spec("t", { t: { type: "Text", props: {}, children: [7] } }), /elements\.t\.children/);
  refuses(spec("t", { t: { type: "Text", props: {}, children: ["k".repeat(81)] } }), /elements\.t\.children/);
  // The old reader took a key of any length; a stored reply keeps one.
  admits(spec("t", { t: card(["k".repeat(81)]), ["k".repeat(81)]: text() }), "stored");
  refuses(spec(7 as unknown as string, { t: text() }), /root/);
  refuses({ root: "t", elements: "{}" }, /elements: expected an object of elements/);
  refuses("a spec", /spec: expected an object with root and elements/);
});

test("repeat: a model's repeat is refused by name, a stored one is kept", () => {
  const repeating = spec("card", { card: { ...card(["item"]), repeat: { statePath: "/items" } }, item: text() });
  refuses(repeating, /elements\.card\.repeat/);
  admits(repeating, "stored");
});

test("keys: an own __proto__ element key is refused (#402)", () => {
  refuses(JSON.parse('{"root":"card","elements":{"card":{"type":"Card","props":{"title":"x"},"children":["__proto__"]},"__proto__":{"type":"Text","props":{"content":"x"},"children":[]}}}'), /__proto__/);
});

test("keys: constructor as an element key or as the root is refused (#402)", () => {
  refuses(spec("constructor", { constructor: text() }), /constructor/);
  refuses(spec("t", { t: card(["prototype"]), prototype: text() }), /prototype/);
});

test("keys: constructor as a type, or any name the registry does not own, is refused (#402)", () => {
  refuses(spec("t", { t: { type: "constructor", props: {}, children: [] } }), /constructor/);
  refuses(spec("t", { t: { type: "toString", props: {}, children: [] } }), /unknown component toString/);
  refuses(spec("t", { t: { type: "Gauge", props: {}, children: [] } }), /unknown component Gauge/);
});

test("keys: the root and every child are own keys of elements", () => {
  refuses(spec("missing", { t: text() }), /root: 'missing' is not an element/);
  refuses(spec("t", { t: card(["gone"]) }), /elements\.t\.children: 'gone' is not an element/);
  refuses(spec("t", { t: card(["hasOwnProperty"]) }), /hasOwnProperty/);
});

test("a cycle is refused with the path that closes it", () => {
  refuses(spec("a", { a: card(["b"]), b: card(["c"]), c: card(["a"]) }), /a > b > c > a/);
  refuses(spec("a", { a: card(["a"]) }), /a > a/);
});

test("a cycle the root never reaches is refused from a model, and kept in a stored reply, which never walks it", () => {
  const unused = spec("m", { m: text(), loop: card(["loop"]), a: card(["b"]), b: card(["a"]) });
  refuses(unused, /loop > loop|a > b > a/);
  admits(unused, "stored");
});

test("depth: a chain of 8 passes and a chain of 9 is refused from a model; a stored reply keeps any chain it can draw", () => {
  admits(chain(8));
  refuses(chain(9), /deeper than 8/);
  admits(chain(9), "stored");
  admits(chain(MAX_SPEC_ELEMENTS), "stored");
  refuses(chain(MAX_SPEC_ELEMENTS + 1), /more than the 2,000 a view can draw/, "stored");
});

test("depth: a shared node reached first by a short path still counts its longest path", () => {
  // root > x is short; root > c1 > ... > c6 > x is long, and x has a child, so the longest path is 9.
  const elements: Record<string, Element> = { root: card(["x", "c1"]), x: card(["y"]), y: text() };
  for (let i = 1; i <= 6; i++) elements[`c${i}`] = card([i === 6 ? "x" : `c${i + 1}`]);
  refuses(spec("root", elements), /deeper than 8/);
});

test("expanded nodes: 8 layers of three is depth 8 but more than 500 drawn, and is refused", () => {
  const wide = layers(8, 3);
  refuses(wide, /more than the 500 a view can draw/);
  // 3,280 drawn: more than the 2,000 elements a stored reply could hold and draw.
  refuses(wide, /more than the 2,000 a view can draw/, "stored");
});

test("expanded nodes: a stored reply draws up to the 2,000 elements the old tool let a view hold", () => {
  const many = (count: number) => spec("card", { card: card(Array.from({ length: count - 1 }, (_, i) => `m${i}`)), ...Object.fromEntries(Array.from({ length: count - 1 }, (_, i) => [`m${i}`, text()])) });
  admits(many(MAX_SPEC_ELEMENTS), "stored");
  refuses(many(MAX_SPEC_ELEMENTS + 1), /more than the 2,000 a view can draw/, "stored");
});

test("expanded nodes: a two-parent diamond passes", () => {
  admits(spec("top", { top: card(["left", "right"]), left: card(["shared"]), right: card(["shared"]), shared: text() }));
  admits(layers(4, 3));
});

test("the gate never throws, whatever the input", () => {
  const getter = { root: "t", elements: { get t() { throw new Error("boom"); } } };
  for (const input of [null, undefined, 7, "x", [], { root: null }, getter]) {
    assert.doesNotThrow(() => admitSpec(input, "new"));
    assert.notEqual(admitSpec(input, "new"), null);
  }
});
