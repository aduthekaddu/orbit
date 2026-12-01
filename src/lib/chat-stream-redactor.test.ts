import assert from "node:assert/strict";
import test from "node:test";
import { readUIMessageStream, simulateReadableStream, type UIMessage, type UIMessageChunk } from "ai";
import { REDACTED, Redactor } from "./chat-errors";
import { eventually } from "./eventually.mjs";
import { assertLinearGrowth } from "./measure-growth";
import { redactUIMessageStream } from "./chat-stream-redactor";
import { redactPartsCrossBoundary } from "./messages";

const PROVIDER_KEY = "made-up-provider-key-0001";
const TAVILY_KEY = "made-up-tavily-key-0002";
const GITHUB_TOKEN = "made-up-github-token-0003";

async function collectRedacted(chunks: UIMessageChunk[], redactor: Redactor): Promise<UIMessageChunk[]> {
  const out: UIMessageChunk[] = [];
  for await (const chunk of simulateReadableStream({ chunks, initialDelayInMs: null, chunkDelayInMs: null }).pipeThrough(redactUIMessageStream(redactor))) {
    out.push(chunk);
  }
  return out;
}

async function collectWith(chunks: UIMessageChunk[], redactor: Redactor, options: { maxHeldChars?: number }): Promise<UIMessageChunk[]> {
  const out: UIMessageChunk[] = [];
  for await (const chunk of simulateReadableStream({ chunks, initialDelayInMs: null, chunkDelayInMs: null }).pipeThrough(redactUIMessageStream(redactor, options))) {
    out.push(chunk);
  }
  return out;
}

async function reconstructMessage(chunks: UIMessageChunk[]): Promise<UIMessage> {
  let latest: UIMessage | undefined;
  for await (const message of readUIMessageStream({ stream: simulateReadableStream({ chunks, initialDelayInMs: null, chunkDelayInMs: null }) })) {
    latest = message;
  }
  assert.ok(latest, "readUIMessageStream produced no message");
  return latest;
}

test("reasoning-delta and text-delta preserve and redact providerMetadata across holdback, empty deltas, and zero-holdback", async () => {
  const redactor = new Redactor({ apiKey: PROVIDER_KEY, tavilyApiKey: TAVILY_KEY, githubToken: GITHUB_TOKEN });
  const input: UIMessageChunk[] = [
    { type: "start", messageId: "m-meta-1" },
    { type: "reasoning-start", id: "r1" },
    {
      type: "reasoning-delta",
      id: "r1",
      delta: "short thought",
      providerMetadata: { anthropic: { signature: "sig-held-1", trace: `token ${PROVIDER_KEY}` } },
    },
    { type: "reasoning-end", id: "r1" },
    { type: "reasoning-start", id: "r2" },
    { type: "reasoning-delta", id: "r2", delta: "longer reasoning text that exceeds the stream holdback window easily" },
    {
      type: "reasoning-delta",
      id: "r2",
      delta: "",
      providerMetadata: { anthropic: { signature: "sig-empty-delta-2" } },
    },
    { type: "reasoning-end", id: "r2" },
    { type: "text-start", id: "t1" },
    {
      type: "text-delta",
      id: "t1",
      delta: "prefix ",
      providerMetadata: { openai: { itemId: "item-1", [TAVILY_KEY]: `leak ${GITHUB_TOKEN}` } },
    },
    { type: "text-delta", id: "t1", delta: "followed by enough normal words to flush the active stream buffer" },
    { type: "text-end", id: "t1" },
    { type: "finish", finishReason: "stop" },
  ];

  const redacted = await collectRedacted(input, redactor);
  const serialized = JSON.stringify(redacted);
  assert.equal(serialized.includes(PROVIDER_KEY), false, `provider key leaked in chunks: ${serialized}`);
  assert.equal(serialized.includes(TAVILY_KEY), false, `tavily key leaked in chunks: ${serialized}`);
  assert.equal(serialized.includes(GITHUB_TOKEN), false, `github token leaked in chunks: ${serialized}`);

  const message = await reconstructMessage(redacted);
  const r1 = message.parts.find((p) => p.type === "reasoning" && p.text === "short thought");
  const r2 = message.parts.find((p) => p.type === "reasoning" && p.text.startsWith("longer reasoning"));
  const t1 = message.parts.find((p) => p.type === "text");
  assert.ok(r1 && r1.type === "reasoning");
  assert.ok(r2 && r2.type === "reasoning");
  assert.ok(t1 && t1.type === "text");

  assert.deepEqual(r1.providerMetadata, { anthropic: { signature: "sig-held-1", trace: `token ${REDACTED}` } });
  assert.deepEqual(r2.providerMetadata, { anthropic: { signature: "sig-empty-delta-2" } });
  assert.deepEqual(t1.providerMetadata, { openai: { itemId: "item-1", [REDACTED]: `leak ${REDACTED}` } });

  // Zero-holdback fast path (no long secrets configured) must also keep empty-delta providerMetadata.
  const noLong = new Redactor({ apiKey: "ollama", tavilyApiKey: "", githubToken: "" });
  const zeroChunks = await collectRedacted(
    [
      { type: "start", messageId: "m-zero" },
      { type: "reasoning-start", id: "rz" },
      { type: "reasoning-delta", id: "rz", delta: "thinking" },
      { type: "reasoning-delta", id: "rz", delta: "", providerMetadata: { anthropic: { signature: "sig-zero" } } },
      { type: "reasoning-end", id: "rz" },
      { type: "finish", finishReason: "stop" },
    ],
    noLong,
  );
  const zeroMessage = await reconstructMessage(zeroChunks);
  const rz = zeroMessage.parts.find((p) => p.type === "reasoning");
  assert.ok(rz && rz.type === "reasoning");
  assert.equal(rz.text, "thinking");
  assert.deepEqual(rz.providerMetadata, { anthropic: { signature: "sig-zero" } });
});

