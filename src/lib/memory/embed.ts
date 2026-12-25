import { z } from "zod";
import { readEnv } from "../env";
import type { UserId } from "../policy";
import { getMemoryEnabled } from "../preferences";
import { MEMORY_UNAVAILABLE, storedStatus, writeToolStatus } from "../tools/status-store";
import { checkMemoryStorage, listUnembedded, writeVectors } from "./store";

export const EMBED_MODEL = "nomic-embed-text";
export const EMBED_DIM = 768;
const TIMEOUT_MS = 5_000;
/** How long Orbit waits for one question's vector: a chat turn's recall, a probe, and Test alike. */
export const QUERY_EMBED_TIMEOUT_MS = 1_000;
const SEEN_FOR_MS = 15_000;
const BATCH = 32;

export type EmbedKind = "query" | "document";

const TASK_PREFIX: Record<EmbedKind, string> = { query: "search_query: ", document: "search_document: " };

const responseSchema = z.object({
  embeddings: z.array(z.array(z.number())),
});

export type EmbedResult = { ok: true; vectors: number[][] } | { ok: false; error: string };
export type EmbedPendingResult = { ok: true; embedded: number } | { ok: false; error: string; embedded: number };

export function ollamaBaseUrl(): string {
  return (readEnv("ORBIT_OLLAMA_URL") ?? "http://127.0.0.1:11434").replace(/\/+$/, "");
}

function embedError(error: unknown): string {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return "Ollama timed out";
  return "Ollama is unreachable";
}

export async function embed(texts: string[], kind: EmbedKind, timeoutMs = TIMEOUT_MS, signal?: AbortSignal): Promise<EmbedResult> {
  if (texts.length === 0) return { ok: true, vectors: [] };
  let response: Response;
  try {
    response = await fetch(`${ollamaBaseUrl()}/api/embed`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: EMBED_MODEL, input: texts.map((text) => TASK_PREFIX[kind] + text) }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return { ok: false, error: embedError(error) };
  }
  if (!response.ok) return { ok: false, error: `Ollama returned HTTP ${response.status}` };
  const json: unknown = await response.json().catch(() => null);
  const parsed = responseSchema.safeParse(json);
  if (!parsed.success || parsed.data.embeddings.length !== texts.length) {
    return { ok: false, error: "Ollama returned a vector that is not 768 numbers" };
  }
  for (const vector of parsed.data.embeddings) {
    if (vector.length !== EMBED_DIM || vector.some((value) => !Number.isFinite(value))) {
      return { ok: false, error: "Ollama returned a vector that is not 768 numbers" };
    }
  }
  return { ok: true, vectors: parsed.data.embeddings };
}

// A vector write alone cannot prove that remember, full-text search and forget work again.
export function memoryRecovery(userId: UserId) {
  try {
    if (!storedStatus(userId, "memory")?.lastFailedAt) return "not-needed";
    checkMemoryStorage(userId, EMBED_DIM);
    return "recovered";
  } catch {
    return "failed";
  }
}

function recordBackfill(userId: UserId, result: EmbedPendingResult): EmbedPendingResult {
  try {
    if (!getMemoryEnabled(userId)) return result;
    const recovery = result.ok ? memoryRecovery(userId) : "failed";
    if (recovery !== "not-needed") writeToolStatus(userId, "memory", recovery === "recovered" ? null : MEMORY_UNAVAILABLE);
  } catch {
    console.warn("tool status write failed", { tool: "memory" });
  }
  return result;
}

async function fillPending(userId: UserId): Promise<EmbedPendingResult> {
  let rows;
  try {
    rows = listUnembedded(userId);
  } catch {
    return recordBackfill(userId, { ok: false, error: MEMORY_UNAVAILABLE, embedded: 0 });
  }
  let embedded = 0;
  for (let index = 0; index < rows.length; index += BATCH) {
    const batch = rows.slice(index, index + BATCH);
    const result = await embed(batch.map((row) => row.text), "document");
    if (!result.ok) return { ok: false, error: result.error, embedded };
    try {
      embedded += writeVectors(batch.map((row, offset) => ({ rowid: row.rowid, text: row.text, vector: result.vectors[offset] ?? [] })));
    } catch {
      return recordBackfill(userId, { ok: false, error: MEMORY_UNAVAILABLE, embedded });
    }
  }
  const result = { ok: true, embedded } as const;
  return embedded > 0 && embedded === rows.length ? recordBackfill(userId, result) : result;
}

