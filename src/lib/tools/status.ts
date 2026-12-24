import { and, eq } from "drizzle-orm";
import type { Tool } from "ai";
import { z } from "zod";
import { REDACTED, Redactor } from "../chat-errors";
import { redactionSecrets } from "../connections";
import { getDb } from "../db";
import { toolStatus } from "../db/schema";
import { docsUrl } from "../docs";
import { getInstance, type InstanceSettingsRecord } from "../instance-settings";
import { embeddingsSeen } from "../memory/embed";
import type { UserId, Viewer } from "../policy";
import { getMemoryEnabled } from "../preferences";
import { sandboxEnabled } from "../sandbox/enabled";
import { runCodeInputSchema, runCodeOutputSchema } from "../sandbox/spec";
import { getGithub, type UserGithubRecord } from "../user-github";
import { githubFailureText } from "./github";
import { memoryStorageFailed } from "./memory";
import { TOOL_CATALOG, TOOL_IDS, type TestableToolId, type ToolId, type ToolScope } from "./metadata";
import { SANDBOX_FAILURES, sandboxFailureMessage, sandboxImageMissing } from "./run-code";
import { toolRunEnd } from "./run-status";
import type { ToolContext } from ".";
import { parseSearchRun } from "./search-output";

export type ToolSetupInput = {
  instance: Pick<InstanceSettingsRecord, "searxngUrl" | "tavilyApiKey" | "sandbox"> &
    Partial<Pick<InstanceSettingsRecord, "tavilyKeySet" | "tavilyKeyReadable">>;
  /** Defaults to sandboxEnabled(). */
  sandboxEnvOn?: boolean;
  user: {
    memory: boolean;
    github: Pick<UserGithubRecord, "githubToken"> & Partial<Pick<UserGithubRecord, "githubTokenSet" | "githubTokenReadable">>;
  };
};

export type ToolSetup =
  | { state: "ready" }
  | { state: "missing"; configure: "admin" | "self" }
  | { state: "unreadable"; configure: "admin" | "self" }
  | { state: "disabled"; configure: "admin" | "self" }
  | { state: "server-off" };

/** The outcome of an account's last check or call of a tool. */
export type ToolHealth =
  | { state: "untested" }
  | { state: "working"; lastGoodAt: string }
  | { state: "failing"; lastGoodAt: string | null; failedAt: string; error: string };

/** A tool that is not set up, with what is missing. */
export type ToolOff = { state: "off"; setup: Exclude<ToolSetup, { state: "ready" }> };

/**
 * Memory while the server last saw Ollama fail to embed: it finds memories by full-text search alone. `docsHref` is
 * the README's Ollama steps, for an admin, who can change the server.
 */
export type MemoryLimited = { state: "limited"; reason: "no-embeddings"; lastGoodAt: string | null; docsHref: string | null };

/** What every place shows for a tool. A failure carries its reason, so a tool cannot read as on and failing at once. */
export type ToolStatus = ToolOff | { state: "ready" } | ToolHealth | MemoryLimited;

type ToolViewBase = { label: string; scope: ToolScope; configureHref: string | null };

/** One tool as every place shows it. Only Generated UI reads On and has no switch, and only Memory can read Text search only. */
export type ToolView = ToolViewBase & (
  | { id: "render_ui"; toggleable: false; status: { state: "ready" } }
  | { id: "web_search" | "run_code" | "github"; toggleable: true; status: ToolOff | ToolHealth }
  | { id: "memory"; toggleable: true; status: ToolOff | ToolHealth | MemoryLimited }
);

export type ModelToolSchema = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export type ToolInspection = {
  id: ToolId;
  setup: ToolSetup;
  instruction: string | null;
  tools: ModelToolSchema[];
  error?: string;
};

export type ToolCheckResponse =
  | { ok: true; ms: number; summary: string; tool: ToolView }
  | { ok: false; ms: number; error: string; tool: ToolView };

export type ToolCallOutcome = { ok: true } | { ok: false; error: string };

type ToolStatusRow = typeof toolStatus.$inferSelect;