test("cross-part redacted deltas keep each part's own providerMetadata even when a part's text redacts to empty", async () => {
  const redactor = new Redactor({ apiKey: PROVIDER_KEY, tavilyApiKey: "", githubToken: "" });
  const input: UIMessageChunk[] = [
    { type: "start", messageId: "m-cross-meta" },
    { type: "text-start", id: "t1" },
    { type: "text-delta", id: "t1", delta: "made-up-", providerMetadata: { provider: { part: "first" } } },
    { type: "text-end", id: "t1" },
    { type: "text-start", id: "t2" },
    { type: "text-delta", id: "t2", delta: "provider-key-0001", providerMetadata: { provider: { part: "second" } } },
    { type: "text-end", id: "t2" },
    { type: "finish", finishReason: "stop" },
  ];

  const redacted = await collectRedacted(input, redactor);
  const message = await reconstructMessage(redacted);
  const textParts = message.parts.filter((p) => p.type === "text");
  assert.equal(textParts.length, 2);
  assert.equal(textParts[0].text, REDACTED);
  assert.deepEqual(textParts[0].providerMetadata, { provider: { part: "first" } });
  assert.equal(textParts[1].text, "");
  assert.deepEqual(textParts[1].providerMetadata, { provider: { part: "second" } });
});

test("credentials split across text, reasoning, and tool-input deltas with interleaved non-text chunks are masked", async () => {
  const redactor = new Redactor({ apiKey: PROVIDER_KEY, tavilyApiKey: TAVILY_KEY, githubToken: GITHUB_TOKEN });
  const basic = Buffer.from(`user:${PROVIDER_KEY}`).toString("base64");
  const midBasic = 10;

  const interleavedCases: Array<{ name: string; middle: UIMessageChunk }> = [
    { name: "message-metadata", middle: { type: "message-metadata", messageMetadata: { step: 1 } } },
    { name: "source-url", middle: { type: "source-url", sourceId: "s1", url: "https://example.com" } },
    { name: "source-document", middle: { type: "source-document", sourceId: "d1", mediaType: "text/plain", title: "doc" } },
    { name: "file", middle: { type: "file", mediaType: "text/plain", url: "data:text/plain;base64,aGk=" } },
    { name: "custom", middle: { type: "custom", kind: "vendor.ping" } },
    { name: "data-progress", middle: { type: "data-progress", data: { pct: 50 } } as UIMessageChunk },
    { name: "tool-output-denied", middle: { type: "tool-output-denied", toolCallId: "denied-1" } },
  ];

  for (const { name, middle } of interleavedCases) {
    const input: UIMessageChunk[] = [
      { type: "start", messageId: `m-${name}` },
      { type: "text-start", id: "t1" },
      { type: "text-delta", id: "t1", delta: "Secret: made-up-" },
      middle,
      { type: "text-delta", id: "t1", delta: `provider-key-0001 and Basic ${basic.slice(0, midBasic)}` },
      middle,
      { type: "text-delta", id: "t1", delta: `${basic.slice(midBasic)} end` },
      { type: "text-end", id: "t1" },
      { type: "reasoning-start", id: "r1" },
      { type: "reasoning-delta", id: "r1", delta: "check made-up-tavily-" },
      middle,
      { type: "reasoning-delta", id: "r1", delta: "key-0002 done" },
      { type: "reasoning-end", id: "r1" },
      { type: "finish", finishReason: "stop" },
    ];

    const redacted = await collectRedacted(input, redactor);
    const serialized = JSON.stringify(redacted);
    assert.equal(serialized.includes("made-up-"), false, `${name}: leaked literal prefix: ${serialized}`);
    assert.equal(serialized.includes("provider-key-0001"), false, `${name}: leaked literal suffix: ${serialized}`);
    assert.equal(serialized.includes("key-0002"), false, `${name}: leaked reasoning suffix: ${serialized}`);
    assert.equal(serialized.includes(basic.slice(6)), false, `${name}: leaked Basic-auth suffix: ${serialized}`);

    const textJoined = redacted
      .filter((c): c is Extract<UIMessageChunk, { type: "text-delta" }> => c.type === "text-delta")
      .map((c) => c.delta)
      .join("");
    assert.equal(textJoined, redactor.text(`Secret: ${PROVIDER_KEY} and Basic ${basic} end`), `${name}: text mismatch`);

    const reasoningJoined = redacted
      .filter((c): c is Extract<UIMessageChunk, { type: "reasoning-delta" }> => c.type === "reasoning-delta")
      .map((c) => c.delta)
      .join("");
    assert.equal(reasoningJoined, `check ${REDACTED} done`, `${name}: reasoning mismatch`);
  }

  // Interleaved message-metadata between tool-input deltas must not split tool-input redaction either.
  const toolInputChunks = await collectRedacted(
    [
      { type: "tool-input-start", toolCallId: "c1", toolName: "render_ui" },
      { type: "tool-input-delta", toolCallId: "c1", inputTextDelta: '{"k":"made-up-github-' },
      { type: "message-metadata", messageMetadata: { step: 2 } },
      { type: "tool-input-delta", toolCallId: "c1", inputTextDelta: 'token-0003"}' },
      { type: "tool-input-available", toolCallId: "c1", toolName: "render_ui", input: { k: GITHUB_TOKEN } },
      { type: "finish", finishReason: "stop" },
    ],
    redactor,
  );
  const toolDeltaText = toolInputChunks
    .filter((c): c is Extract<UIMessageChunk, { type: "tool-input-delta" }> => c.type === "tool-input-delta")
    .map((c) => c.inputTextDelta)
    .join("");
  assert.equal(toolDeltaText, '{"k":"[redacted]"}');
  assert.equal(JSON.stringify(toolInputChunks).includes("made-up-github-"), false);

  // Interleaved chunk during State 3 (closed t1 + active t2 with deferred start) keeps cross-part masking and chunk order.
  const state3Chunks = await collectRedacted(
    [
      { type: "start", messageId: "m-state3" },
      { type: "text-start", id: "t1" },
      { type: "text-delta", id: "t1", delta: "made-up-" },
      { type: "text-end", id: "t1" },
      { type: "text-start", id: "t2" },
      { type: "text-delta", id: "t2", delta: "provider-" },
      { type: "source-url", sourceId: "s-mid", url: "https://example.com" },
      { type: "text-delta", id: "t2", delta: "key-0001!" },
      { type: "text-end", id: "t2" },
      { type: "finish", finishReason: "stop" },
    ],
    redactor,
  );
  const state3Text = state3Chunks
    .filter((c): c is Extract<UIMessageChunk, { type: "text-delta" }> => c.type === "text-delta")
    .map((c) => c.delta)
    .join("");
  assert.equal(state3Text, `${REDACTED}!`);
  assert.equal(JSON.stringify(state3Chunks).includes("made-up-"), false);
  const t2StartIdx = state3Chunks.findIndex((c) => c.type === "text-start" && c.id === "t2");
  const sourceIdx = state3Chunks.findIndex((c) => c.type === "source-url");
  const t2EndIdx = state3Chunks.findIndex((c) => c.type === "text-end" && c.id === "t2");
  assert.ok(t2StartIdx >= 0 && sourceIdx > t2StartIdx && t2EndIdx > sourceIdx, `unexpected State 3 chunk order: ${JSON.stringify(state3Chunks)}`);

  // Interleaved reasoning block inside an open text part keeps the open text stream intact.
  const nestedReasoning = await collectRedacted(
    [
      { type: "start", messageId: "m-nested" },
      { type: "text-start", id: "t1" },
      { type: "text-delta", id: "t1", delta: "made-up-" },
      { type: "reasoning-start", id: "r1" },
      { type: "reasoning-delta", id: "r1", delta: "thinking" },
      { type: "reasoning-end", id: "r1" },
      { type: "text-delta", id: "t1", delta: "provider-key-0001" },
      { type: "text-end", id: "t1" },
      { type: "finish", finishReason: "stop" },
    ],
    redactor,
  );
  const nestedMessage = await reconstructMessage(nestedReasoning);
  const nestedText = nestedMessage.parts.find((p) => p.type === "text");
  assert.ok(nestedText && nestedText.type === "text");
  assert.equal(nestedText.text, REDACTED);
});

