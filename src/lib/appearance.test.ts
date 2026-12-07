import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_APPEARANCE,
  appearanceAttributes,
  appearanceSchema,
  applyAppearance,
  colorSchemeFor,
  nextPatch,
  parseAppearance,
  reduceSaveQueue,
  saveQueue,
  shownAppearance,
  themeColorFor,
  type Appearance,
  type SaveQueue,
  type SaveQueueEvent,
} from "./appearance";

test("appearanceAttributes turns each choice into one data attribute", () => {
  assert.deepEqual(appearanceAttributes(DEFAULT_APPEARANCE), {
    "data-theme": "dark",
    "data-text-size": "md",
    "data-reply-font": "sans",
    "data-chat-width": "normal",
    "data-accent": "pear",
  });
  assert.equal(DEFAULT_APPEARANCE.accent, "pear");
});

test("parseAppearance keeps known values and falls back per field", () => {
  assert.deepEqual(parseAppearance({ theme: "neon", textSize: "lg" }), { ...DEFAULT_APPEARANCE, textSize: "lg" });
  assert.deepEqual(parseAppearance({ theme: "light", textSize: 3, replyFont: "serif", chatWidth: "wide", accent: "rose", userId: "u" }), {
    theme: "light",
    textSize: "md",
    replyFont: "serif",
    chatWidth: "wide",
    accent: "pear",
  });
  assert.deepEqual(parseAppearance(undefined), DEFAULT_APPEARANCE);
  assert.deepEqual(parseAppearance("dark"), DEFAULT_APPEARANCE);
});

const NEW_ACCENTS = ["pear", "cobalt", "ink"];
const READS = [["sun", "pear"], ["sky", "cobalt"], ["rose", "pear"], ["sand", "ink"], ["pear", "pear"], ["cobalt", "cobalt"], ["ink", "ink"], ["violet", "pear"], ["toString", "pear"], [3, "pear"]] as const;

test("parseAppearance maps each legacy accent to its nearest new one and anything else to Pear", () => {
  for (const [stored, shown] of READS) assert.equal(parseAppearance({ accent: stored }).accent, shown, String(stored));
});

test("appearanceSchema takes only the new accent names", () => {
  for (const accent of NEW_ACCENTS) assert.equal(appearanceSchema.parse({ ...DEFAULT_APPEARANCE, accent }).accent, accent);
  for (const accent of ["sun", "sky", "rose", "sand", "violet"]) assert.equal(appearanceSchema.safeParse({ ...DEFAULT_APPEARANCE, accent }).success, false, accent);
});

test("applyAppearance never writes an accent outside the new set, whatever was stored", () => {
  for (const [stored] of READS) {
    const attributes = new Map<string, string>();
    const root = { getAttribute: (name: string) => attributes.get(name) ?? null, setAttribute: (name: string, value: string) => void attributes.set(name, value) };
    applyAppearance(parseAppearance({ accent: stored }), root as unknown as HTMLElement);
    assert.ok(NEW_ACCENTS.includes(attributes.get("data-accent") ?? ""), `${String(stored)} wrote ${attributes.get("data-accent")}`);
  }
});

test("themeColorFor gives one color per fixed theme and two media entries for system", () => {
  assert.equal(themeColorFor("dark"), "#1c1b19");
  assert.equal(themeColorFor("dim"), "#262523");
  assert.equal(themeColorFor("light"), "#f7f6f2");
  const system = themeColorFor("system");
  assert.ok(Array.isArray(system));
  assert.deepEqual(
    system.map((entry) => entry.media),
    ["(prefers-color-scheme: light)", "(prefers-color-scheme: dark)"],
  );
  assert.deepEqual(
    system.map((entry) => entry.color),
    [themeColorFor("light"), themeColorFor("dark")],
  );
});

test("colorSchemeFor tells the browser which form controls to draw", () => {
  assert.equal(colorSchemeFor("dark"), "dark");
  assert.equal(colorSchemeFor("dim"), "dark");
  assert.equal(colorSchemeFor("light"), "light");
  assert.equal(colorSchemeFor("system"), "light dark");
});

function run(start: Appearance, events: (SaveQueueEvent | "server-ok" | "server-fail")[], server = { ...start }) {
  let queue: SaveQueue = saveQueue(start);
  const sent: Partial<Appearance>[] = [];
  const flush = () => {
    const patch = nextPatch(queue);
    if (!patch) return;
    sent.push(patch);
    queue = reduceSaveQueue(queue, { type: "send" });
  };
  for (const event of events) {
    if (event === "server-ok") {
      Object.assign(server, queue.inFlight);
      queue = reduceSaveQueue(queue, { type: "saved", appearance: { ...server } });
    } else if (event === "server-fail") {
      queue = reduceSaveQueue(queue, { type: "failed", error: "Could not save" });
    } else {
      queue = reduceSaveQueue(queue, event);
    }
    flush();
  }
  return { queue, sent, server };
}

const select = (patch: Partial<Appearance>): SaveQueueEvent => ({ type: "select", patch });

test("rapid clicks on one field send at most two ordered saves that end on the last choice", () => {
  const { queue, sent, server } = run(DEFAULT_APPEARANCE, [
    select({ theme: "light" }),
    select({ theme: "dim" }),
    select({ theme: "system" }),
    "server-ok",
    "server-ok",
  ]);
  assert.deepEqual(sent, [{ theme: "light" }, { theme: "system" }]);
  assert.equal(server.theme, "system");
  assert.deepEqual(shownAppearance(queue), { ...DEFAULT_APPEARANCE, theme: "system" });
  assert.equal(queue.inFlight, null);
});

