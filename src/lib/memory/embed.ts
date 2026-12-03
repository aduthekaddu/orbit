import { z } from "zod";
import { readEnv } from "../env";
import type { UserId } from "../policy";
import { listUnembedded, writeVectors } from "./store";

export const EMBED_MODEL = "nomic-embed-text";
export const EMBED_DIM = 768;
const TIMEOUT_MS = 5_000;
export const QUERY_EMBED_TIMEOUT_MS = 1_000;
const STATUS_TTL_MS = 15_000;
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

async function fillPending(userId: UserId): Promise<EmbedPendingResult> {
  const rows = listUnembedded(userId);
  let embedded = 0;
  for (let index = 0; index < rows.length; index += BATCH) {
    const batch = rows.slice(index, index + BATCH);
    const result = await embed(batch.map((row) => row.text), "document");
    if (!result.ok) return { ok: false, error: result.error, embedded };
    writeVectors(batch.map((row, offset) => ({ rowid: row.rowid, text: row.text, vector: result.vectors[offset] ?? [] })));
    embedded += batch.length;
  }
  return { ok: true, embedded };
}

let chain: Promise<EmbedPendingResult> = Promise.resolve({ ok: true, embedded: 0 });

export function embedPending(userId: UserId): Promise<EmbedPendingResult> {
  const run = chain.then(() => fillPending(userId), () => fillPending(userId));
  chain = run.then(
    (result) => result,
    () => ({ ok: false, error: "Ollama is unreachable", embedded: 0 }),
  );
  return run;
}

export type OllamaStatus = { ok: true } | { ok: false; error: string };

type StatusMemo = {
  cache: { url: string; at: number; status: OllamaStatus } | null;
  inflight: { url: string; promise: Promise<OllamaStatus> } | null;
};

// Pages and route handlers load separate copies of this module. One shared memo lets a Test that reaches Ollama clear
// the failure a page load cached, so /memory does not record that failure again over the Test.
const memo: StatusMemo = ((globalThis as typeof globalThis & { __orbitOllamaStatus?: StatusMemo }).__orbitOllamaStatus ??= { cache: null, inflight: null });

function rememberStatus(status: OllamaStatus) {
  if (status.ok) {
    if (memo.cache?.url === ollamaBaseUrl()) memo.cache = null;
    return;
  }
  memo.cache = { url: ollamaBaseUrl(), at: Date.now(), status };
}

function freshStatus(): OllamaStatus | null {
  if (!memo.cache || memo.cache.url !== ollamaBaseUrl()) return null;
  if (Date.now() - memo.cache.at >= STATUS_TTL_MS) return null;
  return memo.cache.status;
}

/** Whether Ollama embeds. `fresh` skips the cached failure and the shared probe, for a check a person asked for. */
export function ollamaStatus(timeoutMs = QUERY_EMBED_TIMEOUT_MS, options: { fresh?: boolean; signal?: AbortSignal } = {}): Promise<OllamaStatus> {
  if (options.fresh) {
    return embed(["orbit"], "query", timeoutMs, options.signal).then((result) => {
      const status: OllamaStatus = result.ok ? { ok: true } : { ok: false, error: result.error };
      if (!options.signal?.aborted) rememberStatus(status);
      return status;
    });
  }
  const cached = freshStatus();
  if (cached) return Promise.resolve(cached);
  const url = ollamaBaseUrl();
  if (memo.inflight?.url === url) return memo.inflight.promise;
  const promise = embed(["orbit"], "query", timeoutMs).then((result) => {
    const status: OllamaStatus = result.ok ? { ok: true } : { ok: false, error: result.error };
    rememberStatus(status);
    if (memo.inflight?.promise === promise) memo.inflight = null;
    return status;
  });
  memo.inflight = { url, promise };
  return promise;
}

export async function embedQuery(text: string, timeoutMs = QUERY_EMBED_TIMEOUT_MS): Promise<EmbedResult> {
  const cached = freshStatus();
  if (cached && !cached.ok) return cached;
  const result = await embed([text], "query", timeoutMs);
  if (!result.ok) rememberStatus({ ok: false, error: result.error });
  else if (result.vectors[0]) rememberStatus({ ok: true });
  return result;
}

export async function memoryEmbeddings(userId: UserId): Promise<OllamaStatus> {
  const status = await ollamaStatus();
  if (!status.ok) return status;
  const filled = await embedPending(userId);
  if (!filled.ok) {
    const failed = { ok: false as const, error: filled.error };
    rememberStatus(failed);
    return failed;
  }
  return { ok: true };
}
