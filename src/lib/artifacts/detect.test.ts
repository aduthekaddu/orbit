import assert from "node:assert/strict";
import test from "node:test";
import { artifactKey, artifactMessageId } from "./detect";

test("the message of an artifact key is the message the key was made from", () => {
  for (const id of ["m1", "chat.m.7", "two\nlines", "7.7"]) assert.equal(artifactMessageId(artifactKey(id, 2, 13)), id);
});

test("a key that is not a block key names no message", () => {
  for (const key of ["", "m1", "m1.0", "m1.a.0", ".0.0", "m1.0.0."]) assert.equal(artifactMessageId(key), null);
});