test("text parts whose deltas interleave by id show no credential split within a part or across the two", async () => {
  const redactor = new Redactor({ apiKey: PROVIDER_KEY });
  const cut = 9;
  const within: UIMessageChunk[] = [
    { type: "start" },
    { type: "text-start", id: "t1" },
    { type: "text-start", id: "t2" },
    { type: "text-delta", id: "t1", delta: `say ${PROVIDER_KEY.slice(0, cut)}` },
    { type: "text-delta", id: "t2", delta: "other" },
    { type: "text-delta", id: "t1", delta: `${PROVIDER_KEY.slice(cut)} done` },
    { type: "text-end", id: "t1" },
    { type: "text-end", id: "t2" },
    { type: "finish" },
  ];
  const across: UIMessageChunk[] = [
    { type: "start" },
    { type: "text-start", id: "t1" },
    { type: "text-start", id: "t2" },
    { type: "text-delta", id: "t2", delta: `${PROVIDER_KEY.slice(cut)} done` },
    { type: "text-delta", id: "t1", delta: `say ${PROVIDER_KEY.slice(0, cut)}` },
    { type: "text-end", id: "t1" },
    { type: "text-end", id: "t2" },
    { type: "finish" },
  ];
  const texts = async (chunks: UIMessageChunk[]) =>
    (await reconstructMessage(await collectRedacted(chunks, redactor))).parts.map((part) => (part.type === "text" ? part.text : part.type));
  assert.deepEqual(await texts(within), [`say ${REDACTED} done`, "other"]);
  assert.deepEqual(await texts(across), [`say ${REDACTED}`, " done"]);
});

test("a tool call that arrives while a text part is held stays after that part", async () => {
  const redactor = new Redactor({ apiKey: PROVIDER_KEY });
  const chunks: UIMessageChunk[] = [
    { type: "start" },
    { type: "text-start", id: "t1" },
    { type: "text-delta", id: "t1", delta: "first" },
    { type: "text-end", id: "t1" },
    { type: "text-start", id: "t2" },
    { type: "text-delta", id: "t2", delta: "second" },
    { type: "tool-input-start", toolCallId: "c1", toolName: "lookup" },
    { type: "tool-input-delta", toolCallId: "c1", inputTextDelta: "{}" },
    { type: "tool-input-available", toolCallId: "c1", toolName: "lookup", input: {} },
    { type: "text-end", id: "t2" },
    { type: "finish" },
  ];
  const message = await reconstructMessage(await collectRedacted(chunks, redactor));
  assert.deepEqual(message.parts.map((part) => part.type), ["text", "text", "tool-lookup"]);
});

const signature = (chunks: UIMessageChunk[]) =>
  chunks.map((chunk) => {
    if (chunk.type === "text-delta" || chunk.type === "reasoning-delta") return `${chunk.type}:${chunk.id}:${chunk.delta}`;
    if ("id" in chunk) return `${chunk.type}:${chunk.id}`;
    return chunk.type;
  });

test("a stream that stops with three text parts open sends every part and the abort, once each, in order", async () => {
  const redactor = new Redactor({ apiKey: PROVIDER_KEY });
  const opening: UIMessageChunk[] = [
    { type: "start" },
    { type: "text-start", id: "t1" },
    { type: "text-delta", id: "t1", delta: "one" },
    { type: "text-start", id: "t2" },
    { type: "text-delta", id: "t2", delta: "two" },
    { type: "text-start", id: "t3" },
    { type: "text-delta", id: "t3", delta: "three" },
  ];
  const parts = ["text-start:t1", "text-delta:t1:one", "text-start:t2", "text-delta:t2:two", "text-start:t3", "text-delta:t3:three"];
  assert.deepEqual(signature(await collectRedacted([...opening, { type: "abort" }], redactor)), ["start", ...parts, "abort"]);
  assert.deepEqual(signature(await collectRedacted(opening, redactor)), ["start", ...parts]);
  const withEnds = await collectRedacted([...opening, { type: "text-end", id: "t3" }, { type: "abort" }], redactor);
  assert.deepEqual(signature(withEnds), ["start", ...parts, "text-end:t3", "abort"]);
});

