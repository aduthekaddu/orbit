import assert from "node:assert/strict";
import test from "node:test";
import { draftPath, homePath, newDraftId } from "./home-path";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test("home opens the first chat in the list", () => {
  assert.equal(homePath([{ id: "newest" }, { id: "older" }], "draft-id"), "/c/newest");
});

test("home opens the given draft when there are no chats", () => {
  assert.equal(homePath([], "draft-id"), "/c/draft-id?new");
  assert.equal(draftPath("draft-id"), "/c/draft-id?new");
});

test("draft ids are distinct version 4 UUIDs", () => {
  const ids = Array.from({ length: 200 }, newDraftId);
  for (const id of ids) assert.match(id, UUID_V4);
  assert.equal(new Set(ids).size, ids.length);
});
