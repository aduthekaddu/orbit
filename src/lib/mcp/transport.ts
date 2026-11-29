import { createMCPClient, type MCPClient } from "@ai-sdk/mcp";

// Streamable HTTP client mechanics shared by the GitHub connector and user MCP servers: open with a signal and a
// setup deadline, close on completion, error, timeout and abort (including a handshake that answers late), list
// every page, and send each request through one wrapper. The wrapper builds a fresh header set per request (protocol
// headers plus only this server's own headers), refuses redirects, caps response bodies and records the first failure.

const CLOSE_MS = 5_000;
const MCP_LEGACY_PROTOCOL_VERSION = "2025-11-25";
// Request headers the MCP protocol itself needs. Everything else the SDK would send (its user agent, headers a tool
// schema binds to arguments) is dropped, and the server's own headers are added after these.
const PROTOCOL_HEADERS = ["accept", "content-type", "mcp-protocol-version", "mcp-session-id", "last-event-id", "mcp-method", "mcp-name"];

export type ListPage = Awaited<ReturnType<MCPClient["listTools"]>>;

/** Why a connection failed, as the wrapper saw it. Callers turn this into their own fixed text. */
export type TransportFailure =
  | { kind: "redirect" }
  | { kind: "too-large" }
  | { kind: "timeout" }
  | { kind: "status"; status: number }
  | { kind: "network"; error: unknown }
  | { kind: "pages" }
  | { kind: "cursor" };

export class McpTransportError extends Error {
  constructor(readonly failure: TransportFailure, message: string) {
    super(message);
    this.name = "McpTransportError";
  }
}

export type McpConnection = {
  ready: Promise<MCPClient>;
  close: () => Promise<void>;
  /** The first failure a request on this connection met, if any. */
  failure: () => TransportFailure | undefined;
};

export type McpRequest = { method?: string; id?: unknown };

export type OpenMcpInput = {
  url: string;
  /** This server's own headers, such as its credential. Called for every request when it is a function. */
  headers: Record<string, string> | (() => Promise<Record<string, string>>);
  setupMs: number;
  signal?: AbortSignal;
  /** The socket-level fetch, such as a network guard. Defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Names the connection in timeout and abort messages. */
  name?: string;
  /** Caps each response body while it is read. No cap when unset. */
  maxResponseBytes?: number;
  /** Runs right before each POST is sent. A throw stops that request before it leaves Orbit. */
  onRequest?: (request: McpRequest) => void | Promise<void>;
};

type ConnectState =
  | { kind: "connecting" }
  | { kind: "ready"; client: MCPClient }
  | { kind: "closed"; cleanup: Promise<void> };

type SessionState =
  | { kind: "none" }
  | { kind: "open"; id: string; protocolVersion: string }
  | { kind: "deleting"; promise: Promise<void> }
  | { kind: "deleted" };

function abortError(signal: AbortSignal, name = "MCP"): Error {
  if (signal.reason instanceof Error) return signal.reason;
  const error = new Error(`${name} connection was aborted.`);
  error.name = "AbortError";
  return error;
}

function rpcRequest(body: RequestInit["body"]): McpRequest {
  if (typeof body !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const method = "method" in parsed && typeof parsed.method === "string" ? parsed.method : undefined;
      return { method, id: "id" in parsed ? parsed.id : undefined };
    }
  } catch {
    return {};
  }
  return {};
}

function headerValue(headers: RequestInit["headers"], name: string): string | undefined {
  return headers ? (new Headers(headers).get(name) ?? undefined) : undefined;
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal, name: string, onLateValue?: (value: T) => void): Promise<T> {
  if (signal.aborted) {
    if (onLateValue) promise.then(onLateValue, () => {});
    else promise.catch(() => {});
    return Promise.reject(abortError(signal, name));
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      reject(abortError(signal, name));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        if (settled) {
          onLateValue?.(value);
          return;
        }
        settled = true;
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        if (settled) return;
        settled = true;
        reject(error);
      },
    );
  });
}

async function readNegotiatedProtocol(response: Response): Promise<string | undefined> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    await response.body?.cancel().catch(() => {});
    return undefined;
  }
  try {
    const data: unknown = await response.json();
    if (
      data &&
      typeof data === "object" &&
      "result" in data &&
      data.result &&
      typeof data.result === "object" &&
      "protocolVersion" in data.result &&
      typeof data.result.protocolVersion === "string"
    ) {
      return data.result.protocolVersion;
    }
  } catch {
    await response.body?.cancel().catch(() => {});
  }
  return undefined;
}

