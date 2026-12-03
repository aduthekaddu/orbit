import assert from "node:assert/strict";
import test from "node:test";
import { Chat } from "@ai-sdk/react";
import { RESUMABLE_STREAM_ID_HEADER as ASSISTANT_UI_STREAM_ID_HEADER } from "@assistant-ui/react-ai-sdk";
import type { UIMessage } from "ai";
import { orbitChatTransport } from "./chat-transport";
import type { TakeBack } from "./send-outcome";
import { RESUMABLE_STREAM_ID_HEADER } from "./reply-runs";
import { SERVER_TIME_HEADER } from "./thought-time";

function send(response: Response) {
  const transport = orbitChatTransport("c1", { api: "http://orbit.test/api/chat", fetch: async () => response });
  transport.setRuntime({
    thread: { getModelContext: () => undefined },
    threads: { mainItem: { initialize: async () => ({ remoteId: "local" }) } },
  } as never);
  const messages: UIMessage[] = [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }];
  return transport.sendMessages({ chatId: "c1", messageId: undefined, trigger: "submit-message", messages, abortSignal: undefined });
}

test("a refused chat request shows the route's error text, not the JSON body", async () => {
  await assert.rejects(send(Response.json({ error: "Message is too long." }, { status: 413 })), { message: "Message is too long." });
});

test("a refusal that is not the route's JSON keeps its body text", async () => {
  await assert.rejects(send(new Response("Bad gateway", { status: 502 })), { message: "Bad gateway" });
  await assert.rejects(send(Response.json({ detail: "x" }, { status: 400 })), { message: '{"detail":"x"}' });
});

test("resuming a reply requests its chat and reply ids with the SDK abort signal", async () => {
  const controller = new AbortController();
  let requested: Request | undefined;
  const statuses: number[] = [];
  const transport = orbitChatTransport("chat/id", {
    fetch: async (input, init) => {
      requested = new Request(new URL(String(input), "http://orbit.test"), init);
      return new Response(null, { status: 204 });
    },
    onReconnectResponse: (status) => statuses.push(status),
  });
  const stream = await transport.reconnectToStream({
    chatId: "assistant-ui-local-id",
    abortSignal: controller.signal,
    body: { replyId: "reply?id" },
  });
  assert.equal(stream, null);
  assert.equal(requested?.url, "http://orbit.test/api/chats/chat%2Fid/stream?replyId=reply%3Fid");
  assert.equal(requested?.method, "GET");
  assert.deepEqual(statuses, [204]);
  controller.abort();
  assert.equal(requested?.signal.aborted, true);
});

test("the server, transport, and assistant-ui agree on the reply id header", async () => {
  assert.equal(RESUMABLE_STREAM_ID_HEADER, ASSISTANT_UI_STREAM_ID_HEADER);
  const ids: string[] = [];
  const transport = orbitChatTransport("c1", {
    api: "http://orbit.test/api/chat",
    fetch: async () => new Response("data: [DONE]\n\n", {
      headers: { [RESUMABLE_STREAM_ID_HEADER]: "reply-id" },
    }),
    onReplyId: (id) => ids.push(id),
  });
  const stream = await transport.sendMessages({
    chatId: "local-id", messageId: undefined, messages: [],
    trigger: "submit-message", abortSignal: undefined,
  });
  await stream.cancel();
  assert.deepEqual(ids, ["reply-id"]);
});

test("an HTTP stream that closes before a terminal chunk is a disconnect", async () => {
  const transport = orbitChatTransport("c1", {
    fetch: async () => new Response('data: {"type":"start","messageId":"reply-id"}\n\ndata: {"type":"finish-step"}\n\n'),
  });
  const finished = Promise.withResolvers<boolean>();
  const chat = new Chat({ transport, onFinish: ({ isDisconnect }) => finished.resolve(isDisconnect) });
  await chat.sendMessage({ text: "hello" });
  assert.equal(await finished.promise, true);
  assert.equal(chat.messages.at(-1)?.id, "reply-id");
});

