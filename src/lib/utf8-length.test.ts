import assert from "node:assert/strict";
import { test } from "node:test";
import { utf8ByteLength } from "./utf8-length";

test("utf8ByteLength matches Buffer.byteLength across ASCII, multibyte, surrogate pairs, and lone surrogates", () => {
  const cases = [
    "",
    "hello, world",
    "café naïve résumé",
    "−$450 €1,250 £90 ¥500",
    "日本語と한국어",
    "rocket 🚀 and flag 🇮🇳",
    "lone high \uD800 tail",
    "lone low \uDC00 tail",
    "reversed \uDC00\uD800 pair",
    "trailing high \uD83D",
  ];
  for (const sample of cases) {
    assert.equal(utf8ByteLength(sample), Buffer.byteLength(sample, "utf8"), JSON.stringify(sample));
  }
});

test("utf8ByteLength stops early once the running count exceeds stopAfter", () => {
  const longText = "€".repeat(1000);
  const measured = utf8ByteLength(longText, 10);
  assert.ok(measured > 10 && measured <= 14, `expected early stop just past 10, got ${measured}`);
  assert.equal(utf8ByteLength("abc", 3), 3);
  assert.equal(utf8ByteLength("abcd", 3), 4);
});
