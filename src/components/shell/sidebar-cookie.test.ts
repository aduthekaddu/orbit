import assert from "node:assert/strict";
import test from "node:test";
import { parseTimeZone } from "./sidebar-cookie";

test("a saved zone the runtime knows comes back as saved", () => {
  assert.equal(parseTimeZone("Pacific/Kiritimati"), "Pacific/Kiritimati");
  assert.equal(parseTimeZone("UTC"), "UTC");
});

test("a missing, unknown, or overlong value gives no zone", () => {
  assert.equal(parseTimeZone(undefined), null);
  assert.equal(parseTimeZone(""), null);
  assert.equal(parseTimeZone("Mars/Olympus_Mons"), null);
  assert.equal(parseTimeZone("Europe/Berlin; path=/"), null);
  assert.equal(parseTimeZone(`Europe/${"x".repeat(60)}`), null);
});
