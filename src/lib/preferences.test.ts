import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { eq } from "drizzle-orm";
import { DEFAULT_APPEARANCE, type Appearance } from "./appearance";
import { getDb } from "./db";
import * as schema from "./db/schema";
import { getMemoryEnabled, getPreferences, savePreferences } from "./preferences";
import type { UserId } from "./session";

const memberA = "u-a" as UserId;
const memberB = "u-b" as UserId;
const memberC = "u-c" as UserId;
const defaults = { ...DEFAULT_APPEARANCE, memory: "on" };

function addUser(id: string) {
  const now = new Date();
  getDb().insert(schema.user).values({ id, name: id, email: `${id}@orbit.local`, emailVerified: false, createdAt: now, updatedAt: now }).run();
}

function rowsFor(userId: string) {
  return getDb().select().from(schema.userPreferences).where(eq(schema.userPreferences.userId, userId)).all();
}

before(() => {
  addUser(memberA);
  addUser(memberB);
  addUser(memberC);
});

after(() => {
  getDb().$client.close();
});

test("a user with no saved row gets the defaults", () => {
  assert.deepEqual(getPreferences(memberA), defaults);
  assert.equal(rowsFor(memberA).length, 0);
});

test("a patch saves one field and a later patch keeps it", () => {
  assert.deepEqual(savePreferences(memberA, { theme: "light" }), { ...defaults, theme: "light" });
  assert.deepEqual(savePreferences(memberA, { textSize: "lg" }), { ...defaults, theme: "light", textSize: "lg" });
  assert.deepEqual(getPreferences(memberA), { ...defaults, theme: "light", textSize: "lg" });
  assert.deepEqual(getPreferences(memberB), defaults);
});

test("the same patch twice leaves one row with the same values", () => {
  const first = savePreferences(memberA, { accent: "sky", chatWidth: "wide" });
  const second = savePreferences(memberA, { accent: "sky", chatWidth: "wide" });
  assert.deepEqual(second, first);
  assert.equal(rowsFor(memberA).length, 1);
});

test("a bad stored value reads as its default and the next save replaces it", () => {
  getDb().update(schema.userPreferences).set({ replyFont: "comic" }).where(eq(schema.userPreferences.userId, memberA)).run();
  assert.equal(getPreferences(memberA).replyFont, "sans");
  assert.equal(getPreferences(memberA).accent, "sky");
  savePreferences(memberA, { replyFont: "serif" });
  assert.equal(rowsFor(memberA)[0].replyFont, "serif");
});

test("switching memory off preserves other settings and only affects that user", () => {
  assert.equal(getMemoryEnabled(memberA), true);
  assert.equal(getMemoryEnabled(memberB), true);
  assert.equal(savePreferences(memberA, { memory: "off" }).memory, "off");
  assert.equal(getMemoryEnabled(memberA), false);
  assert.equal(getMemoryEnabled(memberB), true);
  assert.equal(savePreferences(memberA, { theme: "light" }).memory, "off");
  assert.equal(getPreferences(memberB).memory, "on");
});

test("deleting the user deletes their preferences", () => {
  getDb().delete(schema.user).where(eq(schema.user.id, memberA)).run();
  assert.equal(rowsFor(memberA).length, 0);
});

test("a row stored with a new accent name reads as the nearest old accent", () => {
  getDb().insert(schema.userPreferences).values({ userId: memberC, accent: "ink", updatedAt: new Date() }).run();
  assert.equal(getPreferences(memberC).accent, "sand");
  for (const [stored, shown] of [["pear", "sun"], ["cobalt", "sky"], ["rose", "rose"]]) {
    getDb().update(schema.userPreferences).set({ accent: stored }).where(eq(schema.userPreferences.userId, memberC)).run();
    assert.equal(getPreferences(memberC).accent, shown, stored);
  }
});

test("saving a new accent name stores it as sent and returns the nearest old accent", () => {
  for (const [sent, shown] of [["pear", "sun"], ["cobalt", "sky"], ["ink", "sand"]] as const) {
    assert.equal(savePreferences(memberC, { accent: sent as Appearance["accent"] }).accent, shown, sent);
    assert.equal(rowsFor(memberC)[0].accent, sent);
    assert.equal(getPreferences(memberC).accent, shown, sent);
  }
});