test("a key that a reasoning part separates from its other half is masked in the text, live and saved", async () => {
  const redactor = new Redactor({ apiKey: PROVIDER_KEY, tavilyApiKey: TAVILY_KEY });
  const cut = 9;
  const textFirst: UIMessageChunk[] = [
    { type: "start" },
    { type: "text-start", id: "t1" },
    { type: "text-delta", id: "t1", delta: `say ${PROVIDER_KEY.slice(0, cut)}` },
    { type: "text-end", id: "t1" },
    { type: "reasoning-start", id: "r1" },
    { type: "reasoning-delta", id: "r1", delta: "thinking about it for a while" },
    { type: "reasoning-end", id: "r1" },
    { type: "text-start", id: "t2" },
    { type: "text-delta", id: "t2", delta: `${PROVIDER_KEY.slice(cut)} done` },
    { type: "text-end", id: "t2" },
    { type: "finish" },
  ];
  const reasoningFirst: UIMessageChunk[] = [
    { type: "start" },
    { type: "reasoning-start", id: "r1" },
    { type: "reasoning-delta", id: "r1", delta: `check ${TAVILY_KEY.slice(0, cut)}` },
    { type: "reasoning-end", id: "r1" },
    { type: "text-start", id: "t1" },
    { type: "text-delta", id: "t1", delta: "an answer in between" },
    { type: "text-end", id: "t1" },
    { type: "reasoning-start", id: "r2" },
    { type: "reasoning-delta", id: "r2", delta: `${TAVILY_KEY.slice(cut)} done` },
    { type: "reasoning-end", id: "r2" },
    { type: "finish" },
  ];
  for (const [name, chunks, kind] of [["text", textFirst, "text-delta"], ["reasoning", reasoningFirst, "reasoning-delta"]] as const) {
    const redacted = await collectRedacted(chunks, redactor);
    const wire = redacted.filter((chunk) => chunk.type === kind).map((chunk) => (chunk as { delta: string }).delta).join("");
    for (const half of [PROVIDER_KEY.slice(0, cut), PROVIDER_KEY.slice(cut), TAVILY_KEY.slice(0, cut), TAVILY_KEY.slice(cut)]) {
      assert.equal(wire.includes(half), false, `${name}: the wire holds ${half}: ${wire}`);
    }
    const live = (await reconstructMessage(redacted)).parts;
    const saved = redactPartsCrossBoundary((await reconstructMessage(chunks)).parts, redactor);
    assert.deepEqual(live, saved, `${name}: live parts differ from saved parts`);
    assert.deepEqual(live.map((part) => part.type), name === "text" ? ["text", "reasoning", "text"] : ["reasoning", "text", "reasoning"]);
  }
});

async function openStream(redactor: Redactor, options?: { maxHeldChars?: number }) {
  const stream = redactUIMessageStream(redactor, options);
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const seen: UIMessageChunk[] = [];
  const reading = (async () => {
    for (;;) {
      const next = await reader.read();
      if (next.done) return;
      seen.push(next.value);
    }
  })();
  return {
    seen,
    push: async (chunks: UIMessageChunk[]) => {
      for (const chunk of chunks) await writer.write(chunk);
    },
    close: async () => {
      await writer.close();
      await reading;
    },
  };
}

const textOf = (chunks: UIMessageChunk[], id?: string) =>
  chunks.filter((chunk) => chunk.type === "text-delta" && (id === undefined || chunk.id === id)).map((chunk) => (chunk as { delta: string }).delta).join("");

const CUT = 9;
const KEY_HALVES = [PROVIDER_KEY.slice(0, CUT), PROVIDER_KEY.slice(CUT)];

function assertNoKeyOnWire(chunks: UIMessageChunk[], where: string) {
  for (const [label, text] of wireTexts(chunks)) {
    assert.equal(text.includes(PROVIDER_KEY), false, `${where}: ${label} holds the key: ${text}`);
    for (const half of KEY_HALVES) assert.equal(text.includes(half), false, `${where}: ${label} holds ${half}: ${text}`);
  }
  const ids = new Map<string, string>();
  for (const chunk of chunks) {
    if (chunk.type === "text-delta" || chunk.type === "reasoning-delta") ids.set(chunk.id, (ids.get(chunk.id) ?? "") + chunk.delta);
  }
  for (const [id, text] of ids) {
    for (const piece of [PROVIDER_KEY, ...KEY_HALVES]) assert.equal(text.includes(piece), false, `${where}: part ${id} holds ${piece}: ${text}`);
  }
}

const part = (kind: "text" | "reasoning", id: string, text: string): UIMessageChunk[] => [
  { type: `${kind}-start`, id } as UIMessageChunk,
  { type: `${kind}-delta`, id, delta: text } as UIMessageChunk,
  { type: `${kind}-end`, id } as UIMessageChunk,
];

test("a key that ends a text part is masked when the text part after a second reasoning part finishes it", async () => {
  const redactor = new Redactor({ apiKey: PROVIDER_KEY });
  for (const [kind, other] of [["text", "reasoning"], ["reasoning", "text"]] as const) {
    const chunks: UIMessageChunk[] = [
      { type: "start" },
      ...part(kind, "a1", "one "),
      ...part(other, "b1", "thinking about it"),
      ...part(kind, "a2", `two ${PROVIDER_KEY.slice(0, CUT)}`),
      ...part(other, "b2", "thinking some more"),
      ...part(kind, "a3", `${PROVIDER_KEY.slice(CUT)} done`),
      { type: "finish" },
    ];
    const redacted = await collectRedacted(chunks, redactor);
    assertNoKeyOnWire(redacted, `${kind} then ${other}`);
    const saved = redactPartsCrossBoundary((await reconstructMessage(chunks)).parts, redactor);
    assert.deepEqual((await reconstructMessage(redacted)).parts, saved, `${kind}: live parts differ from saved parts`);
  }
});

test("a key split across two text parts is masked wherever the held-text cap releases the parts", async () => {
  const redactor = new Redactor({ apiKey: PROVIDER_KEY });
  const cap = 300;
  for (let fillers = 0; fillers < 40; fillers++) {
    const pieces: string[] = [];
    const chunks: UIMessageChunk[] = [{ type: "start" }];
    for (let i = 0; i < fillers; i++) {
      pieces.push(`w${String(i).padStart(3, "0")} filler `);
      chunks.push(...part("text", `f${i}`, pieces[i]));
    }
    pieces.push(`say ${PROVIDER_KEY.slice(0, CUT)}`, `${PROVIDER_KEY.slice(CUT)} done`);
    chunks.push(...part("text", "k1", pieces[fillers]), ...part("text", "k2", pieces[fillers + 1]), { type: "finish" });
    const redacted = await collectWith(chunks, redactor, { maxHeldChars: cap });
    assertNoKeyOnWire(redacted, `${fillers} fillers`);
    assert.equal(textOf(redacted), redactor.text(pieces.join("")), `${fillers} fillers`);
  }
});

