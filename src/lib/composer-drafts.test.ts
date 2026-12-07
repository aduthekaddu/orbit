import assert from "node:assert/strict";
import test, { afterEach, beforeEach, describe, mock } from "node:test";
import { MAX_DRAFTS, forgetDrafts, forgetOtherAccounts, openDraft } from "./composer-drafts";
import type { UserId } from "./policy";

// The browser flows (leaving, reload, New chat, Sign out, two tabs) are checked in Chrome by verify-orbit's
// composer-draft scenario. These tests cover what a browser run cannot count or force: writes per pause, the cap, and
// storage that fails.

const now = Date.UTC(2026, 11, 3);
const alice = "user-alice" as UserId;
const bob = "user-bob" as UserId;
const neverSent = () => true;
const sentBefore = () => false;

class MemoryStorage implements Storage {
  #items = new Map<string, string>();
  writes = 0;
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
    this.writes += 1;
    this.#items.set(key, String(value));
  }
  removeItem(key: string) {
    this.#items.delete(key);
  }
  clear() {
    this.#items.clear();
  }
  values() {
    return [...this.#items.values()];
  }
}

let storage = new MemoryStorage();
let page = new EventTarget();
let visibility: DocumentVisibilityState = "visible";
let pageDocument = new EventTarget();

// What a composer opening this chat now would show.
const reopen = (account: UserId, chatId: string) => {
  const draft = openDraft(account, chatId, sentBefore);
  draft.close();
  return draft.text;
};
// How many stored values hold the text, whatever their keys look like.
const copiesOf = (text: string) => storage.values().filter((value) => value.includes(text)).length;

function save(account: UserId, chatId: string, text: string, isNeverSent = sentBefore) {
  const draft = openDraft(account, chatId, isNeverSent);
  draft.change(text);
  draft.close();
}

