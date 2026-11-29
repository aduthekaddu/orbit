import { createHash } from "node:crypto";
import { Redactor } from "../chat-errors";
import { MCP_LIMITS, type JsonObject, type JsonValue, type McpCatalogDiff, type McpHints, type McpPinnedTool, type McpToolDefinition } from "./types";

// Pure catalog rules: bound and canonicalize a listed catalog, hash it, give each tool a model alias, diff two lists
// and carry permission choices over a reapproval. Everything a server sends is untrusted until parseCatalog accepts it.

export type CatalogError = "too-many" | "invalid";
export type CatalogResult = { ok: true; tools: McpToolDefinition[]; hash: string } | { ok: false; error: CatalogError };

class Invalid extends Error {}

const HINTS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const satisfies readonly (keyof McpHints)[];
const REF_KEYS = new Set(["$ref", "$dynamicRef", "$recursiveRef"]);
const SCHEMA_MAPS = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas", "dependencies"]);
const LITERAL_VALUES = new Set(["default", "const", "enum", "examples"]);
type SchemaPosition = "schema" | "map" | "literal";
const CONTROL = /[\u0000-\u001f\u007f]/;
const ALIAS = /^mcp_[a-z0-9_]{1,60}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Copies plain JSON with sorted keys. Object.fromEntries defines "__proto__" as data, so a key cannot reach the prototype.
function canonical(value: unknown, depth: number, position: SchemaPosition = "schema"): JsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Invalid();
    return value;
  }
  if (depth >= MCP_LIMITS.schemaDepth) throw new Invalid();
  if (Array.isArray(value)) return value.map((item) => canonical(item, depth + 1, position));
  if (!isRecord(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) throw new Invalid();
  const keys = Object.keys(value).sort();
  return Object.fromEntries(keys.map((key) => {
    const item = value[key];
    // A map's keys are names, not keywords. Its values can be schemas and still need the reference check.
    // Literal values stay data at every depth. All positions keep the same copying and size checks.
    if (position === "schema" && REF_KEYS.has(key) && (typeof item !== "string" || !item.startsWith("#"))) {
      throw new Invalid();
    }
    const next = position === "literal" || (position === "schema" && LITERAL_VALUES.has(key)) ? "literal"
      : position === "schema" && SCHEMA_MAPS.has(key) ? "map" : "schema";
    return [key, canonical(item, depth + 1, next)];
  }));
}

function schema(value: unknown, requireObject: boolean): JsonObject {
  const copy = canonical(value, 0);
  if (!isRecord(copy)) throw new Invalid();
  if (requireObject && copy.type !== "object") throw new Invalid();
  return copy as JsonObject;
}

function optionalText(value: unknown, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > max) throw new Invalid();
  return value;
}

function hints(value: unknown): McpHints | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Invalid();
  const kept = HINTS.flatMap((hint) => typeof value[hint] === "boolean" ? [[hint, value[hint]] as const] : []).sort(([a], [b]) => a.localeCompare(b));
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}

function definition(raw: unknown): McpToolDefinition {
  if (!isRecord(raw)) throw new Invalid();
  const { name } = raw;
  if (typeof name !== "string" || name.length < 1 || name.length > MCP_LIMITS.toolName || CONTROL.test(name)) throw new Invalid();
  const entries: [string, unknown][] = [
    ["annotations", hints(raw.annotations)],
    ["description", optionalText(raw.description, MCP_LIMITS.description)],
    ["inputSchema", schema(raw.inputSchema, true)],
    ["name", name],
    ["outputSchema", raw.outputSchema === undefined ? undefined : schema(raw.outputSchema, false)],
    ["title", optionalText(raw.title, MCP_LIMITS.title)],
  ];
  return Object.fromEntries(entries.filter(([, value]) => value !== undefined)) as McpToolDefinition;
}