test("a key that a part open past the held-text cap shares with the part waiting behind it stays masked", async () => {
  const redactor = new Redactor({ apiKey: PROVIDER_KEY });
  const stream = await openStream(redactor, { maxHeldChars: 300 });
  const filler = "lorem ipsum dolor sit amet ".repeat(4);
  await stream.push([
    { type: "start" },
    { type: "text-start", id: "t1" },
    { type: "text-delta", id: "t1", delta: `first ${PROVIDER_KEY.slice(0, CUT)}` },
    { type: "text-start", id: "t2" },
    { type: "text-delta", id: "t2", delta: `${PROVIDER_KEY.slice(CUT)} ${filler}` },
    { type: "text-delta", id: "t2", delta: filler },
    { type: "text-delta", id: "t2", delta: filler },
  ]);
  await eventually(() => textOf(stream.seen, "t2").length, (sent) => sent > 100, {
    timeoutMs: 5000,
    what: "t2 text to reach the browser while t1 is still open",
  });
  await stream.push([
    { type: "text-delta", id: "t1", delta: " and more" },
    { type: "text-end", id: "t1" },
    { type: "text-end", id: "t2" },
    { type: "finish" },
  ]);
  await stream.close();
  assertNoKeyOnWire(stream.seen, "cap");
  assert.equal(textOf(stream.seen, "t1").startsWith("first "), true);
});

test("a stream that stops with parts open masks a key that the open parts split", async () => {
  const redactor = new Redactor({ apiKey: PROVIDER_KEY });
  const open: UIMessageChunk[] = [
    { type: "start" },
    { type: "text-start", id: "t1" },
    { type: "text-delta", id: "t1", delta: `say ${PROVIDER_KEY.slice(0, CUT)}` },
    { type: "text-start", id: "t2" },
    { type: "text-delta", id: "t2", delta: `${PROVIDER_KEY.slice(CUT)} done` },
  ];
  for (const [name, tail] of [["abort", [{ type: "abort" }]], ["end of stream", []]] as const) {
    const redacted = await collectRedacted([...open, ...tail], redactor);
    assertNoKeyOnWire(redacted, name);
    assert.equal(textOf(redacted), "say [redacted] done", name);
  }
  const three = [...open, { type: "text-start", id: "t3" }, { type: "text-delta", id: "t3", delta: `${PROVIDER_KEY.slice(0, CUT)}` }, { type: "text-start", id: "t4" }, { type: "text-delta", id: "t4", delta: `${PROVIDER_KEY.slice(CUT)}!` }] as UIMessageChunk[];
  const redacted = await collectRedacted(three, redactor);
  assertNoKeyOnWire(redacted, "four open parts");
  assert.equal(textOf(redacted), "say [redacted] done[redacted]!");
});

test("text parts with no text are counted against the held-text cap", async () => {
  const redactor = new Redactor({ apiKey: PROVIDER_KEY });
  const stream = await openStream(redactor, { maxHeldChars: 2000 });
  const count = 3000;
  const chunks: UIMessageChunk[] = [{ type: "start" }];
  for (let i = 0; i < count; i++) chunks.push({ type: "text-start", id: `e${i}` }, { type: "text-end", id: `e${i}` });
  await stream.push(chunks);
  await eventually(() => stream.seen.filter((chunk) => chunk.type === "text-start").length, (sent) => sent >= count - 100, {
    timeoutMs: 5000,
    what: "empty text parts to reach the browser while the stream is open",
  });
  await stream.close();
  const ids = stream.seen.flatMap((chunk) => (chunk.type === "text-start" ? [chunk.id] : []));
  assert.deepEqual(ids, Array.from({ length: count }, (_, i) => `e${i}`));
});

test("parts that end in the queue behind a part that is still open are released in order when the part before them ends", async () => {
  const redactor = new Redactor({ apiKey: PROVIDER_KEY });
  const stream = await openStream(redactor);
  const filler = "lorem ipsum dolor sit amet ".repeat(12);
  await stream.push([
    { type: "start" },
    { type: "text-start", id: "a" },
    { type: "text-delta", id: "a", delta: "a first " },
    { type: "text-start", id: "b" },
    { type: "text-delta", id: "b", delta: "b first " },
    { type: "text-start", id: "c" },
    { type: "text-delta", id: "c", delta: filler },
    { type: "text-end", id: "b" },
  ]);
  await stream.push([{ type: "text-end", id: "a" }]);
  await eventually(() => textOf(stream.seen, "c").length, (sent) => sent > filler.length / 2, {
    timeoutMs: 5000,
    what: "c text to reach the browser after a and b end while c is still open",
  });
  await stream.push([{ type: "text-end", id: "c" }, { type: "finish" }]);
  await stream.close();
  const sig = signature(stream.seen);
  const at = (item: string) => sig.indexOf(item);
  assert.ok(at("text-start:a") < at("text-start:b") && at("text-start:b") < at("text-start:c"), sig.join("\n"));
  assert.ok(at("text-end:a") >= 0 && at("text-end:b") >= 0 && at("text-end:c") >= 0, sig.join("\n"));
  assert.equal(textOf(stream.seen, "b"), "b first ");
  assert.equal(textOf(stream.seen, "c"), filler);
});

