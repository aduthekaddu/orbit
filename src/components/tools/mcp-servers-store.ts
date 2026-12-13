import { z } from "zod";
import { requestJson, type RequestFailure } from "@/lib/request-json";
import type { McpServerView, McpToolMode } from "@/lib/mcp/types";
import { mcpCandidateSchema, mcpServerResponseSchema, mcpServersSchema, mcpSignInSchema } from "./mcp-view";

/** What a server row is doing. One request at a time per row, so a test and an approval never cross. */
export type ServerAction = "idle" | "testing" | "approving" | "signing-in";

/** The last Test connection, approval or sign-in answer this page saw. */
export type ServerResult =
  | { kind: "none" }
  | { kind: "passed"; tools: number; ms: number }
  | { kind: "failed"; error: string };

export type ServerRow = {
  server: McpServerView;
  open: boolean;
  action: ServerAction;
  result: ServerResult;
  // Tool name to the mode a PUT in flight is saving. The selector shows it until the server answers.
  saving: ReadonlyMap<string, McpToolMode>;
  modeError: string | null;
};

export type McpServersState = { loaded: boolean; rows: readonly ServerRow[]; loadError: string | null };

export type McpServersStore = ReturnType<typeof createMcpServers>;

const failureText = (failure: RequestFailure, fallback: string) => (failure.kind === "http" && failure.error) || fallback;
const json = (body: unknown): RequestInit => ({ headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const path = (id: string, action = "") => `/api/mcp/servers/${encodeURIComponent(id)}${action ? `/${action}` : ""}`;

const rowOf = (server: McpServerView, open = false): ServerRow => ({
  server, open, action: "idle", result: { kind: "none" }, saving: new Map(), modeError: null,
});

/** The Tools page starts with full rows. The composer loads them when the sheet opens. */
export function createMcpServers(initial?: readonly McpServerView[], navigate: (url: string) => void = (url) => window.location.assign(url)) {
  let state: McpServersState = { loaded: initial !== undefined, rows: (initial ?? []).map((server) => rowOf(server)), loadError: null };
  const listeners = new Set<() => void>();
  let reloading: AbortController | null = null;

  function set(next: McpServersState) {
    state = next;
    for (const listener of listeners) listener();
  }

  function update(id: string, change: (row: ServerRow) => ServerRow) {
    set({ ...state, rows: state.rows.map((row) => (row.server.id === id ? change(row) : row)) });
  }

  const find = (id: string) => state.rows.find((row) => row.server.id === id);

  /** Reads every server again, so times, errors and the tested list are what the server saved. */
  function reload() {
    reloading?.abort();
    const controller = new AbortController();
    reloading = controller;
    return requestJson("/api/mcp/servers", { signal: controller.signal }, {
      parse: mcpServersSchema,
      onOk: ({ servers }) => {
        const known = new Map(state.rows.map((row) => [row.server.id, row]));
        set({ loaded: true, rows: servers.map((server) => ({ ...(known.get(server.id) ?? rowOf(server)), server })), loadError: null });
      },
      onFailed: () => set({ ...state, loadError: "Could not load servers." }),
    });
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => state,
    added(server: McpServerView) {
      set({ ...state, rows: [...state.rows.filter((row) => row.server.id !== server.id), rowOf(server, true)] });
    },
    removed(id: string) {
      set({ ...state, rows: state.rows.filter((row) => row.server.id !== id) });
    },
    toggle(id: string) {
      update(id, (row) => ({ ...row, open: !row.open }));
    },
    reload,
    async test(id: string) {
      if (!state.loaded) await reload();
      const row = find(id);
      if (!row || row.action !== "idle") return;
      update(id, (current) => ({ ...current, action: "testing" }));
      const started = performance.now();
      await requestJson(path(id, "test"), { method: "POST" }, {
        parse: mcpCandidateSchema,
        onOk: (candidate) => update(id, (current) => ({
          ...current, open: true,
          server: {
            ...current.server, candidate, error: null,
            catalogState: current.server.catalogState === "ready" && current.server.approvedHash !== candidate.candidateHash
              ? "changed" : current.server.catalogState,
          },
          result: { kind: "passed", tools: candidate.tools.length, ms: performance.now() - started },
        })),
        onFailed: (failure) => {
          const error = failureText(failure, "Could not test.");
          // The test route saves a remote failure before returning 502. A refused request (e.g. 429) changes no check.
          update(id, (current) => failure.kind === "http" && failure.status === 502
            ? { ...current, server: { ...current.server, error }, result: { kind: "none" } }
            : { ...current, result: { kind: "failed", error } });
        },
      });
      update(id, (current) => ({ ...current, action: "idle" }));
      await reload();
    },
    async approve(id: string) {
      const row = find(id);
      const candidate = row?.server.candidate;
      if (!row || !candidate || row.action !== "idle") return;
      update(id, (current) => ({ ...current, action: "approving" }));
      let conflict = false;
      await requestJson(path(id, "approve"), { method: "POST", ...json({ candidateHash: candidate.candidateHash, revision: candidate.revision }) }, {
        parse: mcpServerResponseSchema,
        onOk: ({ server }) => update(id, (current) => ({ ...current, server, result: { kind: "none" } })),
        onFailed: (failure) => {
          // A 409 means the list moved since this review. The server kept the fresh list, which the reload shows.
          conflict = failure.kind === "http" && failure.status === 409;
          update(id, (current) => ({ ...current, result: { kind: "failed", error: failureText(failure, "Could not approve.") } }));
        },
      });
      update(id, (current) => ({ ...current, action: "idle" }));
      if (conflict) await reload();
    },
    async setMode(id: string, toolName: string, mode: McpToolMode) {
      const row = find(id);
      if (!row || row.saving.has(toolName)) return;
      const { approvedHash, revision } = row.server;
      const shown = row.server.tools.find((tool) => tool.name === toolName)?.mode;
      if (!approvedHash || shown === undefined || shown === mode) return;
      update(id, (current) => ({ ...current, modeError: null, saving: new Map([...current.saving, [toolName, mode]]) }));
      const done = (current: ServerRow) => new Map([...current.saving].filter(([name]) => name !== toolName));
      let conflict = false;
      await requestJson(path(id, "permissions"), { method: "PUT", ...json({ toolName, mode, approvedHash, revision }) }, {
        parse: mcpServerResponseSchema,
        onOk: ({ server }) => update(id, (current) => ({ ...current, server, saving: done(current) })),
        onFailed: (failure) => {
          conflict = failure.kind === "http" && failure.status === 409;
          update(id, (current) => ({ ...current, saving: done(current), modeError: failureText(failure, "Could not save.") }));
        },
      });
      if (conflict) await reload();
    },
    async signIn(id: string) {
      const row = find(id);
      if (!row || row.action !== "idle") return;
      update(id, (current) => ({ ...current, action: "signing-in" }));
      let leaving = false;
      await requestJson(path(id, "sign-in"), { method: "POST" }, {
        parse: mcpSignInSchema,
        onOk: ({ authorizationUrl }) => {
          leaving = true;
          navigate(authorizationUrl);
        },
        onFailed: (failure) => update(id, (current) => ({ ...current, result: { kind: "failed", error: failureText(failure, "Could not start sign-in.") } })),
      });
      // The page stays busy while the browser leaves for the issuer.
      if (!leaving) update(id, (current) => ({ ...current, action: "idle" }));
    },
  };
}

/** DELETE answers 204 with no body. */
export const deletedSchema = z.undefined();