export const TOOL_ERRORS = {
  searchTimedOut: "Search timed out",
  searchUnavailable: "Search is unavailable",
  sandboxTimedOut: "Code sandbox timed out.",
  sandboxOutOfMemory: "Code sandbox out of memory.",
  sandboxUnexpected: "Code sandbox returned unexpected output.",
  githubTimedOut: "GitHub timed out.",
  memoryUnavailable: "Memory storage is unavailable.",
  checkFailed: "Tool check failed.",
} as const;

// Every message a check or a recorded call may store as it is. Anything else is cleaned first.
const FIXED_ERRORS = new Set<string>([
  ...Object.values(TOOL_ERRORS),
  ...Object.values(SANDBOX_FAILURES),
  ...runCodeInputSchema.shape.language.options.map(sandboxImageMissing),
  "Saved GitHub token is unreadable. Enter it again.",
  "Add a GitHub token.",
  "GitHub MCP URL is not allowed.",
  "GitHub rejected the token (bad request).",
  "GitHub rejected the token.",
  "GitHub did not return a login.",
  "GitHub is unavailable.",
]);

const URLS = /\b[a-z][a-z\d+.-]*:\/\/\S*/gi;
const MAX_ERROR = 200;

export function toolSetup(id: ToolId, input: ToolSetupInput): ToolSetup {
  const { instance, user } = input;
  switch (id) {
    case "web_search":
      if (instance.searxngUrl || instance.tavilyApiKey) return { state: "ready" };
      return { state: instance.tavilyKeySet && instance.tavilyKeyReadable === false ? "unreadable" : "missing", configure: "admin" };
    case "run_code":
      if (!(input.sandboxEnvOn ?? sandboxEnabled())) return { state: "server-off" };
      return instance.sandbox === "on" ? { state: "ready" } : { state: "disabled", configure: "admin" };
    case "github":
      if (user.github.githubToken) return { state: "ready" };
      return { state: user.github.githubTokenSet && user.github.githubTokenReadable === false ? "unreadable" : "missing", configure: "self" };
    case "memory":
      return user.memory ? { state: "ready" } : { state: "disabled", configure: "self" };
    case "render_ui":
      return { state: "ready" };
  }
}

/** The setup a viewer may see: a member cannot fix the instance key, so its state stays an admin detail, as in POST /api/chat. */
export function viewerSetup(id: ToolId, input: ToolSetupInput, viewer: Pick<Viewer, "role">): ToolSetup {
  const setup = toolSetup(id, input);
  return id === "web_search" && setup.state === "unreadable" && viewer.role !== "admin" ? { state: "missing", configure: "admin" } : setup;
}

/**
 * The only place a ToolStatus is made, so every place that shows a tool reads the same state. `embeds` is whether the
 * server last saw Ollama embed, or null before anything asked. A failure outranks Text search only.
 */
function statusFrom(id: ToolId, setup: ToolSetup, row: ToolStatusRow | undefined, embeds: boolean | null, viewer: Pick<Viewer, "role">): ToolStatus {
  if (setup.state !== "ready") return { state: "off", setup };
  if (!TOOL_CATALOG[id].testable) return { state: "ready" };
  const lastOkAt = row?.lastOkAt ?? null;
  const lastFailedAt = row?.lastFailedAt ?? null;
  if (lastFailedAt && (!lastOkAt || lastFailedAt.getTime() >= lastOkAt.getTime())) {
    return { state: "failing", lastGoodAt: lastOkAt?.toISOString() ?? null, failedAt: lastFailedAt.toISOString(), error: row?.lastError ?? TOOL_ERRORS.checkFailed };
  }
  if (id === "memory" && embeds === false) {
    const docsHref = viewer.role === "admin" ? docsUrl("README.md#memory-embeddings") : null;
    return { state: "limited", reason: "no-embeddings", lastGoodAt: lastOkAt?.toISOString() ?? null, docsHref };
  }
  return lastOkAt ? { state: "working", lastGoodAt: lastOkAt.toISOString() } : { state: "untested" };
}