test("an abort chunk ends a stopped HTTP stream without reconnecting", async () => {
  const transport = orbitChatTransport("c1", {
    fetch: async () => new Response('data: {"type":"abort"}\n\ndata: [DONE]\n\n'),
  });
  const finished = Promise.withResolvers<boolean>();
  const chat = new Chat({ transport, onFinish: ({ isDisconnect }) => finished.resolve(isDisconnect) });
  await chat.sendMessage({ text: "hello" });
  assert.equal(await finished.promise, false);
});

test("the transport reports valid server timestamps on stream responses and ignores invalid ones", async () => {
  const times: number[] = [];
  const responses = [
    new Response("data: [DONE]\n\n", { headers: { [RESUMABLE_STREAM_ID_HEADER]: "a1", [SERVER_TIME_HEADER]: "1700000000000" } }),
    new Response("data: [DONE]\n\n", { headers: { [SERVER_TIME_HEADER]: "1700000005000" } }),
    new Response("data: [DONE]\n\n", { headers: { [SERVER_TIME_HEADER]: "not-a-timestamp" } }),
    new Response(null, { status: 500, headers: { [SERVER_TIME_HEADER]: "1700000099999" } }),
  ];
  const transport = orbitChatTransport("c1", {
    api: "http://orbit.test/api/chat",
    fetch: async () => responses.shift() ?? new Response(null, { status: 204 }),
    onServerTime: (time) => times.push(time),
  });
  const first = await transport.sendMessages({
    chatId: "local-id", messageId: undefined, messages: [], trigger: "submit-message", abortSignal: undefined,
  });
  await first.cancel();
  const second = await transport.reconnectToStream({ chatId: "local-id", body: { replyId: "a1" } });
  await second?.cancel();
  const third = await transport.reconnectToStream({ chatId: "local-id", body: { replyId: "a1" } });
  await third?.cancel();
  await assert.rejects(transport.reconnectToStream({ chatId: "local-id", body: { replyId: "a1" } }));
  assert.deepEqual(times, [1700000000000, 1700000005000]);
});

test("every send carries the picker's current choice: a new message, an edit, and a regenerate", async () => {
  const bodies: Record<string, unknown>[] = [];
  let choice = { connectionId: "conn-1", model: "claude-opus-5-5", effort: "high" as const };
  let editing: string | null = null;
  const transport = orbitChatTransport("c1", {
    api: "http://orbit.test/api/chat",
    fetch: async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response("data: [DONE]\n\n");
    },
    editMessageId: () => editing,
    modelChoice: () => choice,
  });
  transport.setRuntime({
    thread: { getModelContext: () => undefined },
    threads: { mainItem: { initialize: async () => ({ remoteId: "local" }) } },
  } as never);
  const messages: UIMessage[] = [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }];
  const sendWith = async (trigger: "submit-message" | "regenerate-message") => {
    const stream = await transport.sendMessages({ chatId: "c1", messageId: undefined, trigger, messages, abortSignal: undefined });
    await stream.cancel();
  };
  await sendWith("submit-message");
  editing = "u1";
  choice = { connectionId: "conn-2", model: "mock-reasoner", effort: "low" as never };
  await sendWith("submit-message");
  await sendWith("regenerate-message");
  assert.deepEqual(bodies.map((body) => body.modelChoice), [
    { connectionId: "conn-1", model: "claude-opus-5-5", effort: "high" },
    { connectionId: "conn-2", model: "mock-reasoner", effort: "low" },
    { connectionId: "conn-2", model: "mock-reasoner", effort: "low" },
  ]);
  assert.deepEqual(bodies.map((body) => body.editMessageId), [undefined, "u1", undefined]);
});

test("a chat with no choice yet sends none and lets the server resolve it", async () => {
  let body: Record<string, unknown> = {};
  const transport = orbitChatTransport("c1", {
    api: "http://orbit.test/api/chat",
    fetch: async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return new Response("data: [DONE]\n\n");
    },
    modelChoice: () => null,
  });
  transport.setRuntime({
    thread: { getModelContext: () => undefined },
    threads: { mainItem: { initialize: async () => ({ remoteId: "local" }) } },
  } as never);
  const stream = await transport.sendMessages({ chatId: "c1", messageId: undefined, trigger: "submit-message", messages: [], abortSignal: undefined });
  await stream.cancel();
  assert.equal("modelChoice" in body, false);
});