let chain = Promise.resolve();

export function embedPending(userId: UserId): Promise<EmbedPendingResult> {
  const run = chain.then(() => fillPending(userId));
  chain = run.then(
    () => {},
    () => console.warn("Memory backfill failed unexpectedly"),
  );
  return run;
}

/**
 * What the server last saw of Ollama at one URL: whether a question got its vector. `asked` orders the questions, and
 * `askedAt` is the time one was asked, for its age.
 */
type Seen = { url: string; asked: number; askedAt: number } & ({ embeds: true } | { embeds: false; error: string });

type SeenState = { last: Seen | null; probe: { url: string; answer: Promise<boolean> } | null; asked: number };

// Pages and route handlers load separate copies of this module, so the one record lives on globalThis.
const seen: SeenState = ((globalThis as typeof globalThis & { __orbitOllamaSeen?: SeenState }).__orbitOllamaSeen ??= { last: null, probe: null, asked: 0 });

function lastSeen(url: string): Seen | null {
  return seen.last?.url === url ? seen.last : null;
}

// Every question to Ollama goes through here and waits the same time. Its answer replaces what the server saw unless
// a question asked later has answered already. The order is a counter, since two questions can share a millisecond
// and a clock can step back. With `twice`, a failed question asks once more before it counts.
async function ask(text: string, options: { signal?: AbortSignal; twice?: boolean } = {}): Promise<EmbedResult> {
  const { signal, twice } = options;
  const url = ollamaBaseUrl();
  let asked = ++seen.asked;
  let askedAt = Date.now();
  let result = await embed([text], "query", QUERY_EMBED_TIMEOUT_MS, signal);
  if (twice && !result.ok && !signal?.aborted) {
    asked = ++seen.asked;
    askedAt = Date.now();
    result = await embed([text], "query", QUERY_EMBED_TIMEOUT_MS, signal);
  }
  const last = lastSeen(url);
  if (!signal?.aborted && !(last && last.asked > asked)) {
    seen.last = result.ok ? { url, asked, askedAt, embeds: true } : { url, asked, askedAt, embeds: false, error: result.error };
  }
  return result;
}

// A probe runs beside page loads, which can hold the event loop past the deadline, so a failure asks a second time.
function probe(url: string): Promise<boolean> {
  if (seen.probe?.url === url) return seen.probe.answer;
  const answer = ask("orbit", { twice: true }).then((result) => result.ok).finally(() => {
    if (seen.probe?.answer === answer) seen.probe = null;
  });
  seen.probe = { url, answer };
  return answer;
}

/**
 * Whether Ollama embeds, as the server last saw it, without waiting: null before anything asked. When that answer is
 * 15 seconds old, one probe starts in the background and a later read gets its answer.
 */
export function embeddingsSeen(now = Date.now()): boolean | null {
  const url = ollamaBaseUrl();
  const last = lastSeen(url);
  if (!last || now - last.askedAt >= SEEN_FOR_MS) void probe(url);
  return last ? last.embeds : null;
}

/** Asks Ollama now, past what the server saw, for a check a person started. Every reader then sees its answer. */
export async function checkEmbeddings(signal?: AbortSignal): Promise<boolean> {
  return (await ask("orbit", { signal })).ok;
}

export async function embedQuery(text: string): Promise<EmbedResult> {
  const last = lastSeen(ollamaBaseUrl());
  // A failure seen in the last 15 seconds answers at once, so recall goes on with full-text search.
  if (last && !last.embeds && Date.now() - last.askedAt < SEEN_FOR_MS) return { ok: false, error: last.error };
  return ask(text);
}