function configureHref(id: ToolId, setup: ToolSetup, viewer: Pick<Viewer, "role">): string | null {
  const admin = viewer.role === "admin";
  switch (id) {
    case "web_search":
      return admin ? "/admin#search" : null;
    case "run_code":
      return admin && setup.state !== "server-off" ? "/admin#sandbox" : null;
    case "github":
      return "/settings#github";
    case "memory":
      return "/settings#memory";
    case "render_ui":
      return null;
  }
}

export function toolView(id: ToolId, input: ToolSetupInput, row: ToolStatusRow | undefined, viewer: Pick<Viewer, "role">, embeds: boolean | null = null): ToolView {
  const { label, scope, toggleable } = TOOL_CATALOG[id];
  const status = statusFrom(id, viewerSetup(id, input, viewer), row, embeds, viewer);
  // statusFrom gives On only to the tool that is not testable and Text search only to Memory alone.
  return { id, label, scope, toggleable, configureHref: configureHref(id, toolSetup(id, input), viewer), status } as ToolView;
}

// Only an account with Memory on reads what the server saw of Ollama, since only Memory's status uses it.
function embedsFor(input: ToolSetupInput): boolean | null {
  return input.user.memory ? embeddingsSeen() : null;
}

/** What every tool reads for one account: the instance, the account's GitHub settings, and its memory switch. */
export function loadToolContext(userId: UserId) {
  return { instance: getInstance(), user: { id: userId, memory: getMemoryEnabled(userId), github: getGithub(userId) } };
}

/**
 * The viewer's tools in page order, from SQLite and what the server last saw of Ollama. It never waits on a backend
 * and never opens GitHub MCP.
 */
export function listToolViews(viewer: Viewer): ToolView[] {
  const context = loadToolContext(viewer.id);
  const rows = getDb().select().from(toolStatus).where(eq(toolStatus.userId, viewer.id)).all();
  const embeds = embedsFor(context);
  return TOOL_IDS.map((id) => toolView(id, context, rows.find((row) => row.toolId === id), viewer, embeds));
}

export function toolViewFor(viewer: Viewer, id: ToolId): ToolView {
  const context = loadToolContext(viewer.id);
  const row = getDb().select().from(toolStatus).where(and(eq(toolStatus.userId, viewer.id), eq(toolStatus.toolId, id))).get();
  return toolView(id, context, row, viewer, id === "memory" ? embedsFor(context) : null);
}

/** A stored error: a fixed message as it is, anything else without credentials or URLs and capped at 200 characters. */
export function sanitizeToolError(message: string, redact: Redactor): string {
  if (FIXED_ERRORS.has(message)) return message;
  const safe = redact.diagnostic(message);
  const text = safe.replace(URLS, "").replace(/\s+/g, " ").trim().slice(0, MAX_ERROR);
  return safe === REDACTED || !text ? TOOL_ERRORS.checkFailed : text;
}

function savedSecrets(userId: UserId) {
  return new Redactor(getInstance(), getGithub(userId), ...redactionSecrets(userId));
}

// The settings each testable tool runs with. Saving new ones clears the tool's status, so a call that outlived that
// save records nothing. Compared in memory only.
const settingsOf: Record<TestableToolId, (context: ToolContext) => readonly unknown[]> = {
  web_search: ({ instance }) => [instance.searxngUrl, instance.tavilyApiKey],
  run_code: ({ instance }) => [instance.sandbox],
  github: ({ user }) => [user.github.githubToken, user.github.githubMcpUrl],
  memory: ({ user }) => [user.memory],
};

function stillSaved(toolId: TestableToolId, used: ToolContext) {
  const [then, now] = [settingsOf[toolId](used), settingsOf[toolId](loadToolContext(used.user.id))];
  return then.length === now.length && then.every((value, index) => value === now[index]);
}

// Test and chat can load separate copies of this module. A Memory call recorded while Test waits for Ollama
// supersedes the storage check, even when both calls share a timestamp.
const globalStatus = globalThis as typeof globalThis & { __orbitMemoryChecks?: Map<UserId, symbol> };
const pendingMemoryChecks = globalStatus.__orbitMemoryChecks ??= new Map<UserId, symbol>();

