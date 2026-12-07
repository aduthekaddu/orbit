import assert from "node:assert/strict";
import http from "node:http";
import test, { after, before, type TestContext } from "node:test";
import { getDb } from "../db";
import { user } from "../db/schema";
import { eventually } from "../eventually.mjs";
import { parseViewer } from "../policy";
import * as embed from "./embed";
import { startMockOllama } from "./ollama-harness";
import * as store from "./store";

delete process.env.ORBIT_OLLAMA_URL;

let mock: { url: string; stop: () => Promise<void> } | undefined;

const viewer = parseViewer({ id: "memory-admin", role: "admin" });

before(async () => {
  getDb().insert(user).values({ ...viewer, name: "Memory admin", email: "memory-admin@orbit.test" }).run();
  mock = await startMockOllama();
});

after(async () => {
  await mock?.stop();
  getDb().$client.close();
});

function modules() {
  if (!mock) throw new Error("mock ollama is missing");
  return { embed, store, mock };
}

test("embed reads 768 numbers from Ollama", async () => {
  const { embed, mock } = modules();
  process.env.ORBIT_OLLAMA_URL = mock.url;
  const result = await embed.embed(["Deploy targets Fly.io", "Where should hosting live?"], "document");
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.vectors.length, 2);
  assert.equal(result.vectors[0]?.length, 768);
  assert.equal(result.vectors[1]?.length, 768);
});

test("embed rejects a vector of the wrong length", async () => {
  const { embed, mock } = modules();
  await fetch(`${mock.url}/qa/short`, { method: "POST" });
  process.env.ORBIT_OLLAMA_URL = mock.url;
  try {
    const result = await embed.embed(["too short"], "document");
    assert.equal(result.ok, false);
  } finally {
    await fetch(`${mock.url}/qa/ok`, { method: "POST" });
  }
});

test("embed reports that Ollama is unreachable", async () => {
  const { embed } = modules();
  process.env.ORBIT_OLLAMA_URL = "http://127.0.0.1:9";
  const result = await embed.embed(["hello"], "document");
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.match(result.error, /Ollama/);
});

