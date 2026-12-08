import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { newHeadScan, readHead, scanHead } from "./partial";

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

test("nesting past 12 stops the read, and text that is not JSON stops it too, never with a throw", () => {
  // The call's object and 11 lists are 12 levels; one more list is 13.
  assert.equal(readHead(`{"root":"a","elements":${"[".repeat(11)}`).unreadable, false);
  assert.equal(readHead(`{"root":"a","elements":${"[".repeat(12)}`).unreadable, true);
  assert.equal(readHead('{"root":"a","elements":}').unreadable, true);
});

test("the scan keeps its place between chunks, so each character is read about once", () => {
  // Elements before root keep the head open to the end: a read from the start each chunk would read it 23 times over.
  const text = JSON.stringify({ elements: JSON.parse(line).elements, root: "line" });
  const scan = newHeadScan();
  let read = readHead("");
  for (let end = 50; end < text.length + 50; end += 50) read = scanHead(scan, text.slice(0, Math.min(end, text.length)));
  assert.deepEqual([read.head.type, read.closed], ["Chart", true]);
  assert.ok(scan.scanned <= text.length * 1.1, `read ${scan.scanned} characters of ${text.length}`);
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
    assert.equal(typeof read === "string" ? read : read.unreadable, false, `a call cut at "v":${cut} is still being written`);
  }
});

test("a number cut inside its exponent is read again from its start once the rest arrives, with the title after it", () => {
  const head = line.slice(0, at('"title":"Balance over 30 years"')).replace(/"title":"Balance over 30 years"$/, "");
  const scan = newHeadScan();
  assert.equal(scanHead(scan, `${head}"v":1e`).unreadable, false);
  const read = scanHead(scan, `${head}"v":1e5,"title":"Balance over 30 years"`);
  assert.equal(read.unreadable, false);
  assert.equal(read.head.title, "Balance over 30 years");
});

test("text with a bad escape, a raw control character in a string or a cut escape stops the read, never with a throw", () => {
  for (const text of ['{"root":"a\\x"}', '{"\\u12":1}', '{"root":"a\nb"}', '{"root":"a\\u12"}', '{"elements":{"a":{"type":"Chart\t"}}}']) {
    const read = readHead(text);
    assert.equal(read.unreadable, true, `the read of ${JSON.stringify(text)}`);
  }
});

test("valid JSON that opens with whitespace is read like the same text without it", () => {
  const bare = readHead(line.slice(0, at('"columns":[')));
  const spaced = readHead(` \n${line.slice(0, at('"columns":['))}`);
  assert.equal(spaced.unreadable, false);
  assert.deepEqual(spaced.head, bare.head);
});

test("an earlier part of the text that is rewritten in place, as a key the model sent twice does, starts the read over", () => {
  // The decoded call keeps a repeated key where it first stood with its last value, so the text re-encoded from it
  // changes far before the scan's place, while the 64 characters before that place stay as they were.
  const first = '{"root":"a","elements":{"b":{"type":"Parts","props":{"title":"Budget","items":[{"label":"Housing and utilities","value":1200},{"label":"Food and groceries","value":600';
  const scan = newHeadScan();
  assert.equal(scanHead(scan, first).head.root, "a");
  const second = `${first.replace('"root":"a"', '"root":"b"')}}]}}}}`;
  const read = scanHead(scan, second);
  assert.deepEqual(read.head, { root: "b", type: "Parts", title: "Budget" });
});