/** Finish returns true only if this check still has the latest storage result for the account. */
export function beginMemoryCheck(userId: UserId) {
  const token = Symbol();
  pendingMemoryChecks.set(userId, token);
  return () => pendingMemoryChecks.get(userId) === token && pendingMemoryChecks.delete(userId);
}

/**
 * Records the outcome of a call made with the `used` settings for their account. A call whose tool settings changed
 * while it ran records nothing. A write that fails, such as for an account deleted mid-reply, only logs.
 */
export function recordToolCall(used: ToolContext, toolId: TestableToolId, outcome: ToolCallOutcome, redact?: Redactor) {
  const userId = used.user.id;
  try {
    if (!stillSaved(toolId, used)) return;
    const now = new Date();
    const values = outcome.ok
      ? { lastOkAt: now, lastFailedAt: null, lastError: null }
      : { lastFailedAt: now, lastError: sanitizeToolError(outcome.error, redact ?? savedSecrets(userId)) };
    getDb().insert(toolStatus).values({ userId, toolId, ...values })
      .onConflictDoUpdate({ target: [toolStatus.userId, toolStatus.toolId], set: values }).run();
    if (toolId === "memory") pendingMemoryChecks.delete(userId);
  } catch (error) {
    console.warn("tool status write failed", { tool: toolId, error: error instanceof Error ? error.name : "Error" });
  }
}

const failureText = z.object({ error: z.string() });

function fixedOr(output: unknown, fallback: string): string {
  const parsed = failureText.safeParse(output);
  return parsed.success && FIXED_ERRORS.has(parsed.data.error) ? parsed.data.error : fallback;
}

// A failed result proves the backend answered unless it is an infrastructure failure, so a model's bad input does
// not mark a healthy tool Failing. Any GitHub result, an isError one included, came back over a working MCP session.
function resultOutcome(toolId: TestableToolId, modelToolName: string, output: unknown): ToolCallOutcome | null {
  const end = toolRunEnd({ state: "output-available", output }, false, modelToolName);
  if (end.status === "cancelled" || end.status === "running") return null;
  if (end.status === "succeeded") return { ok: true };
  switch (toolId) {
    case "run_code":
      return runCodeOutputSchema.safeParse(output).success ? { ok: true } : { ok: false, error: fixedOr(output, SANDBOX_FAILURES.failed) };
    case "memory":
      return memoryStorageFailed(output) ? { ok: false, error: TOOL_ERRORS.memoryUnavailable } : { ok: true };
    case "web_search": {
      const search = parseSearchRun(output);
      return { ok: false, error: search.state === "failed" ? fixedOr(search, TOOL_ERRORS.searchUnavailable) : TOOL_ERRORS.searchUnavailable };
    }
    case "github":
      return { ok: true };
  }
}

/** The fixed message for a call of a testable tool that threw. */
export function thrownToolError(toolId: TestableToolId, error: unknown, input: unknown, redact: Redactor): string {
  switch (toolId) {
    case "web_search":
      return TOOL_ERRORS.searchUnavailable;
    case "run_code":
      return sandboxFailureMessage(error, runCodeInputSchema.safeParse(input).data?.language ?? "python");
    case "github":
      return githubFailureText(error, redact);
    case "memory":
      return TOOL_ERRORS.memoryUnavailable;
  }
}

/** Records each real call of a testable tool, built with the `used` settings, and passes the call through unchanged. */
export function recordingTool(tool: Tool, modelToolName: string, toolId: TestableToolId, used: ToolContext, redact: Redactor): Tool {
  const execute = tool.execute?.bind(tool);
  if (!execute) return tool;
  return {
    ...tool,
    execute: async (input, options) => {
      let output: unknown;
      try {
        output = await execute(input, options);
      } catch (error) {
        const aborted = options.abortSignal?.aborted || error instanceof Error && error.name === "AbortError";
        if (!aborted) recordToolCall(used, toolId, { ok: false, error: thrownToolError(toolId, error, input, redact) }, redact);
        throw error;
      }
      if (options.abortSignal?.aborted) return output;
      const outcome = resultOutcome(toolId, modelToolName, output);
      if (outcome) recordToolCall(used, toolId, outcome, redact);
      return output;
    },
  };
}