test("embed gives up after 5 seconds when Ollama accepts and never answers", async () => {
  const { embed } = modules();
  const server = http.createServer(() => {});
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  process.env.ORBIT_OLLAMA_URL = `http://127.0.0.1:${port}`;
  const started = Date.now();
  try {
    const result = await embed.embed(["hang"], "document");
    const elapsed = Date.now() - started;
    assert.equal(result.ok, false);
    assert.ok(elapsed >= 4_500 && elapsed < 8_000, `elapsed ${elapsed}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

// An Ollama stand-in on its own URL, so what the server saw of another test's Ollama does not carry over. `answer`
// handles each embed request; a stand-in that never answers hangs until Orbit gives up.
async function standIn(t: TestContext, answer: (response: http.ServerResponse, request: number) => void) {
  let requests = 0;
  const server = http.createServer((request, response) => {
    requests += 1;
    if (request.url === "/api/embed") answer(response, requests);
    else response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const previous = process.env.ORBIT_OLLAMA_URL;
  process.env.ORBIT_OLLAMA_URL = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  t.after(async () => {
    process.env.ORBIT_OLLAMA_URL = previous;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { requests: () => requests };
}

const embeds = (response: http.ServerResponse) =>
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ embeddings: [Array.from({ length: 768 }, (_, index) => Number(index === 0))] }));

test("a reader gets what the server last saw of Ollama at once, and one probe in the background asks again after 15 seconds", async (t) => {
  const { embed } = modules();
  const ollama = await standIn(t, embeds);
  assert.deepEqual([embed.embeddingsSeen(), embed.embeddingsSeen(), embed.embeddingsSeen()], [null, null, null], "nothing seen yet");
  await eventually(() => embed.embeddingsSeen(), (seen) => seen === true, { timeoutMs: 5_000, what: "the probe's answer" });
  assert.equal(ollama.requests(), 1, "the three reads shared one probe");
  assert.equal(embed.embeddingsSeen(), true);
  assert.equal(ollama.requests(), 1, "an answer younger than 15 seconds needs no probe");
  assert.equal(embed.embeddingsSeen(Date.now() + 15_000), true, "an older answer still comes back at once");
  await eventually(() => ollama.requests(), (count) => count === 2, { timeoutMs: 5_000, what: "one probe for the older answer" });
});

test("a hung Ollama never stalls a reader", async (t) => {
  const { embed } = modules();
  const ollama = await standIn(t, () => {});
  const started = Date.now();
  assert.deepEqual([embed.embeddingsSeen(), embed.embeddingsSeen()], [null, null]);
  assert.ok(Date.now() - started < 100, `reads took ${Date.now() - started} ms`);
  await eventually(() => embed.embeddingsSeen(), (seen) => seen === false, { timeoutMs: 5_000, what: "the probe to give up" });
  assert.equal(ollama.requests(), 2, "the probe asked once more after the first question timed out");
});

test("a probe whose first question times out asks once more, so a busy server does not read Ollama as down", async (t) => {
  const { embed } = modules();
  // The first question gets no answer in time, as when a page load holds the event loop past the deadline.
  const ollama = await standIn(t, (response, request) => {
    if (request > 1) embeds(response);
  });
  assert.equal(embed.embeddingsSeen(), null);
  const seen = await eventually(() => embed.embeddingsSeen(), (value) => value !== null, { timeoutMs: 5_000, what: "the probe's answer" });
  assert.equal(seen, true);
  assert.equal(ollama.requests(), 2);
});

test("an older question that fails after a newer Test passed leaves what the server saw at the Test's answer", async (t) => {
  const { embed } = modules();
  // The first question hangs until Orbit gives up on it. Every later one gets a vector.
  const ollama = await standIn(t, (response, request) => {
    if (request > 1) embeds(response);
  });
  const older = embed.embedQuery("asked by a chat turn before the Test");
  await eventually(() => ollama.requests(), (count) => count === 1, { timeoutMs: 5_000, what: "the turn's question to reach Ollama" });
  assert.equal(await embed.checkEmbeddings(), true, "Test reaches Ollama");
  assert.equal((await older).ok, false, "the turn's question timed out");
  assert.equal(embed.embeddingsSeen(), true, "the Test asked later, so its answer stands");
});

test("a turn's question and Test give up on a hung Ollama after the same 1 second", async (t) => {
  const { embed } = modules();
  await standIn(t, () => {});
  for (const [name, ask] of [["a turn's question", () => embed.embedQuery("hung")], ["Test", () => embed.checkEmbeddings()]] as const) {
    const started = Date.now();
    await ask();
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= embed.QUERY_EMBED_TIMEOUT_MS - 50 && elapsed < embed.QUERY_EMBED_TIMEOUT_MS + 700, `${name} waited ${elapsed} ms`);
  }
  assert.equal(embed.embeddingsSeen(), false);
});

test("embedPending fills vectors after Ollama comes back", async () => {
  const { embed, store, mock } = modules();
  process.env.ORBIT_OLLAMA_URL = "http://127.0.0.1:9";
  const saved = store.saveMemory(viewer.id, { text: "Pending embedtoken until Ollama returns", kind: "fact", source: "tool" });
  assert.equal(store.getMemory(viewer.id, saved.id)?.embedded, false);
  const failed = await embed.embedPending(viewer.id);
  assert.equal(failed.ok, false);
  assert.equal(store.getMemory(viewer.id, saved.id)?.embedded, false);
  process.env.ORBIT_OLLAMA_URL = mock.url;
  const filled = await embed.embedPending(viewer.id);
  assert.equal(filled.ok, true);
  if (filled.ok) assert.ok(filled.embedded >= 1);
  assert.equal(store.getMemory(viewer.id, saved.id)?.embedded, true);
});

test("questions reach Ollama as search_query and saved memories as search_document", async () => {
  const { embed, store, mock } = modules();
  process.env.ORBIT_OLLAMA_URL = mock.url;
  const question = "Prefixcheck where do these notes live?";
  const memoryText = "Prefixcheck notes live in a shoebox";
  store.saveMemory(viewer.id, { text: memoryText, kind: "fact", source: "tool" });
  assert.equal((await embed.embedQuery(question)).ok, true);
  assert.equal((await embed.embedPending(viewer.id)).ok, true);
  const received = (await (await fetch(`${mock.url}/qa/received`)).json()) as string[];
  assert.ok(received.includes(`search_query: ${question}`), "the question goes out as search_query");
  assert.ok(received.includes(`search_document: ${memoryText}`), "the saved memory goes out as search_document");
  assert.equal(received.includes(question), false);
  assert.equal(received.includes(memoryText), false);
});

test("embedding pending memories sends only that account's unembedded text", async () => {
  const { mock } = modules();
  process.env.ORBIT_OLLAMA_URL = mock.url;
  const member = parseViewer({ id: "memory-member", role: "member" });
  getDb().insert(user).values({ ...member, name: "Memory member", email: "memory-member@orbit.test" }).run();
  const a = store.saveMemory(viewer.id, { text: "Admin embedding canary", kind: "fact", source: "tool" });
  const b = store.saveMemory(member.id, { text: "Member embedding canary", kind: "fact", source: "tool" });

  assert.deepEqual(await embed.embedPending(member.id), { ok: true, embedded: 1 });
  assert.equal(store.getMemory(viewer.id, a.id)?.embedded, false);
  assert.equal(store.getMemory(member.id, b.id)?.embedded, true);
  const received: string[] = await (await fetch(`${mock.url}/qa/received`)).json();
  assert.ok(received.includes(`search_document: ${b.text}`));
  assert.ok(!received.includes(`search_document: ${a.text}`));
});

test("the answer to the question asked last wins, even when the clock does not move or steps back", async (t) => {
  const { embed } = modules();
  // A frozen clock gives both questions the same time, as two questions in one millisecond would get.
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  let failing = false;
  const ollama = await standIn(t, (response, request) => {
    if (request === 1 || failing) return;
    embeds(response);
  });
  const older = embed.embedQuery("asked first, in the same millisecond");
  await eventually(() => ollama.requests(), (count) => count === 1, { timeoutMs: 5_000, what: "the first question to reach Ollama" });
  assert.equal(await embed.checkEmbeddings(), true, "the second question gets its vector");
  assert.equal((await older).ok, false, "the first question timed out");
  assert.equal(embed.embeddingsSeen(1_000_000), true, "the question asked second stands");

  // A clock stepped back does not hide a newer answer either.
  t.mock.timers.setTime(1_000_000 - 60_000);
  failing = true;
  assert.equal(await embed.checkEmbeddings(), false);
  assert.equal(embed.embeddingsSeen(1_000_000 - 60_000), false, "the Test asked after the clock stepped back stands");
});
