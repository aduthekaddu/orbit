import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import test from "node:test";

// useAISDKChat() returns a new object on every streamed token, so each component that calls it renders again per
// token. Called from a message or a part of one, that renders the whole thread per token: a 60-turn chat streamed at
// about 10 frames a second. These callers render once per chat, or draw from the live messages and status.
const ALLOWED = new Map([
  ["src/components/chat/chat-handle.tsx", "the one subscriber behind useChatHandle"],
  ["src/components/chat/reply-link.tsx", "ReplyLink renders once per chat, above the thread"],
  ["src/components/chat/stopped-run-sync.tsx", "StoppedRunSync renders once per chat, above the thread"],
  ["src/components/tools/mcp-call-card.tsx", "an MCP card draws its state from the live messages and status"],
]);

test("components read the live chat through useChatHandle, not useAISDKChat", () => {
  const callers = globSync("src/**/*.{ts,tsx}")
    .filter((file) => !/\.test\.tsx?$/.test(file))
    // Any mention counts, so an aliased import or a call with a type argument cannot slip past.
    .filter((file) => /\buseAISDKChat\b/.test(readFileSync(file, "utf8")));
  assert.deepEqual(
    callers.filter((file) => !ALLOWED.has(file)),
    [],
    "Call useChatHandle() from src/components/chat/chat-handle.tsx and read the chat inside the event handler. useAISDKChat() renders its caller again on every streamed token.",
  );
  assert.deepEqual([...ALLOWED.keys()].filter((file) => !callers.includes(file)), [], "Remove ALLOWED entries that no longer call useAISDKChat().");
});