describe("a composer's draft in this browser", () => {
  beforeEach(() => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now });
    storage = new MemoryStorage();
    page = Object.assign(new EventTarget(), { localStorage: storage, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout });
    visibility = "visible";
    pageDocument = Object.defineProperty(new EventTarget(), "visibilityState", { get: () => visibility });
    Object.assign(globalThis, { window: page, document: pageDocument });
  });
  afterEach(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "document");
    mock.timers.reset();
  });

  test("text typed in a chat is what that chat's next composer opens with, and only there", () => {
    const draft = openDraft(alice, "c1", sentBefore);
    draft.change("Ask about the deploy");
    mock.timers.tick(5_000);
    assert.equal(reopen(alice, "c1"), "Ask about the deploy");
    assert.equal(reopen(alice, "c2"), "");
    assert.equal(reopen(bob, "c1"), "");
    draft.close();
  });

  test("typing writes once per pause, with the last text", () => {
    const draft = openDraft(alice, "c1", sentBefore);
    for (const text of ["A", "As", "Ask", "Ask a", "Ask ab"]) {
      draft.change(text);
      mock.timers.tick(100);
    }
    assert.equal(storage.writes, 0, "no write while typing goes on");
    mock.timers.tick(5_000);
    assert.equal(storage.writes, 1);
    assert.equal(reopen(alice, "c1"), "Ask ab");
    draft.close();
  });

  test("closing the composer, hiding the page and leaving it each write the waiting text at once", () => {
    const closed = openDraft(alice, "closed", sentBefore);
    closed.change("written on close");
    closed.close();
    assert.equal(reopen(alice, "closed"), "written on close");

    const hidden = openDraft(alice, "hidden", sentBefore);
    hidden.change("written when hidden");
    visibility = "hidden";
    pageDocument.dispatchEvent(new Event("visibilitychange"));
    assert.equal(reopen(alice, "hidden"), "written when hidden");
    hidden.close();

    visibility = "visible";
    const left = openDraft(alice, "left", sentBefore);
    left.change("written on pagehide");
    page.dispatchEvent(new Event("pagehide"));
    assert.equal(reopen(alice, "left"), "written on pagehide");
    left.close();
  });

  test("an empty or blank composer removes its chat's draft at once", () => {
    save(alice, "c1", "about to be sent");
    const sending = openDraft(alice, "c1", sentBefore);
    sending.change("");
    assert.equal(reopen(alice, "c1"), "");
    assert.equal(copiesOf("about to be sent"), 0);
    sending.close();

    save(alice, "c2", "typed, then wiped");
    const wiping = openDraft(alice, "c2", sentBefore);
    wiping.change("  \n ");
    assert.equal(reopen(alice, "c2"), "");
    wiping.close();
  });

  test("a composer that only shows its draft writes nothing, so another tab's later save stays", () => {
    save(alice, "c1", "seen in tab one");
    const tabOne = openDraft(alice, "c1", sentBefore);
    assert.equal(tabOne.text, "seen in tab one");
    save(alice, "c1", "saved later in tab two");
    const writes = storage.writes;
    // Putting the opened text in the composer reports it as a change.
    tabOne.change("seen in tab one");
    mock.timers.tick(5_000);
    visibility = "hidden";
    pageDocument.dispatchEvent(new Event("visibilitychange"));
    tabOne.close();
    assert.equal(storage.writes, writes);
    assert.equal(reopen(alice, "c1"), "saved later in tab two");
  });

  test("when two composers edit one chat, the last to save is what the chat opens with", () => {
    const one = openDraft(alice, "c1", sentBefore);
    const two = openDraft(alice, "c1", sentBefore);
    one.change("from tab one");
    two.change("from tab two");
    two.close();
    one.close();
    assert.equal(reopen(alice, "c1"), "from tab one");

    const three = openDraft(alice, "c1", sentBefore);
    const four = openDraft(alice, "c1", sentBefore);
    three.change("from tab three");
    mock.timers.tick(5_000);
    four.change("from tab four");
    mock.timers.tick(5_000);
    assert.equal(reopen(alice, "c1"), "from tab four");
    three.close();
    four.close();
  });

  test("a new chat gets a copy of the text in the never-sent chat its account left, and that chat keeps it", () => {
    save(alice, "d1", "half a question", neverSent);
    const second = openDraft(alice, "d2", neverSent);
    assert.equal(second.text, "");
    assert.equal(second.adopt(), "half a question");
    second.close();
    assert.equal(reopen(alice, "d1"), "half a question");
    assert.equal(reopen(alice, "d2"), "half a question");
    assert.equal(copiesOf("half a question"), 2);

    const third = openDraft(alice, "d3", neverSent);
    assert.equal(third.adopt(), "half a question", "the text follows to each new chat");
    third.close();
    const bobs = openDraft(bob, "d4", neverSent);
    assert.equal(bobs.adopt(), "", "another account never takes it");
    bobs.close();
  });

  test("once a chat's first message is sent, its later text stays with it", () => {
    let unsent = true;
    const chat = openDraft(alice, "d1", () => unsent);
    chat.change("first message");
    mock.timers.tick(5_000);
    // The send empties the composer, then the first message is accepted.
    chat.change("");
    unsent = false;
    chat.change("follow-up typed while the reply runs");
    chat.close();
    const next = openDraft(alice, "d2", neverSent);
    assert.equal(next.adopt(), "");
    next.close();
    assert.equal(reopen(alice, "d1"), "follow-up typed while the reply runs");
  });

  test("a send removes the chat's draft, also one another tab saved after this composer opened empty", () => {
    const tabOne = openDraft(alice, "c1", sentBefore);
    save(alice, "c1", "saved in tab two");
    tabOne.change("pasted and sent at once");
    tabOne.change("");
    assert.equal(reopen(alice, "c1"), "");
    tabOne.close();
  });

  test("after Sign out, a composer opened before it saves nothing, and one opened after saves", () => {
    const typing = openDraft(alice, "c1", sentBefore);
    typing.change("typed just before Sign out");
    forgetDrafts();
    page.dispatchEvent(new Event("pagehide"));
    typing.close();
    mock.timers.tick(5_000);
    assert.equal(copiesOf("typed just before Sign out"), 0);
    save(alice, "c1", "typed after signing in again");
    assert.equal(reopen(alice, "c1"), "typed after signing in again");
  });

  test("an id with a colon in it never shares a key with another account's chat", () => {
    const colonAccount = "a:b" as UserId;
    const plainAccount = "a" as UserId;
    save(colonAccount, "c", "draft of account a:b in chat c");
    save(plainAccount, "b:c", "draft of account a in chat b:c");
    assert.equal(reopen(colonAccount, "c"), "draft of account a:b in chat c");
    assert.equal(reopen(plainAccount, "b:c"), "draft of account a in chat b:c");
    forgetOtherAccounts(plainAccount);
    assert.equal(copiesOf("draft of account a:b"), 0);
    assert.equal(reopen(plainAccount, "b:c"), "draft of account a in chat b:c");
  });

  test("a saved chat never takes another chat's text", () => {
    save(alice, "d1", "left in a new chat", neverSent);
    const saved = openDraft(alice, "c9", sentBefore);
    assert.equal(saved.adopt(), "");
    saved.close();
    assert.equal(reopen(alice, "d1"), "left in a new chat");
  });

  test("an account keeps its newest drafts up to the cap, and other accounts keep theirs", () => {
    save(bob, "b0", "bob's draft");
    for (let index = 0; index <= MAX_DRAFTS; index += 1) {
      mock.timers.tick(1_000);
      save(alice, `c${index}`, `draft ${index}`);
    }
    assert.equal(reopen(alice, "c0"), "", "the oldest draft goes first");
    for (let index = 1; index <= MAX_DRAFTS; index += 1) assert.equal(reopen(alice, `c${index}`), `draft ${index}`);
    assert.equal(reopen(bob, "b0"), "bob's draft");
  });

  test("the first save below the cap reads none of the account's other drafts", () => {
    for (let index = 0; index < 5; index += 1) save(alice, `c${index}`, `draft ${index}`);
    const read = storage.getItem.bind(storage);
    const keys: string[] = [];
    storage.getItem = (key: string) => (keys.push(key), read(key));
    save(alice, "latest", "one more draft");
    storage.getItem = read;
    assert.deepEqual(keys.filter((key) => key.startsWith("orbit-draft:") && !key.endsWith(":latest")), []);
  });

  test("the draft just saved stays when the clock moved back since the others were saved", () => {
    for (let index = 0; index < MAX_DRAFTS; index += 1) save(alice, `c${index}`, `draft ${index}`);
    mock.timers.setTime(now - 24 * 60 * 60 * 1000);
    save(alice, "latest", "typed after the clock moved back");
    assert.equal(reopen(alice, "latest"), "typed after the clock moved back");
    const kept = Array.from({ length: MAX_DRAFTS }, (_, index) => reopen(alice, `c${index}`)).filter(Boolean);
    assert.equal(kept.length, MAX_DRAFTS - 1);
  });

  test("a stored value that does not parse opens as no draft, and the composer saves over it", () => {
    for (const broken of ["{oops", "null", "[]", "42", '"text"', JSON.stringify({ text: 5 }), JSON.stringify({ words: "hi" })]) {
      save(alice, "c1", "a draft about to break");
      const key = Array.from({ length: storage.length }, (_, index) => storage.key(index)!).find((name) => storage.getItem(name)!.includes("a draft about to break"))!;
      storage.setItem(key, broken);
      const draft = openDraft(alice, "c1", sentBefore);
      assert.equal(draft.text, "", broken);
      draft.change("typed over it");
      draft.close();
      assert.equal(reopen(alice, "c1"), "typed over it", broken);
    }
  });

  test("a browser that refuses storage never breaks the composer", () => {
    Object.defineProperty(page, "localStorage", {
      get() {
        throw new DOMException("The operation is insecure.", "SecurityError");
      },
    });
    const draft = openDraft(alice, "d1", neverSent);
    assert.equal(draft.text, "");
    assert.equal(draft.adopt(), "");
    draft.change("typed anyway");
    mock.timers.tick(5_000);
    page.dispatchEvent(new Event("pagehide"));
    draft.close();
    forgetDrafts();
  });

  test("a write the browser refuses for lack of room is skipped, and typing goes on", () => {
    save(alice, "c1", "fits");
    storage.setItem = () => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    };
    const draft = openDraft(alice, "c1", sentBefore);
    draft.change("does not fit");
    mock.timers.tick(5_000);
    draft.close();
    assert.equal(reopen(alice, "c1"), "fits");
  });

  test("when an account's app opens, every other account's drafts go and its own stay", () => {
    save(alice, "c1", "alice's draft");
    save(alice, "d1", "alice's new chat", neverSent);
    save(bob, "c2", "bob's draft");
    save(bob, "d2", "bob's new chat", neverSent);
    storage.setItem("orbit-unrelated", "kept");
    forgetOtherAccounts(alice);
    assert.equal(copiesOf("bob's"), 0);
    assert.equal(reopen(alice, "c1"), "alice's draft");
    const next = openDraft(alice, "d3", neverSent);
    assert.equal(next.adopt(), "alice's new chat");
    next.close();
    assert.equal(storage.getItem("orbit-unrelated"), "kept");
  });

  test("forgetting drafts removes every account's drafts and leaves other values alone", () => {
    save(alice, "c1", "alice's draft");
    save(bob, "c2", "bob's draft");
    save(alice, "d1", "alice's new chat", neverSent);
    storage.setItem("orbit-unrelated", "kept");
    forgetDrafts();
    assert.deepEqual(storage.values(), ["kept"]);
    const next = openDraft(alice, "d2", neverSent);
    assert.equal(next.adopt(), "");
    next.close();
  });
});