test("a chat send reports that it started before its answer arrives", async () => {
  const events: string[] = [];
  let answer: (response: Response) => void = () => {};
  const transport = orbitChatTransport("c1", {
    api: "http://orbit.test/api/chat",
    fetch: () => {
      events.push("fetch");
      return new Promise<Response>((resolve) => { answer = resolve; });
    },
    onSend: () => events.push("send"),
  });
  transport.setRuntime({
    thread: { getModelContext: () => undefined },
    threads: { mainItem: { initialize: async () => ({ remoteId: "local" }) } },
  } as never);
  const messages: UIMessage[] = [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }];
  const sent = transport.sendMessages({ chatId: "c1", messageId: undefined, trigger: "submit-message", messages, abortSignal: undefined });
  const { eventually } = await import("./eventually.mjs");
  await eventually(() => events.length, (count) => count === 2, { timeoutMs: 2_000, what: "the send to start" });
  assert.deepEqual(events, ["send", "fetch"]);
  answer(Response.json({ error: "Message is too long." }, { status: 413 }));
  await assert.rejects(sent, { message: "Message is too long." });
});

function sendWith(options: Parameters<typeof orbitChatTransport>[1], abortSignal?: AbortSignal) {
  const transport = orbitChatTransport("c1", { api: "http://orbit.test/api/chat", ...options });
  transport.setRuntime({
    thread: { getModelContext: () => undefined },
    threads: { mainItem: { initialize: async () => ({ remoteId: "local" }) } },
  } as never);
  const messages: UIMessage[] = [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }];
  return transport.sendMessages({ chatId: "c1", messageId: undefined, trigger: "submit-message", messages, abortSignal });
}

test("a draft's first send carries the tools it turned off", async () => {
  const bodies: unknown[] = [];
  await sendWith({
    disabledTools: () => ["web_search"],
    fetch: async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response("data: [DONE]\n\n");
    },
  }).catch(() => undefined);
  assert.deepEqual((bodies[0] as { disabledTools?: unknown }).disabledTools, ["web_search"]);
});

test("a saved chat's send carries no tools list", async () => {
  const bodies: unknown[] = [];
  await sendWith({
    disabledTools: () => undefined,
    fetch: async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response("data: [DONE]\n\n");
    },
  }).catch(() => undefined);
  assert.equal("disabledTools" in (bodies[0] as object), false);
});

test("a send waits for a pending tools save before the request leaves", async () => {
  let release!: () => void;
  const saved = new Promise<void>((resolve) => { release = resolve; });
  const events: string[] = [];
  const sending = sendWith({
    beforeSend: async () => {
      await saved;
      events.push("saved");
    },
    fetch: async () => {
      events.push("sent");
      return new Response("data: [DONE]\n\n");
    },
  }).catch(() => undefined);
  await Promise.resolve();
  assert.deepEqual(events, []);
  release();
  await sending;
  assert.deepEqual(events, ["saved", "sent"]);
});

test("Stop ends a send that waits for a tools save, and the request never leaves", { timeout: 2_000 }, async () => {
  const controller = new AbortController();
  const events: string[] = [];
  const sending = sendWith({
    beforeSend: () => new Promise<void>(() => {}),
    onSend: () => events.push("send"),
    fetch: async () => {
      events.push("fetch");
      return new Response("data: [DONE]\n\n");
    },
  }, controller.signal);
  controller.abort();
  await assert.rejects(sending, { name: "AbortError" });
  assert.deepEqual(events, []);
});

test("each regenerate action sends a new request identity", async () => {
  const identities: unknown[] = [];
  const transport = orbitChatTransport("c1", {
    fetch: async (_input, init) => {
      const body: { regenerationId?: unknown } = JSON.parse(String(init?.body));
      identities.push(body.regenerationId);
      return new Response("data: [DONE]\n\n");
    },
  });
  const messages: UIMessage[] = [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }];
  for (const trigger of ["submit-message", "regenerate-message", "regenerate-message"] as const) {
    const stream = await transport.sendMessages({ chatId: "c1", messageId: undefined, messages, trigger, abortSignal: undefined });
    await stream.cancel();
  }
  assert.equal(identities[0], undefined);
  assert.equal(typeof identities[1], "string");
  assert.equal(typeof identities[2], "string");
  assert.notEqual(identities[1], identities[2]);
});