function byName(a: { name: string }, b: { name: string }) {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function json(value: unknown): string {
  return JSON.stringify(value);
}

export function catalogHash(tools: readonly McpToolDefinition[]): string {
  return createHash("sha256").update(json([...tools].sort(byName))).digest("hex");
}

function definitions(raw: unknown): McpToolDefinition[] {
  if (!Array.isArray(raw)) throw new Invalid();
  const tools = raw.map(definition).sort(byName);
  if (tools.some((tool, index) => index > 0 && tools[index - 1].name === tool.name)) throw new Invalid();
  return tools;
}

export function catalogContainsCredential(tools: readonly McpToolDefinition[], credentials: readonly string[]): boolean {
  if (credentials.length === 0) return false;
  const redact = new Redactor(null, ...credentials.map((apiKey) => ({ apiKey })));
  function contains(value: unknown): boolean {
    if (typeof value === "string") return redact.diagnostic(value, [], []) !== value;
    if (Array.isArray(value)) return value.some(contains);
    if (!isRecord(value)) return false;
    return Object.entries(value).some(([key, child]) => contains(key) || contains(child));
  }
  return tools.some(contains);
}

/** Accepts every page of a listed catalog together, or rejects the whole list. */
export function parseCatalog(raw: unknown, credentials: readonly string[] = []): CatalogResult {
  if (Array.isArray(raw) && raw.length > MCP_LIMITS.tools) return { ok: false, error: "too-many" };
  try {
    const tools = definitions(raw);
    if (Buffer.byteLength(json(tools)) > MCP_LIMITS.catalogBytes) return { ok: false, error: "too-many" };
    if (catalogContainsCredential(tools, credentials)) return { ok: false, error: "invalid" };
    return { ok: true, tools, hash: catalogHash(tools) };
  } catch (error) {
    if (error instanceof Invalid) return { ok: false, error: "invalid" };
    throw error;
  }
}

/** A catalog stored in mcp_servers. A row that does not parse is corrupt, so this throws. */
export function parseStoredCatalog(stored: string): McpToolDefinition[] {
  const parsed = parseCatalog(JSON.parse(stored));
  if (!parsed.ok) throw new Error("A stored MCP catalog is invalid.");
  return parsed.tools;
}

/** A pin stored in mcp_servers: a parsed catalog whose every tool has a distinct, valid alias. */
export function parsePinned(stored: string): McpPinnedTool[] {
  const raw: unknown = JSON.parse(stored);
  if (!Array.isArray(raw)) throw new Error("A stored MCP pin is invalid.");
  const aliases = raw.map((entry) => isRecord(entry) ? entry.alias : undefined);
  const parsed = parseCatalog(raw.map((entry) => isRecord(entry) ? Object.fromEntries(Object.entries(entry).filter(([key]) => key !== "alias")) : entry));
  if (!parsed.ok || aliases.some((alias) => typeof alias !== "string" || !ALIAS.test(alias)) || new Set(aliases).size !== aliases.length) {
    throw new Error("A stored MCP pin is invalid.");
  }
  const byTool = new Map(raw.map((entry, index) => [(entry as { name: string }).name, aliases[index] as string]));
  return parsed.tools.map((tool) => ({ ...tool, alias: byTool.get(tool.name)! }));
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function aliasCandidates(serverId: string, name: string): string[] {
  const prefix = `mcp_${digest(serverId).slice(0, 8)}_`;
  const room = MCP_LIMITS.aliasLength - prefix.length;
  const clean = name.toLowerCase().replace(/[^a-z0-9_]/g, "_");
  const hashed = [8, 12, 16, 24, 32].map((length) => {
    const suffix = `_${digest(name).slice(0, length)}`;
    return prefix + clean.slice(0, room - suffix.length) + suffix;
  });
  return clean === name && clean.length <= room ? [prefix + clean, ...hashed] : hashed;
}

/**
 * Gives each tool a model alias under `mcp_` within the provider's 64-character limit. A name that is already safe
 * keeps it after the server's tag; any other name gets a hash suffix. A tool the previous pin had keeps its alias.
 */
export function assignAliases(serverId: string, tools: readonly McpToolDefinition[], previous: readonly McpPinnedTool[] = []): McpPinnedTool[] {
  const taken = new Set<string>();
  const assigned = new Map<string, string>();
  const names = new Set(tools.map((tool) => tool.name));
  for (const tool of previous) {
    if (names.has(tool.name) && ALIAS.test(tool.alias) && !taken.has(tool.alias)) {
      taken.add(tool.alias);
      assigned.set(tool.name, tool.alias);
    }
  }
  for (const tool of [...tools].sort(byName)) {
    if (assigned.has(tool.name)) continue;
    const alias = aliasCandidates(serverId, tool.name).find((candidate) => !taken.has(candidate));
    if (!alias) throw new Error("No free MCP alias.");
    taken.add(alias);
    assigned.set(tool.name, alias);
  }
  return [...tools].sort(byName).map((tool) => ({ ...tool, alias: assigned.get(tool.name)! }));
}

function strip(tool: McpToolDefinition): McpToolDefinition {
  const { alias: _alias, ...definition } = tool as McpPinnedTool;
  return definition;
}

function same(a: McpToolDefinition, b: McpToolDefinition): boolean {
  return json(strip(a)) === json(strip(b));
}

/** Added, changed and removed tool names from the pin to a new list. With no pin, every tool is added. */
export function diffCatalogs(pinned: readonly McpToolDefinition[] | null, next: readonly McpToolDefinition[]): McpCatalogDiff {
  const before = new Map((pinned ?? []).map((tool) => [tool.name, tool]));
  const after = new Map(next.map((tool) => [tool.name, tool]));
  const sorted = (names: string[]) => names.sort();
  return {
    added: sorted([...after.keys()].filter((name) => !before.has(name))),
    changed: sorted([...after.entries()].filter(([name, tool]) => before.has(name) && !same(before.get(name)!, tool)).map(([name]) => name)),
    removed: sorted([...before.keys()].filter((name) => !after.has(name))),
  };
}

/**
 * The stored choices after a reapproval: identical tools keep theirs, a changed tool keeps Off but loses Always,
 * a removed tool loses its row, and a new tool starts on Ask, which has no row.
 */
export function carryOverModes(
  previous: readonly McpToolDefinition[],
  next: readonly McpToolDefinition[],
  modes: ReadonlyMap<string, "off" | "always">,
): Map<string, "off" | "always"> {
  const before = new Map(previous.map((tool) => [tool.name, tool]));
  const after = new Map(next.map((tool) => [tool.name, tool]));
  const kept = new Map<string, "off" | "always">();
  for (const [name, mode] of modes) {
    const old = before.get(name);
    const now = after.get(name);
    if (!now) continue;
    if (old && same(old, now)) kept.set(name, mode);
    else if (mode === "off") kept.set(name, mode);
  }
  return kept;
}
