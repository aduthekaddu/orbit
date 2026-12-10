import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import type { ComponentType, ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { useChat } from "@ai-sdk/react";
import { AssistantRuntimeProvider } from "@assistant-ui/react";
import { useAISDKRuntime } from "@assistant-ui/react-ai-sdk";
import type { UIMessage } from "ai";
import { filePart } from "../../../scripts/qa/files-fixtures.mjs";
import { ChatFilesProvider, createChatFilesStore, type ChatFileMap } from "@/components/files/chat-files";
import { toRepository, type StoredMessage } from "@/lib/chat-tree";
import type { PublicConnection } from "@/lib/connections";
import type { ModelChoice } from "@/lib/model-choice";
import type { UserId } from "@/lib/policy";
import { ChatPanel } from "./chat-panel";
import { Thread } from "./thread";
import { TooltipProvider } from "@/components/ui/tooltip";

const router: AppRouterInstance = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {}, bfcacheId: "b1" };

const saved: StoredMessage[] = [
  { id: "u1", parentId: null, role: "user", parts: [{ type: "text", text: "hello" }] },
  { id: "a1", parentId: "u1", role: "assistant", parts: [{ type: "text", text: "pong" }] },
];

const connections: PublicConnection[] = [{ id: "conn-1", kind: "anthropic", label: "Anthropic", createdAt: new Date(0), keySet: true, keyReadable: true }];

function firstPaint(messages: StoredMessage[], liveReplyId?: string, choice: ModelChoice | null = { connectionId: "conn-1", model: "claude-opus-5-5", effort: "high" }) {
  return renderToString(
    <AppRouterContext.Provider value={router}>
      <PathnameContext.Provider value="/c/c1">
        <SearchParamsContext.Provider value={new URLSearchParams()}>
          <ChatPanel accountId={"user-1" as UserId} chatId="c1" initialHistory={toRepository(messages, messages.at(-1)?.id ?? null)} focusMessageId={null} choice={choice} connections={connections} canManageConnections liveReplyId={liveReplyId} />
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
  );
}

test("an empty chat paints its empty layout and no Jump to latest button before hydration", () => {
  const html = firstPaint([]);
  assert.match(html, /data-empty-chat/);
  assert.doesNotMatch(html, /data-scroll-to-bottom|Jump to latest/);
});

test("a chat with saved messages paints neither the empty layout nor a Jump to latest button before hydration", () => {
  const html = firstPaint(saved);
  assert.match(html, /placeholder="Ask anything"/);
  assert.doesNotMatch(html, /data-empty-chat/);
  assert.doesNotMatch(html, /data-scroll-to-bottom|Jump to latest/);
});

test("a chat with a live reply renders on the server without reading browser storage", () => {
  assert.match(firstPaint(saved.slice(0, 1), "a1"), /placeholder="Ask anything"/);
});

test("the composer chip names the chat's model and effort and opens the picker instead of leaving the chat", () => {
  const html = firstPaint(saved);
  // The chip's name, dot and effort are spans; its text reads model · Effort.
  assert.match(html.replace(/<\/?span[^>]*>/g, ""), /<button type="button" data-model-chip="true"[^>]*aria-haspopup="dialog"[^>]*>claude-opus-5-5 · High</);
  assert.doesNotMatch(html, /href="\/settings"/);
});

test("a chat whose choice cannot resolve still shows a chip that opens the picker", () => {
  const html = firstPaint(saved, undefined, null);
  assert.match(html, /<button type="button" data-model-chip="true"[^>]*aria-haspopup="dialog"[^>]*>.*Model</);
});

// ChatPanel's runtime loads saved messages in an effect after hydration, so its first paint holds a skeleton. A runtime
// that starts with the saved message renders the same Thread on the server, through the SDK's own message converter.
function SavedThread({ messages, files = {} }: { messages: UIMessage[]; files?: ChatFileMap }) {
  const runtime = useAISDKRuntime(useChat({ messages }));
  return (
    <AppRouterContext.Provider value={router}>
      <AssistantRuntimeProvider runtime={runtime}>
        <ChatFilesProvider store={createChatFilesStore(files)}>
          <Thread ready needsOwnConnection={false} saved="text" />
        </ChatFilesProvider>
      </AssistantRuntimeProvider>
    </AppRouterContext.Provider>
  );
}

test("a saved message whose id holds a line break renders", () => {
  const html = renderToString(<SavedThread messages={[{ id: "two\nlines", role: "user", parts: [{ type: "text", text: "a prompt with an odd id" }] }]} />);
  assert.ok(html.includes("a prompt with an odd id"));
});

test("a long saved chat with a line break in an old message id mounts its latest messages", () => {
  const messages: UIMessage[] = Array.from({ length: 40 }, (_, index) => ({
    id: index === 3 ? "two\nlines" : `m${index}`,
    role: index % 2 === 0 ? "user" : "assistant",
    parts: [{ type: "text", text: `text of message ${index}` }],
  }));
  const html = renderToString(<SavedThread messages={messages} />);
  const mounted = [...html.matchAll(/data-message-id="([^"]*)"/g)].map((match) => match[1]);
  assert.equal(mounted.at(-1), "m39");
  assert.ok(mounted.length <= 12, `${mounted.length} mounted`);
});

test("a saved file-only message exposes its private attachment instead of an empty bubble", () => {
  const file = filePart("4ed98ed4-cdbf-4922-a090-aa701c291c4f", "private-file-fixture.txt", "text/plain");
  const html = renderToString(<SavedThread messages={[{ id: "only-file", role: "user", parts: [file] }]} />);
  assert.ok(html.includes(file.filename), "the user can identify the stored attachment in the chat runtime");
  assert.equal(html.includes("data:text/plain"), false);
  assert.match(html, /aria-label="Download private-file-fixture\.txt"[^>]*href="\/api\/files\/4ed98ed4-cdbf-4922-a090-aa701c291c4f"|href="\/api\/files\/4ed98ed4-cdbf-4922-a090-aa701c291c4f"[^>]*aria-label="Download private-file-fixture\.txt"/);
});

test("a saved file the owner deleted reads File deleted and offers no download", () => {
  const id = "4ed98ed4-cdbf-4922-a090-aa701c291c4f";
  const file = filePart(id, "chart.png", "image/png");
  const html = renderToString(<SavedThread
    messages={[{ id: "u1", role: "user", parts: [{ type: "text", text: "What does this show?" }, file] }]}
    files={{ [id]: { name: "chart.png", kind: "image", mediaType: "image/png", size: 68, textChars: null, state: "deleted", messageId: "u1" } }}
  />);
  assert.ok(html.includes("File deleted"));
  assert.equal(html.includes(`href="/api/files/${id}"`), false);
  assert.equal(html.includes("?preview=1"), false);
});

test("a saved chat's actions expose a second action with no files", async () => {
  const source = path.resolve("src/components/chat/chat-actions.tsx");
  assert.ok(fs.existsSync(source), "the shared ChatActions toolbar and its action slot are missing");
  const { ChatActions } = await import(source) as { ChatActions: ComponentType<{ chatId: string; children: ReactNode }> };
  const html = renderToString(
    <AppRouterContext.Provider value={router}>
      <PathnameContext.Provider value="/c/c1">
        <SearchParamsContext.Provider value={new URLSearchParams()}>
          {/* The header buttons carry tooltips, and the shell provides their provider. */}
          <TooltipProvider>
            <ChatActions chatId="c1"><button type="button">Second chat action</button></ChatActions>
          </TooltipProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
  );
  assert.ok(html.includes("Second chat action"), "the second action is available when the file count is zero");
});