const savedTurn: UIMessage[] = [
  { id: "u0", role: "user", parts: [{ type: "text", text: "hello" }] },
  { id: "a0", role: "assistant", parts: [{ type: "text", text: "pong" }] },
];
type Answer = (signal: AbortSignal | null | undefined) => Response | Promise<Response>;
const savedNothing = (status: number, error: string): Answer => () => Response.json({ error, saved: false }, { status });
const replied: Answer = () => new Response('data: {"type":"start"}\n\ndata: {"type":"finish"}\n\n', { headers: { [RESUMABLE_STREAM_ID_HEADER]: "reply" } });
const textOf = (message: UIMessage | undefined) => (message?.parts ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");

// A chat whose turn u0, a0 is saved, wired to Orbit's transport the way ChatPanel wires it: the SDK's onFinish settles
// the send, and a taken-back prompt leaves the thread for the composer.
function chatAnswering(answers: Answer[], options: Parameters<typeof orbitChatTransport>[1] = {}, { composerOpen = true } = {}) {
  const bodies: { trigger: string; messages: UIMessage[] }[] = [];
  const transport = orbitChatTransport("c1", {
    api: "http://orbit.test/api/chat",
    fetch: async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return answers.shift()!(init?.signal);
    },
    ...options,
  });
  transport.setRuntime({
    thread: { getModelContext: () => undefined },
    threads: { mainItem: { initialize: async () => ({ remoteId: "local" }) } },
  } as never);
  const chat = new Chat({ transport, messages: savedTurn, onFinish: () => transport.sends?.finish() });
  const composer: { text: string; error: string | null }[] = [];
  if (composerOpen) {
    transport.sends?.onTakeBack(({ prompt, error, text }) => {
      assert.equal(text, textOf(chat.messages.find((message) => message.id === prompt)));
      composer.push({ text, error });
      chat.clearError();
      chat.messages = chat.messages.filter((message) => message.id !== prompt);
    });
  }
  // After the chat closed, a prompt that comes back goes to the stored draft instead.
  const putBack: TakeBack[] = [];
  transport.sends?.afterClose((back) => putBack.push(back));
  return { chat, bodies, composer, putBack };
}

const ids = (messages: readonly UIMessage[]) => messages.map((message) => message.id);

for (const [status, error] of [[400, "Re-enter the API key for this connection in Settings."], [409, "A reply is still running."], [413, "Message is too long."]] as const) {
  test(`a ${status} that saved nothing takes the prompt off the thread at once, and the next message sends without it`, async () => {
    const { chat, bodies, composer } = chatAnswering([savedNothing(status, error), replied]);
    await chat.sendMessage({ text: "refused text" });
    assert.deepEqual(ids(chat.messages), ["u0", "a0"]);
    assert.deepEqual(composer, [{ text: "refused text", error }]);
    assert.equal(chat.error, undefined, "the reason shows in the composer, not as a failed reply with Retry");
    await chat.sendMessage({ text: "next" });
    assert.deepEqual(bodies[1].messages.map((message) => textOf(message)), ["hello", "pong", "next"]);
  });
}

test("a refused Regenerate keeps the saved prompt it retried, with its error and Retry", async () => {
  const { chat, composer } = chatAnswering([savedNothing(409, "A reply is still running.")]);
  await chat.regenerate();
  assert.deepEqual(ids(chat.messages), ["u0"]);
  assert.deepEqual(composer, []);
  assert.equal(chat.error?.message, "A reply is still running.");
});