function capped(response: Response, maxBytes: number, onExceed: () => Error): Response {
  if (!response.body) return response;
  const declared = Number(response.headers.get("content-length"));
  if (declared > maxBytes) {
    void response.body.cancel().catch(() => {});
    throw onExceed();
  }
  let size = 0;
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > maxBytes) controller.error(onExceed());
      else controller.enqueue(chunk);
    },
  }));
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

// @ai-sdk/mcp passes its aborted initialization signal into transport.close(), which skips DELETE.
// Own the handshake stop path so a session created before or during initialize is still closed.
export function openMcpConnection(input: OpenMcpInput): McpConnection {
  const name = input.name ?? "MCP";
  let failure: TransportFailure | undefined;
  const note = (next: TransportFailure) => {
    failure ??= next;
  };
  if (input.signal?.aborted) {
    return { ready: Promise.reject(abortError(input.signal, name)), close: async () => {}, failure: () => failure };
  }

  const baseFetch = input.fetch ?? globalThis.fetch;
  const ownHeaders = typeof input.headers === "function" ? input.headers : async () => input.headers as Record<string, string>;

  // Every request leaves through here, so no SDK header, redirect or unbounded body passes.
  const send = async (requestUrl: Parameters<typeof fetch>[0], requestInit: RequestInit = {}): Promise<Response> => {
    const method = (requestInit.method ?? "GET").toUpperCase();
    const headers = new Headers();
    for (const header of PROTOCOL_HEADERS) {
      const value = headerValue(requestInit.headers, header);
      if (value !== undefined) headers.set(header, value);
    }
    for (const [header, value] of Object.entries(await ownHeaders())) headers.set(header, value);
    if (method === "POST") await input.onRequest?.(rpcRequest(requestInit.body));
    let response: Response;
    try {
      response = await baseFetch(requestUrl, { ...requestInit, headers, redirect: "manual" });
    } catch (error) {
      if (method === "POST") note({ kind: "network", error });
      throw error;
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      note({ kind: "redirect" });
      throw new McpTransportError({ kind: "redirect" }, "Redirect refused");
    }
    if (method === "POST" && !response.ok) note({ kind: "status", status: response.status });
    if (input.maxResponseBytes === undefined) return response;
    return capped(response, input.maxResponseBytes, () => {
      note({ kind: "too-large" });
      return new McpTransportError({ kind: "too-large" }, "MCP response too large");
    });
  };

  let state: ConnectState = { kind: "connecting" };
  let session: SessionState = { kind: "none" };
  let stopError: Error | undefined;
  const initController = new AbortController();

  const terminateOpenSession = async (): Promise<void> => {
    if (session.kind === "none" || session.kind === "deleted") return;
    if (session.kind === "deleting") {
      await session.promise;
      return;
    }
    const { id, protocolVersion } = session;
    const deleteController = new AbortController();
    const deleteTimer = setTimeout(() => deleteController.abort(), CLOSE_MS);
    deleteTimer.unref?.();
    const promise = (async () => {
      try {
        const response = await send(input.url, {
          method: "DELETE",
          headers: { "mcp-protocol-version": protocolVersion, "mcp-session-id": id },
          signal: deleteController.signal,
        });
        await response.body?.cancel().catch(() => {});
      } catch {
        // Best-effort remote session cleanup, matching HttpMCPTransport.close().
      } finally {
        clearTimeout(deleteTimer);
        session = { kind: "deleted" };
      }
    })();
    session = { kind: "deleting", promise };
    await promise;
  };

  const closeClient = async (client: MCPClient) => {
    try {
      await client.close();
    } finally {
      await terminateOpenSession();
    }
  };

  const onAbort = () => {
    if (state.kind !== "connecting") return;
    stopError = abortError(input.signal!, name);
    void close();
  };

  const setupTimer = setTimeout(() => {
    if (state.kind !== "connecting") return;
    note({ kind: "timeout" });
    stopError = new Error(`${name} connection timed out after ${input.setupMs}ms`);
    void close();
  }, input.setupMs);

  const clearHandshakeGuards = () => {
    clearTimeout(setupTimer);
    input.signal?.removeEventListener("abort", onAbort);
  };

  const close = (): Promise<void> => {
    if (state.kind === "closed") return state.cleanup.then(() => terminateOpenSession());
    const current = state;
    clearHandshakeGuards();
    if (current.kind === "ready") {
      const cleanup = closeClient(current.client);
      state = { kind: "closed", cleanup };
      return cleanup;
    }
    const error = stopError ?? new Error(`${name} connection was closed.`);
    stopError = error;
    state = { kind: "closed", cleanup: Promise.resolve() };
    initController.abort(error);
    const cleanup = terminateOpenSession();
    state = { kind: "closed", cleanup };
    return cleanup;
  };

  input.signal?.addEventListener("abort", onAbort, { once: true });

  const mcpFetch: typeof fetch = async (requestUrl, requestInit) => {
    const method = (requestInit?.method ?? "GET").toUpperCase();
    if (method === "DELETE") {
      if (session.kind === "deleting") {
        await session.promise;
        return new Response(null, { status: 200 });
      }
      if (session.kind === "deleted") return new Response(null, { status: 200 });
      const responsePromise = send(requestUrl, requestInit);
      const done = responsePromise
        .then(
          () => {},
          () => {},
        )
        .finally(() => {
          session = { kind: "deleted" };
        });
      session = { kind: "deleting", promise: done };
      return responsePromise;
    }
    if (method === "POST") {
      const protocol = headerValue(requestInit?.headers, "mcp-protocol-version");
      if (protocol && session.kind === "open") {
        session = { ...session, protocolVersion: protocol };
      }
      if (rpcRequest(requestInit?.body).method === "initialize") {
        initController.signal.throwIfAborted();
        const requestProtocol = protocol ?? MCP_LEGACY_PROTOCOL_VERSION;
        const initFetchController = new AbortController();
        const initFetchTimer = setTimeout(() => initFetchController.abort(), Math.max(input.setupMs, CLOSE_MS));
        initFetchTimer.unref?.();
        // Let an already-sent initialize finish so we still receive mcp-session-id and can send DELETE.
        const tracked = send(requestUrl, { ...requestInit, signal: initFetchController.signal }).then(
          async (response) => {
            const id = response.headers.get("mcp-session-id");
            if (id && session.kind === "none") {
              session = {
                kind: "open",
                id,
                protocolVersion: response.headers.get("mcp-protocol-version") ?? requestProtocol,
              };
            }
            if (initController.signal.aborted) {
              try {
                const negotiated = await readNegotiatedProtocol(response);
                if (negotiated && session.kind === "open") {
                  session = { ...session, protocolVersion: negotiated };
                }
              } finally {
                clearTimeout(initFetchTimer);
              }
              await terminateOpenSession();
              throw abortError(initController.signal, name);
            }
            clearTimeout(initFetchTimer);
            return response;
          },
          (error: unknown) => {
            clearTimeout(initFetchTimer);
            throw error;
          },
        );
        return raceAbort(tracked, initController.signal, name, (response) => {
          void response.body?.cancel().catch(() => {});
          void terminateOpenSession();
        });
      }
    }
    return send(requestUrl, requestInit);
  };

  const ready = createMCPClient({
    transport: {
      type: "http",
      url: input.url,
      redirect: "error",
      fetch: mcpFetch,
      onSessionIdChange: (id) => {
        if (!id) return;
        if (session.kind === "none") {
          session = { kind: "open", id, protocolVersion: MCP_LEGACY_PROTOCOL_VERSION };
        } else if (session.kind === "open") {
          session = { ...session, id };
        }
      },
    },
    initializationOptions: { signal: initController.signal },
  }).then(
    async (client) => {
      clearHandshakeGuards();
      if (state.kind === "closed") {
        await closeClient(client);
        throw stopError ?? new Error(`${name} connection was closed.`);
      }
      state = { kind: "ready", client };
      return client;
    },
    async (error: unknown) => {
      clearHandshakeGuards();
      const failed = stopError ?? error;
      await close();
      throw failed;
    },
  );

  return { ready, close, failure: () => failure };
}

/**
 * Follows every list page. With `maxPages`, a list longer than that or one that repeats a cursor fails as a whole.
 */
export async function listAllTools(
  client: MCPClient,
  input: { signal?: AbortSignal; timeoutMs: () => number; maxPages?: number },
): Promise<ListPage> {
  const options = () => ({ signal: input.signal, timeout: input.timeoutMs() });
  let page = await client.listTools({ options: options() });
  const tools = [...page.tools];
  const cursors = new Set<string>();
  let pages = 1;
  while (page.nextCursor) {
    if (input.maxPages !== undefined) {
      if (pages >= input.maxPages) throw new McpTransportError({ kind: "pages" }, "Too many MCP list pages");
      if (cursors.has(page.nextCursor)) throw new McpTransportError({ kind: "cursor" }, "Repeated MCP list cursor");
      cursors.add(page.nextCursor);
    }
    page = await client.listTools({ params: { cursor: page.nextCursor }, options: options() });
    pages += 1;
    tools.push(...page.tools);
  }
  return { ...page, tools, nextCursor: undefined };
}