test("short text parts that follow each other are released past the held-bytes cap, masked, in order", async () => {
  const redactor = new Redactor({ apiKey: PROVIDER_KEY });
  const cap = 400;
  const stream = await openStream(redactor, { maxHeldChars: cap });
  const words = (n: number) => `w${String(n).padStart(4, "0")} ${"filler ".repeat(4)}`;
  const count = 200;
  const keyAt = 120;
  const parts: string[] = [];
  const chunks: UIMessageChunk[] = [{ type: "start" }];
  for (let i = 0; i < count; i++) {
    const text = i === keyAt ? `${words(i)}${PROVIDER_KEY} ` : words(i);
    parts.push(text);
    chunks.push({ type: "text-start", id: `t${i}` }, { type: "text-delta", id: `t${i}`, delta: text }, { type: "text-end", id: `t${i}` });
  }
  await stream.push(chunks);
  const total = parts.join("").length;
  await eventually(() => textOf(stream.seen).length, (sent) => sent >= total - 3 * cap, {
    timeoutMs: 5000,
    what: "text past the cap to reach the browser before the stream ends",
  });
  await stream.close();
  assert.equal(textOf(stream.seen).includes(PROVIDER_KEY), false);
  assert.equal(textOf(stream.seen).includes("made-up-provider"), false);
  assert.equal(textOf(stream.seen), redactor.text(parts.join("")));
  const ids = stream.seen.flatMap((chunk) => (chunk.type === "text-start" ? [chunk.id] : []));
  assert.deepEqual(ids, parts.map((_, i) => `t${i}`));
  const ends = stream.seen.flatMap((chunk) => (chunk.type === "text-end" ? [chunk.id] : []));
  assert.deepEqual(ends, ids);
});

test("parts that wait behind an open part are released past the held-bytes cap in order, and a key in them stays masked", async () => {
  const redactor = new Redactor({ apiKey: PROVIDER_KEY });
  const cap = 600;
  const stream = await openStream(redactor, { maxHeldChars: cap });
  const filler = "lorem ipsum dolor sit amet ".repeat(4);
  const queued: UIMessageChunk[] = [{ type: "start" }, { type: "text-start", id: "t1" }, { type: "text-delta", id: "t1", delta: "first " }, { type: "text-start", id: "t2" }];
  for (let i = 0; i < 20; i++) {
    queued.push({ type: "text-delta", id: "t2", delta: i === 10 ? `${filler}${PROVIDER_KEY} ` : filler });
    if (i === 5) queued.push({ type: "tool-input-available", toolCallId: "c1", toolName: "lookup", input: {} });
  }
  await stream.push(queued);
  await eventually(() => textOf(stream.seen, "t2").length, (sent) => sent > 1000, {
    timeoutMs: 5000,
    what: "t2 text to reach the browser while t1 is still open",
  });
  await stream.push([{ type: "text-delta", id: "t1", delta: "second" }, { type: "text-end", id: "t1" }, { type: "text-end", id: "t2" }, { type: "finish" }]);
  await stream.close();
  const wire = JSON.stringify(stream.seen);
  assert.equal(wire.includes(PROVIDER_KEY), false);
  assert.equal(wire.includes("made-up-provider"), false);
  const sig = signature(stream.seen);
  const first = (prefix: string) => sig.findIndex((item) => item.startsWith(prefix));
  assert.ok(first("text-start:t1") < first("text-start:t2"), sig.join("\n"));
  assert.ok(first("text-start:t2") < first("tool-input-available"), sig.join("\n"));
  assert.equal(textOf(stream.seen, "t2"), redactor.text(Array.from({ length: 20 }, (_, i) => (i === 10 ? `${filler}${PROVIDER_KEY} ` : filler)).join("")));
  assert.equal(textOf(stream.seen, "t1"), "first second");
});

test("a key that the held-text cap meets between two parts is masked even when the second part has no text yet", async () => {
  const redactor = new Redactor({ apiKey: PROVIDER_KEY });
  for (const kind of ["text", "reasoning"] as const) {
    for (let cut = 1; cut < PROVIDER_KEY.length; cut += 3) {
      const chunks: UIMessageChunk[] = [
        { type: "start" },
        ...part(kind, "a", `say ${PROVIDER_KEY.slice(0, cut)}`).slice(0, 3),
        { type: `${kind}-start`, id: "b" } as UIMessageChunk,
        { type: `${kind}-delta`, id: "b", delta: `${PROVIDER_KEY.slice(cut)} done` } as UIMessageChunk,
        { type: `${kind}-end`, id: "b" } as UIMessageChunk,
        { type: "finish" },
      ];
      const where = `${kind} cut at ${cut}`;
      const redacted = await collectWith(chunks, redactor, { maxHeldChars: 50 });
      for (const [label, text] of wireTexts(redacted)) {
        for (const piece of [PROVIDER_KEY, PROVIDER_KEY.slice(0, cut), PROVIDER_KEY.slice(cut)]) {
          if (piece.length > 3) assert.equal(text.includes(piece), false, `${where}: ${label} holds ${piece}: ${text}`);
        }
      }
      const saved = redactPartsCrossBoundary((await reconstructMessage(chunks)).parts, redactor);
      assert.deepEqual((await reconstructMessage(redacted)).parts, saved, `${where}: live parts differ from saved parts`);
    }
  }
});

test("a tool call that arrives during a held part stays before the reasoning part that follows it, and the other way round", async () => {
  const redactor = new Redactor({ apiKey: PROVIDER_KEY });
  const tool: UIMessageChunk[] = [
    { type: "tool-input-start", toolCallId: "c1", toolName: "lookup" },
    { type: "tool-input-available", toolCallId: "c1", toolName: "lookup", input: {} },
  ];
  for (const [kind, other] of [["text", "reasoning"], ["reasoning", "text"]] as const) {
    const chunks: UIMessageChunk[] = [
      { type: "start" },
      ...part(kind, "a1", "first"),
      { type: `${kind}-start`, id: "a2" } as UIMessageChunk,
      { type: `${kind}-delta`, id: "a2", delta: "second" } as UIMessageChunk,
      ...tool,
      { type: `${kind}-end`, id: "a2" } as UIMessageChunk,
      ...part(other, "b1", "other"),
      { type: "finish" },
    ];
    const redacted = await collectRedacted(chunks, redactor);
    const sig = signature(redacted);
    assert.ok(sig.indexOf("tool-input-start") < sig.indexOf(`${other}-start:b1`), `${kind}: the tool call comes after the ${other} part: ${sig.join(" ")}`);
    const live = (await reconstructMessage(redacted)).parts.map((p) => p.type);
    const saved = (await reconstructMessage(chunks)).parts.map((p) => p.type);
    assert.deepEqual(live, saved, `${kind}: live parts differ from saved parts`);
  }
});

