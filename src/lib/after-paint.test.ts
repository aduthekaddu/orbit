import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { afterPaint } from "./after-paint";

// A page with a frame loop that the test steps by hand, and a visibility the test changes.
type Listener = () => void;
let visibility: "visible" | "hidden";
let frames: Map<number, () => void>;
let nextFrame: number;
let listeners: Set<Listener>;
const saved = { document: globalThis.document, raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame };

beforeEach(() => {
  visibility = "visible";
  frames = new Map();
  nextFrame = 1;
  listeners = new Set();
  Object.assign(globalThis, {
    document: {
      get visibilityState() {
        return visibility;
      },
      addEventListener: (_type: string, listener: Listener) => listeners.add(listener),
      removeEventListener: (_type: string, listener: Listener) => listeners.delete(listener),
    },
    requestAnimationFrame: (callback: () => void) => {
      frames.set(nextFrame, callback);
      return nextFrame++;
    },
    cancelAnimationFrame: (id: number) => frames.delete(id),
  });
});

afterEach(() => {
  Object.assign(globalThis, { document: saved.document, requestAnimationFrame: saved.raf, cancelAnimationFrame: saved.caf });
});

const drawFrame = () => {
  const due = [...frames.values()];
  frames.clear();
  for (const callback of due) callback();
};
const hide = () => {
  visibility = "hidden";
  for (const listener of [...listeners]) listener();
};
// Messages queued before this call have been delivered when it resolves.
const messages = () =>
  new Promise<void>((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });

test("the callback runs once, in the task after the frame is drawn", async () => {
  let ran = 0;
  afterPaint(() => ran++);
  assert.equal(ran, 0);
  drawFrame();
  assert.equal(ran, 0, "not inside the frame");
  await messages();
  await messages();
  assert.equal(ran, 1);
  assert.equal(listeners.size, 0, "the visibility listener is gone");
});

test("a tab that becomes hidden before the frame runs the callback at once, and the frame does not run it again", async () => {
  let ran = 0;
  afterPaint(() => ran++);
  hide();
  assert.equal(ran, 1);
  assert.equal(frames.size, 0, "the frame request is cancelled");
  drawFrame();
  await messages();
  await messages();
  assert.equal(ran, 1);
});

test("a tab that is hidden when called runs the callback at once", () => {
  visibility = "hidden";
  let ran = 0;
  afterPaint(() => ran++);
  assert.equal(ran, 1);
  assert.equal(frames.size, 0);
});

test("a cancelled callback never runs, on the frame or on hiding", async () => {
  let ran = 0;
  const cancel = afterPaint(() => ran++);
  cancel();
  assert.equal(frames.size, 0);
  assert.equal(listeners.size, 0);
  hide();
  drawFrame();
  await messages();
  await messages();
  assert.equal(ran, 0);
});

test("a cancel after the frame, before the message arrives, still stops it", async () => {
  let ran = 0;
  const cancel = afterPaint(() => ran++);
  drawFrame();
  cancel();
  await messages();
  await messages();
  assert.equal(ran, 0);
});
