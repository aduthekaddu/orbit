import assert from "node:assert/strict";
import test, { afterEach, beforeEach, describe, mock } from "node:test";
import { MAX_DRAFT_AGE_MS, MAX_DRAFT_CHARS, MAX_DRAFTS, draftKey, draftsToDrop, openDraft, parseDraft, type DraftSlot } from "./composer-drafts";
import type { UserId } from "./policy";
import { LIMITS } from "./route-schema";

const now = Date.UTC(2026, 11, 2);
const stored = (text: string, updatedAt = now) => JSON.stringify({ text, updatedAt });

test("a stored draft reads back with its text and time", () => {
  assert.deepEqual(parseDraft(stored("Ask about the deploy", now - 1_000), now), { text: "Ask about the deploy", updatedAt: now - 1_000 });
});

test("a draft as long as the longest message Orbit sends is kept", () => {
  const text = "x".repeat(LIMITS.userMessageText);
  assert.equal(parseDraft(stored(text), now)?.text, text);
});

test("a missing, broken or wrongly shaped value reads as no draft", () => {
  const values = [null, "", "{oops", "null", "[]", "42", JSON.stringify({ text: 5, updatedAt: now }), JSON.stringify({ text: "hi" }), JSON.stringify({ text: "hi", updatedAt: "today" })];
  for (const raw of values) assert.equal(parseDraft(raw, now), null, String(raw));
});

test("an oversized value reads as no draft", () => {
  assert.equal(parseDraft(stored("x".repeat(MAX_DRAFT_CHARS + 1)), now), null);
});

test("blank text reads as no draft", () => {
  assert.equal(parseDraft(stored(""), now), null);
  assert.equal(parseDraft(stored("  \n\t "), now), null);
});

test("a draft older than the age limit reads as no draft", () => {
  assert.equal(parseDraft(stored("old", now - MAX_DRAFT_AGE_MS - 1), now), null);
  assert.equal(parseDraft(stored("just in time", now - MAX_DRAFT_AGE_MS), now)?.text, "just in time");
});

test("pruning drops broken, blank and expired drafts, then all but the newest up to the cap", () => {
  // Oldest first, so keeping by position instead of by time would keep the wrong ones.
  const fresh = Array.from({ length: MAX_DRAFTS + 2 }, (_, index) => ({ key: `fresh-${index}`, raw: stored(`draft ${index}`, now - index * 1_000) })).reverse();
  const dropped = draftsToDrop([
    ...fresh,
    { key: "broken", raw: "{oops" },
    { key: "blank", raw: stored(" ") },
    { key: "expired", raw: stored("old", now - MAX_DRAFT_AGE_MS - 1) },
  ], now);
  assert.deepEqual(new Set(dropped), new Set([`fresh-${MAX_DRAFTS}`, `fresh-${MAX_DRAFTS + 1}`, "broken", "blank", "expired"]));
});

test("pruning keeps every draft while fewer than the cap are stored", () => {
  assert.deepEqual(draftsToDrop([{ key: "a", raw: stored("one") }, { key: "b", raw: stored("two", now - 5_000) }], now), []);
});

test("a draft dated ahead of this browser's clock reads as no draft, and pruning drops it first", () => {
  const future = Date.UTC(2099, 0, 1);
  assert.equal(parseDraft(stored("from a broken clock", future), now), null);
  assert.equal(parseDraft(stored("written before the clock moved back", now + 60_000), now)?.text, "written before the clock moved back");
  const fresh = Array.from({ length: MAX_DRAFTS }, (_, index) => ({ key: `fresh-${index}`, raw: stored(`draft ${index}`, now - index * 1_000) }));
  assert.deepEqual(draftsToDrop([...fresh, { key: "future", raw: stored("from a broken clock", future) }], now), ["future"]);
});