test("provider metadata that waits in the queue counts by its size against the held-text cap", async () => {
  const redactor = new Redactor({ apiKey: PROVIDER_KEY });
  for (const kind of ["text", "reasoning"] as const) {
    const stream = await openStream(redactor, { maxHeldChars: 100_000 });
    await stream.push([
      { type: "start" },
      { type: `${kind}-start`, id: "a" } as UIMessageChunk,
      { type: `${kind}-delta`, id: "a", delta: "open " } as UIMessageChunk,
      { type: `${kind}-start`, id: "b" } as UIMessageChunk,
    ]);
    for (let i = 0; i < 40; i++) {
      await stream.push([{ type: `${kind}-delta`, id: "b", delta: "", providerMetadata: { vendor: { signature: `${i}`.padEnd(50_000, "s") } } } as UIMessageChunk]);
    }
    await eventually(() => stream.seen.some((chunk) => chunk.type === `${kind}-start` && chunk.id === "b"), (sent) => sent, {
      timeoutMs: 5000,
      what: `the second ${kind} part to reach the browser while the first is still open and 2 MB of metadata waits`,
    });
    await stream.push([{ type: `${kind}-end`, id: "a" } as UIMessageChunk, { type: `${kind}-end`, id: "b" } as UIMessageChunk, { type: "finish" }]);
    await stream.close();
  }
});

test("many text parts open at once are replayed in time that grows with the chunks, not with parts times chunks", async () => {
  const redactor = new Redactor({ apiKey: PROVIDER_KEY });
  const readsAt = new Map<number, number>();
  const run = async (size: number) => {
    let reads = 0;
    const counted = (chunk: UIMessageChunk) => new Proxy(chunk, { get: (target, key, receiver) => (reads++, Reflect.get(target, key, receiver)) });
    const chunks: UIMessageChunk[] = [{ type: "start" }];
    for (let i = 0; i < size; i++) chunks.push({ type: "text-start", id: `t${i}` });
    for (let i = 0; i < size; i++) chunks.push({ type: "text-delta", id: `t${size - 1}`, delta: "word " });
    for (let i = 0; i < size; i++) chunks.push({ type: "text-end", id: `t${i}` });
    chunks.push({ type: "finish" });
    const stream = await openStream(redactor, { maxHeldChars: Infinity });
    const started = performance.now();
    await stream.push(chunks.map(counted));
    await stream.close();
    const elapsed = performance.now() - started;
    assert.equal(textOf(stream.seen, `t${size - 1}`), "word ".repeat(size));
    readsAt.set(size, reads);
    return elapsed;
  };
  // Sizes stay under about 12,000 queued chunks: past roughly 16,000, Node 22's own stream queue takes time that grows
  // with the square of its length, whatever the redactor does. The count of reads does not depend on the machine.
  const size = 2000;
  await assertLinearGrowth("replaying parts that wait", size, run);
  assert.ok(readsAt.get(size * 2)! < 3 * readsAt.get(size)!, `${readsAt.get(size)} reads of the chunks at ${size} parts and ${readsAt.get(size * 2)} at ${size * 2}`);
});

// What the browser reads: each delta alone and its metadata, the deltas of a kind joined in the order they were sent and
// the deltas of each part id joined (so a key cut into a prefix in one delta and the rest in the next shows up), the
// input of each tool call joined, and every other chunk as JSON. A key or a form of it in any of them reaches the page.
function wireTexts(chunks: UIMessageChunk[]): Map<string, string> {
  const texts = new Map<string, string>();
  const add = (label: string, text: string) => texts.set(label, (texts.get(label) ?? "") + text);
  chunks.forEach((chunk, index) => {
    if (chunk.type === "text-delta" || chunk.type === "reasoning-delta") {
      add(`${chunk.type} joined`, chunk.delta);
      add(`${chunk.type} of ${chunk.id} joined`, chunk.delta);
      texts.set(`${chunk.type} #${index}`, chunk.delta);
      if (chunk.providerMetadata !== undefined) texts.set(`${chunk.type} #${index} metadata`, JSON.stringify(chunk.providerMetadata));
    } else if (chunk.type === "tool-input-delta") {
      add(`tool input ${chunk.toolCallId} joined`, chunk.inputTextDelta);
      texts.set(`tool-input-delta #${index}`, chunk.inputTextDelta);
    } else {
      texts.set(`${chunk.type} #${index}`, JSON.stringify(chunk));
    }
  });
  return texts;
}

