import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { MAX_SPEC_CHARS } from "./admission";
import { parsePartial, readHead } from "./partial";

const line = JSON.stringify(JSON.parse(readFileSync("scripts/qa/fixtures/figures/01-line.json", "utf8")));
const at = (needle: string) => line.indexOf(needle) + needle.length;

test("the head of a cut figure call is its root element's type, kind and title", () => {
  assert.deepEqual(readHead(line.slice(0, at('"type":"Chart"'))).head, { root: "line", type: "Chart" }, "expected head {type: 'Chart'}");
  assert.deepEqual(readHead(line.slice(0, at('"kind":"line"'))).head, { root: "line", type: "Chart", kind: "line" });
  const titled = readHead(line.slice(0, at('"title":"Balance over 30 years"')));
  assert.deepEqual(titled.head, { root: "line", type: "Chart", kind: "line", title: "Balance over 30 years" });
});

test("a cut string is never returned: a title still arriving is no title", () => {
  const cut = readHead(line.slice(0, at('"title":"Balance ov')));
  assert.equal(cut.head.type, "Chart");
  assert.equal(cut.head.title, undefined);
  assert.equal(cut.closed, false);
  assert.equal(readHead(line.slice(0, at('"type":"Cha'))).head.type, undefined);
});

test("a cut number is never returned, and an array keeps only its complete items", () => {
  assert.deepEqual(parsePartial("[1, 2, 12").value, [1, 2]);
  assert.deepEqual(parsePartial('{"rows":[[0,10000],[1,110').value, { rows: [[0, 10000]] });
  assert.deepEqual(parsePartial('{"a":"cut').value, {});
  assert.equal(parsePartial("[1, 2]").complete, true);
});

test("the head closes at the first data field, and text after it is not read", () => {
  const closed = readHead(line.slice(0, at('"columns":[')));
  assert.equal(closed.closed, true);
  assert.deepEqual(closed.head, { root: "line", type: "Chart", kind: "line", title: "Balance over 30 years" });
  // Anything after the head, even text that is not JSON, is left for the strict parse at the end.
  assert.deepEqual(readHead(`${line.slice(0, at('"columns":['))}}}}{{{ not json`).head, closed.head);
});

test("a root that is not a figure closes the head with its type", () => {
  const card = readHead('{"root":"card","elements":{"card":{"type":"Card","props":{"title":"Report"},"children":["m"]},"m":');
  assert.equal(card.head.type, "Card");
  assert.equal(card.closed, true);
});

test("a duplicate key in one object stops the read with its position", () => {
  assert.throws(() => readHead('{"root":"a","root":"b"}'), (error: Error) => error instanceof SyntaxError && /duplicate key 'root' at \d+/.test(error.message));
  assert.throws(() => parsePartial('{"rows":[{"x":1,"x":2}]}'), /duplicate key 'x' at \d+/);
});

test("nesting past 12 stops the read", () => {
  const deep = (levels: number) => `${"[".repeat(levels)}1${"]".repeat(levels)}`;
  assert.doesNotThrow(() => parsePartial(deep(12)));
  assert.throws(() => parsePartial(deep(13)), /nested deeper than 12/);
  assert.throws(() => readHead(`{"root":"a","elements":${"[".repeat(20)}`), /nested deeper than 12/);
});

test("text over the cap stops the read", () => {
  assert.throws(() => readHead(`{"root":"${"x".repeat(MAX_SPEC_CHARS)}"}`), /more than 100,000 characters/);
});

test("a number cut inside its fraction or exponent is still arriving, not an error", () => {
  const head = line.slice(0, at('"title":"Balance over 30 years"'));
  for (const cut of ["1e", "1e-", "1E+", "1.", "-", "-1.5e"]) {
    const read = (() => {
      try {
        return readHead(`${head},"v":${cut}`);
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    })();
    assert.equal(typeof read === "string" ? read : read.head.title, "Balance over 30 years", `the head of a call cut at "v":${cut}`);
  }
});