test("a failure that does not say the server saved nothing keeps the prompt and its Retry", async (t) => {
  const unknown: Record<string, Answer> = {
    "a gateway's 502": () => new Response("Bad gateway", { status: 502 }),
    "a 502 after the route saved the prompt": () => Response.json({ error: "The model request failed" }, { status: 502 }),
    "a dropped connection": () => { throw new TypeError("Failed to fetch"); },
  };
  for (const [name, answer] of Object.entries(unknown)) {
    await t.test(name, async () => {
      const { chat, composer } = chatAnswering([answer]);
      await chat.sendMessage({ text: "maybe saved" });
      assert.equal(textOf(chat.messages.at(-1)), "maybe saved");
      assert.deepEqual(composer, []);
      assert.ok(chat.error);
    });
  }
});

test("Stop before the request leaves takes the prompt back, and the next message sends without it", async () => {
  const { eventually } = await import("./eventually.mjs");
  let held: Promise<void> | null = new Promise<void>(() => {});
  let waiting = false;
  const { chat, bodies, composer } = chatAnswering([replied], {
    beforeSend: () => {
      waiting = true;
      return held ?? Promise.resolve();
    },
  });
  const sending = chat.sendMessage({ text: "stopped early" });
  await eventually(() => waiting, Boolean, { timeoutMs: 2_000, what: "the send to wait for the tools save" });
  await chat.stop();
  await sending;
  assert.equal(bodies.length, 0);
  assert.deepEqual(ids(chat.messages), ["u0", "a0"]);
  assert.deepEqual(composer, [{ text: "stopped early", error: null }]);
  held = null;
  await chat.sendMessage({ text: "next" });
  assert.deepEqual(bodies[0].messages.map((message) => textOf(message)), ["hello", "pong", "next"]);
});

test("Stop after the request left keeps the prompt, since the server may have saved it", async () => {
  const { eventually } = await import("./eventually.mjs");
  const { chat, bodies, composer, putBack } = chatAnswering([(signal) => new Promise<Response>((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  })]);
  const sending = chat.sendMessage({ text: "in flight" });
  await eventually(() => bodies.length, (count) => count === 1, { timeoutMs: 2_000, what: "the request to leave" });
  await chat.stop();
  await sending;
  assert.equal(textOf(chat.messages.at(-1)), "in flight");
  assert.deepEqual(composer, []);
  assert.deepEqual(putBack, [], "the open chat keeps the prompt on its thread");
});

const unanswered: Answer = (signal) => new Promise<Response>((_resolve, reject) => {
  signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
});

test("a send cut off by its chat closing after the request left goes back to the draft as one the server may hold", async () => {
  const { eventually } = await import("./eventually.mjs");
  const { chat, bodies, putBack } = chatAnswering([unanswered], {}, { composerOpen: false });
  const sending = chat.sendMessage({ text: "sent as the chat closed" });
  await eventually(() => bodies.length, (count) => count === 1, { timeoutMs: 2_000, what: "the request to leave" });
  await chat.stop();
  await sending;
  assert.deepEqual(putBack, [{ saved: "maybe", prompt: bodies[0].messages.at(-1)?.id, text: "sent as the chat closed" }]);
});

test("a send the server refuses after its chat closed goes back to the draft with its text", async () => {
  const { chat, putBack } = chatAnswering([savedNothing(413, "Message is too long.")], {}, { composerOpen: false });
  await chat.sendMessage({ text: "refused after the chat closed" });
  assert.deepEqual(putBack.map(({ saved, text }) => ({ saved, text })), [{ saved: "no", text: "refused after the chat closed" }]);
});

test("a send stopped before it left, after its chat closed, goes back to the draft", async () => {
  const { eventually } = await import("./eventually.mjs");
  let waiting = false;
  const { chat, bodies, putBack } = chatAnswering([replied], {
    beforeSend: () => {
      waiting = true;
      return new Promise<void>(() => {});
    },
  }, { composerOpen: false });
  const sending = chat.sendMessage({ text: "never left" });
  await eventually(() => waiting, Boolean, { timeoutMs: 2_000, what: "the send to wait for the tools save" });
  await chat.stop();
  await sending;
  assert.equal(bodies.length, 0);
  assert.deepEqual(putBack.map(({ saved, text }) => ({ saved, text })), [{ saved: "no", text: "never left" }]);
});