test("property: the browser gets the parts SQLite saves, across encodings, interleaved part ids, tool calls and other non-text chunks", async () => {
  const keys = [
    PROVIDER_KEY,
    'made+up/quote"key=0002',
    "made up space key 0003",
    "made-up-utf8-key-🔑-04",
    "4d+made/up=hex-led-key-05",
  ];
  const redactor = new Redactor(
    {
      apiKey: keys[0],
      tavilyApiKey: keys[1],
      githubToken: keys[2],
      baseUrl: `https://user:${encodeURIComponent(keys[3])}@example.com/v1`,
    },
    { apiKey: keys[4] },
  );

  const makeRng = (seed: number) => {
    let state = seed >>> 0;
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 0x100000000;
    };
  };

  const pick = <T,>(rng: () => number, items: readonly T[]): T => items[Math.floor(rng() * items.length)]!;
  const noisePool = ["hello ", "world", "1234", "%", "%2F", "\\", "\\u00", "=", "dXNl", "🔑", "made-up-", "\u001b[31m", "\u001b[0m", " ", "100%", "%4"];

  const encodeVariant = (rng: () => number, key: string): string => {
    const kind = Math.floor(rng() * 7);
    if (kind === 0) return key;
    if (kind === 1) return encodeURIComponent(key);
    if (kind === 2) {
      const prefix = pick(rng, ["", "u:", "us:", "use:", "user:"]);
      return Buffer.from(prefix + key, "utf8").toString(rng() < 0.5 ? "base64" : "base64url");
    }
    if (kind === 3) return Buffer.from(`user:${key}`, "utf8").toString("base64").replaceAll("/", "\\/");
    if (kind === 4) return [...key].map((ch, idx) => (idx % 3 === 0 ? `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}` : ch)).join("");
    if (kind === 5) return JSON.stringify({ k: key });
    const cut = 1 + Math.floor(rng() * (key.length - 1));
    return `${key.slice(0, cut)}\u001b[31m${key.slice(cut)}`;
  };

  const makeInterleaved = (rng: () => number, seq: number): UIMessageChunk[] => {
    const kind = Math.floor(rng() * 6);
    const maybeSecret = rng() < 0.35 ? pick(rng, keys) : "ok";
    if (kind === 0) return [{ type: "message-metadata", messageMetadata: { seq, note: `meta-${maybeSecret}` } }];
    if (kind === 1) return [{ type: "source-url", sourceId: `s-${seq}`, url: `https://example.com/${maybeSecret}` }];
    if (kind === 2) return [{ type: "custom", kind: "vendor.note", providerMetadata: { vendor: { seq, tag: maybeSecret } } }];
    if (kind === 3) return [{ type: "file", mediaType: "text/plain", url: `https://files.example.com/${seq}?k=${maybeSecret}` }];
    if (kind === 4) return [{ type: "data-note", data: { seq, label: maybeSecret } } as UIMessageChunk];
    const toolCallId = `call-${seq}`;
    const input = { query: maybeSecret };
    const json = JSON.stringify(input);
    const cut = Math.floor(rng() * json.length);
    return [
      { type: "tool-input-start", toolCallId, toolName: "lookup" },
      { type: "tool-input-delta", toolCallId, inputTextDelta: json.slice(0, cut) },
      { type: "tool-input-delta", toolCallId, inputTextDelta: json.slice(cut) },
      { type: "tool-input-available", toolCallId, toolName: "lookup", input },
    ];
  };

  for (const seed of [404, 505, 606]) {
    const rng = makeRng(seed);
    for (let trial = 0; trial < 100; trial++) {
      const buildText = () => {
        const pieces: string[] = [];
        const count = 2 + Math.floor(rng() * 5);
        for (let p = 0; p < count; p++) {
          pieces.push(rng() < 0.45 ? encodeVariant(rng, pick(rng, keys)) : pick(rng, noisePool));
        }
        return pieces.join("");
      };
      let seq = 0;

      const partChunks = (kind: "reasoning" | "text", id: string, full: string, quiet = false): UIMessageChunk[] => {
        const chunks: UIMessageChunk[] = [kind === "reasoning" ? { type: "reasoning-start", id } : { type: "text-start", id }];
        let pos = 0;
        while (pos < full.length) {
          const step = 1 + Math.floor(rng() * (rng() < 0.7 ? 8 : 20));
          const delta = full.slice(pos, pos + step);
          pos += step;
          const meta = rng() < 0.3
            ? { provider: { sig: `sig-${seed}-${trial}-${seq++}`, note: rng() < 0.35 ? `v:${pick(rng, keys)}` : "clean" } }
            : undefined;
          chunks.push(
            kind === "reasoning"
              ? { type: "reasoning-delta", id, delta, ...(meta ? { providerMetadata: meta } : {}) }
              : { type: "text-delta", id, delta, ...(meta ? { providerMetadata: meta } : {}) },
          );
          if (!quiet && rng() < 0.25) chunks.push(...makeInterleaved(rng, seq++));
        }
        if (rng() < 0.4) {
          const emptyMeta = { anthropic: { signature: `end-sig-${seed}-${trial}-${seq++}` } };
          chunks.push(
            kind === "reasoning"
              ? { type: "reasoning-delta", id, delta: "", providerMetadata: emptyMeta }
              : { type: "text-delta", id, delta: "", providerMetadata: emptyMeta },
          );
        }
        chunks.push(kind === "reasoning" ? { type: "reasoning-end", id } : { type: "text-end", id });
        return chunks;
      };

      const interleave = (first: UIMessageChunk[], second: UIMessageChunk[]): UIMessageChunk[] => {
        const merged = [first[0]];
        let i = 1;
        let j = 0;
        while (i < first.length || j < second.length) {
          if (j >= second.length || (i < first.length && rng() < 0.5)) merged.push(first[i++]);
          else merged.push(second[j++]);
        }
        return merged;
      };

      const chunks: UIMessageChunk[] = [{ type: "start", messageId: `m-${seed}-${trial}` }];
      const layout = Math.floor(rng() * 4);
      // Layout 3 is a reasoning, text, reasoning, text order with no tool, source or data chunk anywhere: one of those
      // between two parts of a kind ends the held tail of the first.
      chunks.push(...partChunks("reasoning", "r1", buildText(), layout === 3));
      if (layout !== 3 && rng() < 0.5) chunks.push(...makeInterleaved(rng, seq++));
      const bodyText = buildText();
      if (layout === 0) {
        chunks.push(...partChunks("text", "t1", bodyText));
      } else {
        const cut = Math.floor(rng() * (bodyText.length + 1));
        const first = partChunks("text", "t1", bodyText.slice(0, cut), layout === 3);
        const second = partChunks("text", "t2", bodyText.slice(cut), layout === 3);
        if (layout === 3) chunks.push(...first, ...partChunks("reasoning", "r2", buildText(), true), ...second);
        else chunks.push(...(layout === 1 ? [...first, ...second] : interleave(first, second)));
      }
      chunks.push({ type: "finish", finishReason: "stop" });

      const where = `seed=${seed} trial=${trial} layout=${layout}`;
      const redacted = await collectRedacted(chunks, redactor);
      const message = await reconstructMessage(redacted);
      const visible = JSON.stringify(message.parts);
      const forms = keys.flatMap((key) =>
        [key, encodeURIComponent(key)].flatMap((form) => [form, JSON.stringify(form).slice(1, -1)]).map((form) => ({ key, form })),
      );
      for (const { key, form } of forms) assert.equal(visible.includes(form), false, `${where} leaked a form of ${key}`);
      for (const [label, text] of wireTexts(redacted)) {
        for (const { key, form } of forms) assert.equal(text.includes(form), false, `${where} sent a form of ${key} in ${label}`);
      }
      const saved = redactPartsCrossBoundary((await reconstructMessage(chunks)).parts, redactor);
      assert.deepEqual(message.parts, saved, `${where} live parts differ from saved parts`);
    }
  }
});