test("clicks on other fields while a save is out go together in one follow-up save", () => {
  const { sent, server, queue } = run(DEFAULT_APPEARANCE, [
    select({ theme: "dim" }),
    select({ textSize: "lg" }),
    select({ replyFont: "serif" }),
    select({ accent: "cobalt" }),
    "server-ok",
    "server-ok",
  ]);
  assert.deepEqual(sent, [{ theme: "dim" }, { textSize: "lg", replyFont: "serif", accent: "cobalt" }]);
  assert.deepEqual(server, { theme: "dim", textSize: "lg", replyFont: "serif", chatWidth: "normal", accent: "cobalt" });
  assert.deepEqual(queue.committed, server);
});

test("choosing the saved value again while idle sends nothing", () => {
  const { sent } = run(DEFAULT_APPEARANCE, [select({ theme: "dark" })]);
  assert.deepEqual(sent, []);
});

test("switching back to the saved value while a save is out sends it back", () => {
  const { sent, server } = run(DEFAULT_APPEARANCE, [select({ theme: "light" }), select({ theme: "dark" }), "server-ok", "server-ok"]);
  assert.deepEqual(sent, [{ theme: "light" }, { theme: "dark" }]);
  assert.equal(server.theme, "dark");
});

test("a failed save puts back only what it carried and keeps earlier saves", () => {
  const { queue } = run(DEFAULT_APPEARANCE, [
    select({ theme: "dim" }),
    select({ textSize: "lg" }),
    "server-ok",
    "server-fail",
  ]);
  assert.deepEqual(shownAppearance(queue), { ...DEFAULT_APPEARANCE, theme: "dim" });
  assert.equal(queue.error, "Could not save");
  assert.equal(queue.inFlight, null);
});

test("the next click clears the error", () => {
  const { queue } = run(DEFAULT_APPEARANCE, [select({ theme: "light" }), "server-fail", select({ accent: "ink" })]);
  assert.equal(queue.error, null);
  assert.deepEqual(queue.inFlight, { accent: "ink" });
});

test("a save keeps another tab's change to a field this card did not touch", () => {
  const server = { ...DEFAULT_APPEARANCE, accent: "ink" as const };
  const { queue } = run(DEFAULT_APPEARANCE, [select({ theme: "light" }), "server-ok"], server);
  assert.deepEqual(shownAppearance(queue), { ...DEFAULT_APPEARANCE, theme: "light", accent: "ink" });
});

test("a click made while a save is out still goes out when that save fails", () => {
  const { queue, sent, server } = run(DEFAULT_APPEARANCE, [select({ theme: "light" }), select({ textSize: "lg" }), "server-fail", "server-ok"]);
  assert.deepEqual(sent, [{ theme: "light" }, { textSize: "lg" }]);
  assert.deepEqual(server, { ...DEFAULT_APPEARANCE, textSize: "lg" });
  assert.deepEqual(shownAppearance(queue), { ...DEFAULT_APPEARANCE, textSize: "lg" });
  assert.equal(queue.error, "Could not save");
});

test("the server's appearance after a refresh replaces the saved state under any waiting clicks", () => {
  let queue = reduceSaveQueue(saveQueue(DEFAULT_APPEARANCE), { type: "failed", error: "Could not save" });
  queue = reduceSaveQueue(queue, { type: "synced", appearance: { ...DEFAULT_APPEARANCE, theme: "light" } });
  assert.deepEqual(shownAppearance(queue), { ...DEFAULT_APPEARANCE, theme: "light" });

  let busy = reduceSaveQueue(saveQueue(DEFAULT_APPEARANCE), { type: "select", patch: { accent: "ink" } });
  busy = reduceSaveQueue(busy, { type: "send" });
  busy = reduceSaveQueue(busy, { type: "synced", appearance: { ...DEFAULT_APPEARANCE, theme: "dim" } });
  assert.deepEqual(shownAppearance(busy), { ...DEFAULT_APPEARANCE, theme: "dim", accent: "ink" });
  assert.deepEqual(busy.inFlight, { accent: "ink" });

  const same = saveQueue(DEFAULT_APPEARANCE);
  assert.equal(reduceSaveQueue(same, { type: "synced", appearance: { ...DEFAULT_APPEARANCE } }), same);
});

test("a second theme change before the first one's frames end keeps theme-switching through its own repaint", () => {
  const attributes = new Map<string, string>();
  const classes = new Set<string>();
  const root = {
    getAttribute: (name: string) => attributes.get(name) ?? null,
    setAttribute: (name: string, value: string) => void attributes.set(name, value),
    classList: { add: (name: string) => void classes.add(name), remove: (name: string) => void classes.delete(name) },
  } as unknown as HTMLElement;
  let queue: (() => void)[] = [];
  const saved = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = ((callback: () => void) => queue.push(callback)) as typeof requestAnimationFrame;
  // One frame runs the callbacks queued before it; a callback queued during a frame waits for the next one.
  const frame = () => {
    const running = queue;
    queue = [];
    for (const callback of running) callback();
  };
  try {
    applyAppearance({ ...DEFAULT_APPEARANCE, theme: "light" }, root);
    assert.ok(classes.has("theme-switching"));
    frame();
    applyAppearance({ ...DEFAULT_APPEARANCE, theme: "dim" }, root);
    frame();
    assert.ok(classes.has("theme-switching"), "the first change's callback removed the class before the second change painted");
    frame();
    assert.ok(!classes.has("theme-switching"), "the class stayed after both changes had painted");
  } finally {
    globalThis.requestAnimationFrame = saved;
  }
});