test("a refused edit takes its unsaved message back, and the next message sends without it", async () => {
  let editing: string | null = "u0";
  const { chat, bodies, composer } = chatAnswering([savedNothing(409, "A reply is still running."), replied], {
    editMessageId: () => {
      const id = editing;
      editing = null;
      return id;
    },
  });
  await chat.sendMessage({ text: "edited" });
  assert.deepEqual(ids(chat.messages), ["u0", "a0"]);
  assert.deepEqual(composer, [{ text: "edited", error: "A reply is still running." }]);
  assert.equal(chat.error, undefined);
  await chat.sendMessage({ text: "next" });
  assert.deepEqual(bodies[1].messages.map((message) => textOf(message)), ["hello", "pong", "next"]);
});

test("a refusal belongs to its own request: a late Regenerate refusal leaves a newer send's prompt on the thread", async () => {
  const { eventually } = await import("./eventually.mjs");
  const held: ((response: Response) => void)[] = [];
  const later: Answer = () => new Promise<Response>((resolve) => { held.push(resolve); });
  const { chat, bodies, composer } = chatAnswering([later, later]);
  const regenerating = chat.regenerate();
  await eventually(() => bodies.length, (count) => count === 1, { timeoutMs: 2_000, what: "the Regenerate request to leave" });
  const sending = chat.sendMessage({ text: "fresh" });
  await eventually(() => bodies.length, (count) => count === 2, { timeoutMs: 2_000, what: "the new message's request to leave" });
  held[0](Response.json({ error: "The chat changed. Reload and try again.", saved: false }, { status: 409 }));
  await regenerating;
  assert.deepEqual(composer, [], "the refused Regenerate has no prompt of its own to take back");
  assert.equal(textOf(chat.messages.find((message) => message.role === "user" && textOf(message) === "fresh")), "fresh");
  held[1](new Response('data: {"type":"start"}\n\ndata: {"type":"finish"}\n\n', { headers: { [RESUMABLE_STREAM_ID_HEADER]: "reply" } }));
  await sending;
  assert.deepEqual(composer, []);
});

test("a refusal takes back the prompt of the request it answers, not of another one still waiting", async () => {
  const { eventually } = await import("./eventually.mjs");
  const held: ((response: Response) => void)[] = [];
  const later: Answer = () => new Promise<Response>((resolve) => { held.push(resolve); });
  const { chat, bodies, composer } = chatAnswering([later, later]);
  const first = chat.sendMessage({ text: "first" });
  await eventually(() => bodies.length, (count) => count === 1, { timeoutMs: 2_000, what: "the first request to leave" });
  const second = chat.sendMessage({ text: "second" });
  await eventually(() => bodies.length, (count) => count === 2, { timeoutMs: 2_000, what: "the second request to leave" });
  held[0](Response.json({ error: "Message is too long.", saved: false }, { status: 413 }));
  await first;
  assert.deepEqual(composer.map((back) => back.text), ["first"]);
  assert.ok(chat.messages.some((message) => textOf(message) === "second"));
  held[1](new Response('data: {"type":"start"}\n\ndata: {"type":"finish"}\n\n', { headers: { [RESUMABLE_STREAM_ID_HEADER]: "reply" } }));
  await second;
  assert.deepEqual(composer.map((back) => back.text), ["first"]);
});

test("the copy assistant-ui makes of the transport sends the open chat id and shares its send outcome", async () => {
  const bodies: { id: string }[] = [];
  const transport = orbitChatTransport("open-chat", {
    api: "http://orbit.test/api/chat",
    fetch: async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ error: "Message is too long.", saved: false }, { status: 413 });
    },
  });
  const copy = transport.__internal_clone();
  copy.setRuntime({
    thread: { getModelContext: () => undefined },
    threads: { mainItem: { initialize: async () => ({ remoteId: "local" }) } },
  } as never);
  const chat = new Chat({ transport: copy, messages: savedTurn, onFinish: () => transport.sends?.finish() });
  const taken: string[] = [];
  transport.sends?.onTakeBack(({ prompt }) => taken.push(prompt));
  await chat.sendMessage({ text: "too long" });
  assert.deepEqual(bodies.map((body) => body.id), ["open-chat"]);
  assert.deepEqual(taken, [chat.messages.at(-1)?.id]);
});