// A browser page in this process: its window, document and localStorage, with this test's clock.
class MemoryStorage implements Storage {
  #items = new Map<string, string>();
  get length() {
    return this.#items.size;
  }
  key(index: number) {
    return [...this.#items.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.#items.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.#items.set(key, String(value));
  }
  removeItem(key: string) {
    this.#items.delete(key);
  }
  clear() {
    this.#items.clear();
  }
}

const account = "user-1" as UserId;
const chatSlot = (chatId: string): DraftSlot => ({ kind: "chat", chatId });
let storage = new MemoryStorage();
let shown: string[] = [];
const open = (slot: DraftSlot, saved: ReadonlySet<string> = new Set()) => openDraft(account, slot, { saved, show: (text) => shown.push(text) });
// What a composer opening this slot now would show.
const reopen = (slot: DraftSlot, saved?: ReadonlySet<string>) => {
  const draft = open(slot, saved);
  draft.close();
  return draft.text;
};
// Another tab writes the slot, and this page hears of it the way a browser tells every other page.
function anotherTabSaves(slot: DraftSlot, text: string) {
  const key = draftKey(account, slot);
  storage.setItem(key, stored(text, Date.now()));
  window.dispatchEvent(Object.assign(new Event("storage"), { key }));
}
const draftValues = () => Array.from({ length: storage.length }, (_, index) => storage.key(index)!).filter((key) => key.startsWith("orbit-draft:"));

describe("a composer's draft in the browser", () => {
  beforeEach(() => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now });
    storage = new MemoryStorage();
    shown = [];
    const page = Object.assign(new EventTarget(), { localStorage: storage, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout });
    Object.assign(globalThis, { window: page, document: Object.assign(new EventTarget(), { visibilityState: "visible" }) });
  });
  afterEach(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "document");
    mock.timers.reset();
  });

  test("the cap holds while one page saves drafts in chat after chat", () => {
    for (let index = 0; index <= MAX_DRAFTS; index += 1) {
      const draft = open(chatSlot(`c${index}`));
      draft.change(`draft ${index}`);
      mock.timers.tick(1_000);
      draft.close();
    }
    const kept = draftValues();
    assert.equal(kept.length, MAX_DRAFTS);
    assert.ok(!kept.includes(draftKey(account, chatSlot("c0"))), "the oldest draft goes first");
  });

  test("an older edit that saves late does not replace a newer edit from another tab", () => {
    const one = open(chatSlot("a"));
    const two = open(chatSlot("a"));
    one.change("older");
    mock.timers.tick(100);
    two.change("newer");
    two.close();
    mock.timers.tick(1_000);
    one.close();
    assert.equal(reopen(chatSlot("a")), "newer");
  });

  test("a send clears only the text that tab showed, even when another tab later saved the same words", () => {
    storage.setItem(draftKey(account, chatSlot("a")), stored("Try again", now - 1_000));
    const one = open(chatSlot("a"));
    const two = open(chatSlot("a"));
    two.change("Something else");
    mock.timers.tick(1_000);
    two.change("Try again");
    mock.timers.tick(1_000);
    one.change("");
    mock.timers.tick(1_000);
    one.close();
    two.close();
    assert.equal(reopen(chatSlot("a")), "Try again");
  });

  test("a save still waiting when another tab signs the account out is dropped, and a composer opened after signing in again saves", async () => {
    const otherTabModule = "./composer-drafts.ts?tab=other";
    const otherTab = (await import(otherTabModule)) as typeof import("./composer-drafts");
    const typing = open(chatSlot("a"));
    typing.change("typed just before Sign out");
    otherTab.forgetDrafts(account);
    mock.timers.tick(1_000);
    typing.close();
    assert.equal(reopen(chatSlot("a")), "");
    assert.deepEqual(draftValues(), []);
    const again = open(chatSlot("a"));
    again.change("typed after signing in again");
    again.close();
    assert.equal(reopen(chatSlot("a")), "typed after signing in again");
  });

  test("text too long to keep is not saved, and the shorter text this composer saved goes too", () => {
    const draft = open(chatSlot("a"));
    draft.change("short");
    mock.timers.tick(1_000);
    draft.change("x".repeat(MAX_DRAFT_CHARS + 1));
    mock.timers.tick(1_000);
    draft.close();
    assert.equal(reopen(chatSlot("a")), "");
  });

  test("when a new chat's first message is saved, the composer's text moves to that chat and New chat is cleared", () => {
    const draft = open({ kind: "new" });
    draft.change("first message");
    mock.timers.tick(1_000);
    draft.change("");
    draft.change("follow-up");
    mock.timers.tick(1_000);
    draft.move(chatSlot("c"), () => "follow-up");
    draft.close();
    assert.equal(reopen(chatSlot("c")), "follow-up");
    assert.equal(reopen({ kind: "new" }), "");
  });

  test("a prompt put back after its chat closed comes back, unless the server saved it", () => {
    const draft = open(chatSlot("a"));
    draft.close();
    draft.putBack("sent while leaving", "p1");
    assert.equal(reopen(chatSlot("a"), new Set(["p1"])), "", "the thread shows the saved prompt");
    assert.deepEqual(draftValues(), []);
    draft.putBack("sent while leaving", "p1");
    assert.equal(reopen(chatSlot("a"), new Set(["other"])), "sent while leaving");
  });

  test("a refused prompt put back after its chat closed goes before the text typed after it", () => {
    const draft = open(chatSlot("a"));
    draft.change("typed after sending");
    draft.close();
    draft.putBack("refused prompt", null);
    assert.equal(reopen(chatSlot("a")), "refused prompt\n\ntyped after sending");
  });

  test("New chat keeps a prompt that never left, and not one the server may have saved as a new chat", () => {
    const draft = open({ kind: "new" });
    draft.close();
    draft.putBack("maybe saved as a new chat", "p1");
    assert.equal(reopen({ kind: "new" }), "");
    draft.putBack("never left", null);
    assert.equal(reopen({ kind: "new" }), "never left");
  });

  test("an open composer shows what another tab saved, and keeps text it has not saved yet", () => {
    const draft = open(chatSlot("a"));
    anotherTabSaves(chatSlot("a"), "from the other tab");
    assert.deepEqual(shown, ["from the other tab"]);
    draft.change("from the other tab");
    draft.change("typing here");
    anotherTabSaves(chatSlot("a"), "newer from the other tab");
    assert.deepEqual(shown, ["from the other tab"], "text still being typed stays");
    draft.close();
  });

  test("after Sign out in another tab, an open composer keeps its text on screen and saves nothing", async () => {
    const otherTabModule = "./composer-drafts.ts?tab=signs-out";
    const otherTab = (await import(otherTabModule)) as typeof import("./composer-drafts");
    const draft = open(chatSlot("a"));
    draft.change("saved before Sign out");
    mock.timers.tick(1_000);
    otherTab.forgetDrafts(account);
    window.dispatchEvent(Object.assign(new Event("storage"), { key: draftKey(account, chatSlot("a")) }));
    draft.change("typed after Sign out");
    mock.timers.tick(1_000);
    draft.close();
    assert.deepEqual(shown, []);
    assert.deepEqual(draftValues(), []);
  });
});
