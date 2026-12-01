import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { and, eq, exists, isNull } from "drizzle-orm";
import { z } from "zod";
import { accountExists, getAdminId } from "./admin-users";
import { anthropicBaseUrl, normalizeBaseUrl } from "./base-url";
import { Redactor, redactUrl, resolveMaskedUrl, urlSecrets } from "./chat-errors";
import { getDb } from "./db";
import { chats, hiddenModels, pendingConnection, providerConnections, user, userPreferences } from "./db/schema";
import { DEFAULT_EFFORT, isEffort, type Effort } from "./effort";
import { readEnv } from "./env";
import { clearModelCaps, listModels, rememberModelCaps, type ListedModel } from "./model-list";
import { getInstance } from "./instance-settings";
import { checkProviderUrl, providerFetch } from "./net-guard";
import { policyFor, type UserId, type Viewer } from "./policy";
import { BASE_URL_AAD, decryptSecret, encryptSecret, SecretKeyMismatch, secretKeySource, SecretUnreadable } from "./secrets";

export type ConnectionKind = "openai-compatible" | "anthropic";

export type ProviderConnection =
  | { id: string; userId: UserId; kind: "openai-compatible"; label: string; baseUrl: string; createdAt: Date }
  | { id: string; userId: UserId; kind: "anthropic"; label: string; createdAt: Date };

// The base URL is null when this server's secret key cannot open it. Settings still lists the connection for repair.
export type SavedConnection =
  | ProviderConnection
  | { id: string; userId: UserId; kind: "openai-compatible"; label: string; baseUrl: null; createdAt: Date };

// keyReadable is false when this server's secret key cannot open the saved key or base URL, so Settings can say which
// connection to re-enter. The base URL is then empty.
export type PublicConnection =
  | { id: string; kind: "openai-compatible"; label: string; baseUrl: string; createdAt: Date; keySet: true; keyReadable: boolean }
  | { id: string; kind: "anthropic"; label: string; createdAt: Date; keySet: true; keyReadable: boolean };

export type SharedConnection = Pick<PublicConnection, "id" | "kind" | "label">;
export type PickableConnection = PublicConnection | SharedConnection;

/** The decrypted secrets of one connection. The Redactor masks them in everything Orbit stores, streams, or logs. */
export type ConnectionSecrets = { apiKey: string; baseUrl?: string };

export type NewConnection =
  | { kind: "openai-compatible"; label: string; baseUrl: string; apiKey: string }
  | { kind: "anthropic"; label: string; apiKey: string };

export type ConnectionPatch = { label?: string; baseUrl?: string; apiKey?: string };

export type ModelDefaults = { connectionId: string | null; model: string | null; effort: Effort | null };

const connectionRow = z.discriminatedUnion("kind", [
  z.object({ id: z.string(), userId: z.string().brand<"UserId">(), kind: z.literal("openai-compatible"), label: z.string(), baseUrlCiphertext: z.string(), createdAt: z.date() }),
  z.object({ id: z.string(), userId: z.string().brand<"UserId">(), kind: z.literal("anthropic"), label: z.string(), baseUrlCiphertext: z.null(), createdAt: z.date() }),
]);

function opened(ciphertext: string, aad?: string) {
  try {
    return decryptSecret(ciphertext, aad);
  } catch (error) {
    if (error instanceof SecretUnreadable) return null;
    throw error;
  }
}

const DEFAULT_LABEL = "Provider";

/** The label of a provider nobody named: its host. It never throws, so a saved URL that does not parse cannot block an upgrade. */
export function urlHostLabel(raw: unknown): string {
  try {
    return (typeof raw === "string" && new URL(raw).host) || DEFAULT_LABEL;
  } catch {
    return DEFAULT_LABEL;
  }
}

// A credential shorter than this is too likely to match ordinary label text, such as "api" or "dev". The text redactor's
// threshold is 12, which lets a short token through a host-derived label. A label that wrongly matches only becomes "Provider".
const MIN_LABEL_CREDENTIAL = 4;

// Labels are stored in plain text, so a label that repeats a credential of any given connection becomes the default.
function labelWithoutCredentials(label: string, connections: ConnectionSecrets[]) {
  const lower = label.toLowerCase();
  const exact = connections.flatMap(({ apiKey, baseUrl }) => [apiKey, ...urlSecrets(baseUrl)]);
  const holdsExact = exact.some((value) => value.length >= MIN_LABEL_CREDENTIAL && lower.includes(value.toLowerCase()));
  return holdsExact || new Redactor(null, ...connections).text(label) !== label ? DEFAULT_LABEL : label;
}

/** The label of a connection created from a base URL nobody typed in a form: the host, unless the host repeats a credential. */
export function hostLabel(baseUrl: string | null, apiKey: string) {
  return labelWithoutCredentials(urlHostLabel(baseUrl), [{ apiKey, baseUrl: baseUrl ?? undefined }]);
}

// Migration 0027 encrypts the base URLs under this server's key. Under another key, a connection would sit under two.
const PLAIN_URL_TABLES = [
  { table: "provider_connections", label: "label" },
  { table: "pending_connection", label: "NULL" },
];
const PENDING_NAME = "the provider saved before sign-up";
const SHOWN_NAMES = 5;

type PlainUrlRow = { label: string | null; baseUrl: string; apiKeyCiphertext: string };

function plainUrlRows(sqlite: Database.Database): PlainUrlRow[] | null {
  const pending = PLAIN_URL_TABLES.filter(({ table }) => (sqlite.pragma(`table_info(${table})`) as { name: string }[]).some(({ name }) => name === "base_url"));
  if (pending.length === 0) return null;
  return pending.flatMap(({ table, label }) =>
    sqlite.prepare(`SELECT ${label} AS label, base_url AS baseUrl, api_key_ciphertext AS apiKeyCiphertext FROM ${table} WHERE base_url IS NOT NULL`).all() as PlainUrlRow[]);
}

/**
 * Throws SecretKeyMismatch while migration 0027 is pending and this server's secret key cannot read the API key of a
 * connection whose base URL 0027 will encrypt: every provider connection with a base URL, and the pending connection. The
 * error names them. A connection without a base URL is not checked, because 0027 encrypts nothing of it. It runs before
 * any migration, which can create a key file, so a refusal changes nothing. A connection that an earlier migration
 * creates is encrypted under the key in use, so it is readable by construction.
 */
export function requireProviderKeysOpen(sqlite: Database.Database) {
  const rows = plainUrlRows(sqlite) ?? [];
  const unreadable = rows.filter(({ apiKeyCiphertext }) => apiKeyCiphertext && opened(apiKeyCiphertext) === null);
  if (unreadable.length === 0) return;
  const known = rows.map(({ baseUrl, apiKeyCiphertext }) => ({ apiKey: apiKeyCiphertext ? opened(apiKeyCiphertext) ?? "" : "", baseUrl }));
  const names = unreadable.map(({ label }) => (label === null ? PENDING_NAME : `"${labelWithoutCredentials(label, known)}"`));
  const more = names.length - SHOWN_NAMES;
  throw new SecretKeyMismatch(secretKeySource(), more > 0 ? `${names.slice(0, SHOWN_NAMES).join(", ")} and ${more} more` : names.join(", "));
}

export type SavedLabelCheck = {
  /** Records the credentials of one row whose base URL is still plain. Migration 0027 calls it for every row before it checks a label. */
  note(baseUrl: unknown, apiKeyCiphertext: unknown): void;
  /** The label, or the default when it repeats a credential of any noted connection. */
  label(label: string): string;
};

/**
 * A SQL function cannot query the database while a migration statement runs, so 0027 first passes each row through
 * `note`, and then every label through `label`. That checks a label against the credentials of all connections and of the
 * pending connection, also those that earlier migrations create.
 */
export function savedLabelCheck(): SavedLabelCheck {
  const connections: ConnectionSecrets[] = [];
  return {
    note(baseUrl, apiKeyCiphertext) {
      if (typeof baseUrl !== "string") return;
      connections.push({ apiKey: typeof apiKeyCiphertext === "string" && apiKeyCiphertext ? opened(apiKeyCiphertext) ?? "" : "", baseUrl });
    },
    label: (label) => labelWithoutCredentials(label, connections),
  };
}

function savedConnection(input: unknown): SavedConnection {
  const { baseUrlCiphertext, ...connection } = connectionRow.parse(input);
  if (connection.kind === "anthropic") return connection;
  return { ...connection, kind: connection.kind, baseUrl: baseUrlCiphertext === null ? null : opened(baseUrlCiphertext, BASE_URL_AAD) };
}

function openConnection(connection: SavedConnection): ProviderConnection | null {
  return connection.kind === "anthropic" || connection.baseUrl !== null ? connection : null;
}

/** What the owner must enter again when this server cannot use a connection. A new base URL always needs its key too. */
export type Reentry = "api-key" | "base-url-and-api-key";

export const REENTER: Record<Reentry, string> = {
  "api-key": "Re-enter the API key for this connection in Settings.",
  "base-url-and-api-key": "Re-enter the base URL and API key for this connection in Settings.",
};

export function reentryOf(connection: SavedConnection): Reentry {
  return openConnection(connection) ? "api-key" : "base-url-and-api-key";
}

/** Throws SecretUnreadable when this server's secret key cannot open the saved base URL. */
export function readableConnection(connection: SavedConnection): ProviderConnection {
  const open = openConnection(connection);
  if (!open) throw new SecretUnreadable();
  return open;
}

const columns = {
  id: providerConnections.id,
  userId: providerConnections.userId,
  kind: providerConnections.kind,
  label: providerConnections.label,
  baseUrlCiphertext: providerConnections.baseUrlCiphertext,
  createdAt: providerConnections.createdAt,
};

const owned = (userId: UserId, id: string) => and(eq(providerConnections.userId, userId), eq(providerConnections.id, id));

export function listConnections(userId: UserId): SavedConnection[] {
  const rows = getDb().select(columns).from(providerConnections).where(eq(providerConnections.userId, userId)).orderBy(providerConnections.createdAt).all();
  return rows.map(savedConnection);
}

const credentialColumns = { ...columns, ciphertext: providerConnections.apiKeyCiphertext };

function getConnectionRecord(userId: UserId, id: string) {
  return getDb().select(credentialColumns).from(providerConnections).where(owned(userId, id)).get();
}

export function getConnection(userId: UserId, id: string): SavedConnection | null {
  const row = getConnectionRecord(userId, id);
  return row ? savedConnection(row) : null;
}

/** The plain key, read at call time. Throws SecretUnreadable when this server's secret key cannot open it. */
export function connectionApiKey(userId: UserId, id: string): string {
  const row = getDb().select({ ciphertext: providerConnections.apiKeyCiphertext }).from(providerConnections).where(owned(userId, id)).get();
  if (!row) throw new SecretUnreadable();
  return decryptSecret(row.ciphertext);
}

function secretsOf(connection: SavedConnection, apiKey: string): ConnectionSecrets {
  return { apiKey, baseUrl: connection.kind === "openai-compatible" ? connection.baseUrl ?? undefined : undefined };
}

function keyOrEmpty(ciphertext: string) {
  return opened(ciphertext) ?? "";
}

/** Every readable key and every saved base URL of this user's connections, read per request. */
export function redactionSecrets(userId: UserId): ConnectionSecrets[] {
  const rows = getDb().select(credentialColumns).from(providerConnections).where(eq(providerConnections.userId, userId)).all();
  return rows.map((row) => secretsOf(savedConnection(row), keyOrEmpty(row.ciphertext)));
}

export type RequestedConnection = { from: "request" | "stored"; id: string } | null;

export function pickableConnectionOwner(viewer: Viewer): UserId {
  const adminId = viewer.role === "admin" ? viewer.id : getAdminId() ?? undefined;
  return policyFor(getInstance().hostingMode).connectionOwner(viewer, adminId);
}

export function mayManageConnections(viewer: Viewer): boolean {
  return policyFor(getInstance().hostingMode).mayCreateConnection(viewer);
}

export function pickableConnection(viewer: Viewer, requested: RequestedConnection): SavedConnection | null {
  const ownerId = pickableConnectionOwner(viewer);
  if (requested) {
    const connection = getConnection(ownerId, requested.id);
    if (connection || requested.from === "request") return connection;
  }
  const defaults = getModelDefaults(viewer.id);
  const preferred = defaults.connectionId ? getConnection(ownerId, defaults.connectionId) : null;
  return preferred ?? listConnections(ownerId)[0] ?? null;
}

export function toPublicConnection(connection: SavedConnection, redact: Redactor): PublicConnection {
  const saved = getConnectionRecord(connection.userId, connection.id);
  const keyReadable = !!saved && keyOrEmpty(saved.ciphertext) !== "" && openConnection(connection) !== null;
  const shared = { id: connection.id, label: redact.text(connection.label), createdAt: connection.createdAt, keySet: true, keyReadable } as const;
  if (connection.kind === "anthropic") return { ...shared, kind: connection.kind };
  return { ...shared, kind: connection.kind, baseUrl: connection.baseUrl === null ? "" : redactUrl(connection.baseUrl, redact) };
}

export type ConnectionWrite =
  | { ok: true; connection: SavedConnection }
  | { ok: false; reason: "not-found" | "unreachable" | "key-required" | "conflict" | "forbidden" }
  | { ok: false; reason: "invalid"; error: string };

const LABEL_HOLDS_CREDENTIAL = { ok: false, reason: "invalid", error: "Remove credentials from the label." } as const;
const REQUIRE_PUBLIC_URL = { ok: false, reason: "invalid", error: "Use a public URL." } as const;
const ENTER_BASE_URL = { ok: false, reason: "invalid", error: "Enter a base URL." } as const;
const FORBIDDEN = { ok: false, reason: "forbidden" } as const;
type RequestRedactor = (userId: UserId) => Redactor;

function providerUrl(connection: ProviderConnection) {
  return connection.kind === "openai-compatible" ? connection.baseUrl : anthropicBaseUrl();
}

function connectionWriteRefusal(viewer: Viewer, guarded: boolean) {
  const policy = policyFor(getInstance().hostingMode);
  if (!policy.mayCreateConnection(viewer)) return FORBIDDEN;
  if (!accountExists(viewer.id)) return { ok: false, reason: "not-found" } as const;
  return policy.guardsPrivateHosts && !guarded ? { ok: false, reason: "conflict" } as const : null;
}

async function checkModelsForSave(viewer: Viewer, connection: ProviderConnection, apiKey: string, redact: Redactor) {
  const fetch = providerFetch(getInstance().hostingMode);
  if (fetch && !await checkProviderUrl(providerUrl(connection))) return REQUIRE_PUBLIC_URL;
  const guarded = fetch !== undefined;
  const refusal = connectionWriteRefusal(viewer, guarded);
  if (refusal) return refusal;
  const models = await listModels(connection, apiKey, redact, { cache: false, fetch });
  return { ok: true, models, guarded } as const;
}

export async function addConnection(viewer: Viewer, input: NewConnection, redactFor: RequestRedactor): Promise<ConnectionWrite> {
  if (!mayManageConnections(viewer)) return FORBIDDEN;
  const userId = viewer.id;
  const base = { id: randomUUID(), userId, label: input.label.trim(), createdAt: new Date() };
  const connection: ProviderConnection = input.kind === "anthropic" ? { ...base, kind: "anthropic" } : { ...base, kind: "openai-compatible", baseUrl: normalizeBaseUrl(input.baseUrl) };
  const secrets = secretsOf(connection, input.apiKey);
  const redact = redactFor(userId);
  // Labels are stored in plain text. Check again after listing models, when settings or other connections may have changed.
  if (redact.withCredentials(secrets).text(connection.label) !== connection.label) return LABEL_HOLDS_CREDENTIAL;
  const checked = await checkModelsForSave(viewer, connection, input.apiKey, redact);
  if (!checked.ok) return checked;
  const refusal = connectionWriteRefusal(viewer, checked.guarded);
  if (refusal) return refusal;
  const { models } = checked;
  if (!models) return { ok: false, reason: "unreachable" };
  if (redactFor(userId).withCredentials(secrets).text(connection.label) !== connection.label) return LABEL_HOLDS_CREDENTIAL;
  getDb().transaction((tx) => {
    tx.insert(providerConnections)
      .values({
        ...base,
        kind: connection.kind,
        baseUrlCiphertext: connection.kind === "anthropic" ? null : encryptSecret(connection.baseUrl, BASE_URL_AAD),
        apiKeyCiphertext: encryptSecret(input.apiKey),
      })
      .run();
    completeConnectionSetup(tx, userId);
  });
  rememberModelCaps(connection.id, models);
  return { ok: true, connection };
}

// A new base URL needs a new key, so the saved key never goes to another host. Resending the masked URL keeps both.
export async function updateConnection(viewer: Viewer, id: string, patch: ConnectionPatch, redactFor: RequestRedactor): Promise<ConnectionWrite> {
  if (!mayManageConnections(viewer)) return FORBIDDEN;
  const userId = viewer.id;
  const record = getConnectionRecord(userId, id);
  if (!record) return { ok: false, reason: "not-found" };
  const current = savedConnection(record);
  const redact = redactFor(userId);
  if (current.kind === "anthropic" && patch.baseUrl !== undefined) return { ok: false, reason: "invalid", error: "An Anthropic connection has no base URL." };
  const apiKey = patch.apiKey?.trim() || undefined;
  let next: SavedConnection = { ...current, label: patch.label?.trim() || current.label };
  if (current.kind === "openai-compatible" && patch.baseUrl !== undefined) {
    const saved = current.baseUrl;
    const resolved = resolveMaskedUrl({
      submitted: patch.baseUrl,
      saved: saved ?? "",
      redact,
      normalize: normalizeBaseUrl,
      fieldLabel: "Base URL",
    });
    if (!resolved.ok) return { ok: false, reason: "invalid", error: resolved.error };
    if (!resolved.url) return ENTER_BASE_URL;
    const moved = saved === null || normalizeBaseUrl(resolved.url) !== normalizeBaseUrl(saved);
    if (moved && !apiKey) return { ok: false, reason: "key-required" };
    next = { ...next, kind: "openai-compatible", baseUrl: moved || saved === null ? normalizeBaseUrl(resolved.url) : saved };
  }
  const nextSecrets = secretsOf(next, apiKey ?? "");
  if (redact.withCredentials(nextSecrets).text(next.label) !== next.label) return LABEL_HOLDS_CREDENTIAL;
  // A label edit has no provider request. Credential writes, including moves, still validate before saving.
  let models: ListedModel[] | null = null;
  if (apiKey) {
    const target = openConnection(next);
    if (!target) return ENTER_BASE_URL;
    const checked = await checkModelsForSave(viewer, target, apiKey, redact);
    if (!checked.ok) return checked;
    const refusal = connectionWriteRefusal(viewer, checked.guarded);
    if (refusal) return refusal;
    if (!getConnection(userId, id)) return { ok: false, reason: "not-found" };
    if (!checked.models) return { ok: false, reason: "unreachable" };
    if (redactFor(userId).withCredentials(nextSecrets).text(next.label) !== next.label) return LABEL_HOLDS_CREDENTIAL;
    models = checked.models;
  }
  const { changes } = getDb()
    .update(providerConnections)
    .set({
      label: next.label,
      ...(apiKey && next.kind === "openai-compatible" && next.baseUrl !== null ? { baseUrlCiphertext: encryptSecret(next.baseUrl, BASE_URL_AAD) } : {}),
      ...(apiKey ? { apiKeyCiphertext: encryptSecret(apiKey) } : {}),
    })
    .where(and(
      owned(userId, id),
      eq(providerConnections.label, record.label),
      eq(providerConnections.apiKeyCiphertext, record.ciphertext),
      record.baseUrlCiphertext === null ? isNull(providerConnections.baseUrlCiphertext) : eq(providerConnections.baseUrlCiphertext, record.baseUrlCiphertext),
    ))
    .run();
  if (changes === 0) return { ok: false, reason: getConnection(userId, id) ? "conflict" : "not-found" };
  if (models) rememberModelCaps(id, models);
  return { ok: true, connection: next };
}

// Old replies keep their model and effort: messages.connection_id goes null by its foreign key, and the rest stays.
export function deleteConnection(userId: UserId, id: string): boolean {
  const db = getDb();
  const deleted = db.transaction((tx) => {
    const found = tx.select({ id: providerConnections.id }).from(providerConnections).where(owned(userId, id)).get();
    if (!found) return false;
    tx.update(chats).set({ connectionId: null, model: null, reasoningEffort: null }).where(eq(chats.connectionId, id)).run();
    tx.update(userPreferences)
      .set({ defaultConnectionId: null, defaultModel: null, updatedAt: new Date() })
      .where(eq(userPreferences.defaultConnectionId, id))
      .run();
    tx.delete(providerConnections).where(owned(userId, id)).run();
    completeConnectionSetup(tx, userId);
    return true;
  });
  if (deleted) clearModelCaps(id);
  return deleted;
}

export function hiddenModelIds(userId: UserId, connectionId: string): string[] {
  return getDb()
    .select({ modelId: hiddenModels.modelId })
    .from(hiddenModels)
    .where(and(eq(hiddenModels.userId, userId), eq(hiddenModels.connectionId, connectionId)))
    .orderBy(hiddenModels.modelId)
    .all()
    .map((row) => row.modelId);
}

/** False, with nothing written, when this user has no such connection. */
export function setModelHidden(viewer: Viewer, connectionId: string, modelId: string, hidden: boolean): boolean {
  const userId = viewer.id;
  return getDb().transaction((tx) => {
    if (!accountExists(userId) || !pickableConnection(viewer, { from: "request", id: connectionId })) return false;
    if (hidden) tx.insert(hiddenModels).values({ userId, connectionId, modelId }).onConflictDoNothing().run();
    else tx.delete(hiddenModels).where(and(eq(hiddenModels.userId, userId), eq(hiddenModels.connectionId, connectionId), eq(hiddenModels.modelId, modelId))).run();
    return true;
  });
}

export function getModelDefaults(userId: UserId): ModelDefaults {
  const row = getDb()
    .select({ connectionId: userPreferences.defaultConnectionId, model: userPreferences.defaultModel, effort: userPreferences.defaultEffort })
    .from(userPreferences)
    .where(eq(userPreferences.userId, userId))
    .get();
  return { connectionId: row?.connectionId ?? null, model: row?.model || null, effort: isEffort(row?.effort) ? row.effort : null };
}

type Writer = Pick<ReturnType<typeof getDb>, "insert">;

function completeConnectionSetup(db: Pick<ReturnType<typeof getDb>, "insert" | "delete" | "select">, userId: UserId) {
  db.insert(userPreferences)
    .values({ userId, providerSetupComplete: true, updatedAt: new Date() })
    .onConflictDoUpdate({ target: userPreferences.userId, set: { providerSetupComplete: true } })
    .run();
  const admin = db.select({ id: user.id }).from(user).where(and(eq(user.id, userId), eq(user.role, "admin")));
  db.delete(pendingConnection).where(and(eq(pendingConnection.id, 1), exists(admin))).run();
}

function writeModelDefaults(db: Writer, userId: UserId, defaults: { connectionId: string; model: string | null; effort: Effort }) {
  const values = { defaultConnectionId: defaults.connectionId, defaultModel: defaults.model, defaultEffort: defaults.effort, updatedAt: new Date() };
  db.insert(userPreferences).values({ userId, ...values }).onConflictDoUpdate({ target: userPreferences.userId, set: values }).run();
}

export function saveModelDefaults(viewer: Viewer, defaults: { connectionId: string; model: string; effort: Effort }): boolean {
  if (!accountExists(viewer.id) || !pickableConnection(viewer, { from: "request", id: defaults.connectionId })) return false;
  writeModelDefaults(getDb(), viewer.id, defaults);
  return true;
}

/**
 * Adopt the pending provider or the environment once. A failed write leaves setup open for another attempt.
 * A manual connection also completes setup, so its later deletion cannot restore a previous provider.
 */
export function seedConnection(viewer: Viewer) {
  if (viewer.role !== "admin") return;
  const userId = viewer.id;
  getDb().transaction(
    (tx) => {
      const preferences = tx.select({ complete: userPreferences.providerSetupComplete }).from(userPreferences).where(eq(userPreferences.userId, userId)).get();
      if (preferences?.complete) return;
      if (tx.select({ id: providerConnections.id }).from(providerConnections).where(eq(providerConnections.userId, userId)).get()) {
        completeConnectionSetup(tx, userId);
        return;
      }
      const pending = tx.select().from(pendingConnection).where(eq(pendingConnection.id, 1)).get();
      const envBaseUrl = readEnv("ORBIT_BASE_URL");
      const envApiKey = readEnv("ORBIT_API_KEY");
      const source = pending
        ? {
          label: hostLabel(opened(pending.baseUrlCiphertext, BASE_URL_AAD), opened(pending.apiKeyCiphertext) ?? ""),
          baseUrlCiphertext: pending.baseUrlCiphertext,
          ciphertext: pending.apiKeyCiphertext,
          model: pending.model,
          effort: isEffort(pending.effort) ? pending.effort : DEFAULT_EFFORT,
        }
        : envBaseUrl && envApiKey
          ? {
            label: hostLabel(envBaseUrl, envApiKey),
            baseUrlCiphertext: encryptSecret(envBaseUrl, BASE_URL_AAD),
            ciphertext: encryptSecret(envApiKey),
            model: readEnv("ORBIT_MODEL") ?? null,
            effort: DEFAULT_EFFORT,
          }
          : null;
      if (source) {
        const id = randomUUID();
        tx.insert(providerConnections)
          .values({ id, userId, kind: "openai-compatible", label: source.label, baseUrlCiphertext: source.baseUrlCiphertext, apiKeyCiphertext: source.ciphertext, createdAt: new Date() })
          .run();
        writeModelDefaults(tx, userId, { connectionId: id, model: source.model, effort: source.effort });
      }
      completeConnectionSetup(tx, userId);
    },
    { behavior: "immediate" },
  );
}

export function trySeedConnection(viewer: Viewer) {
  if (viewer.role !== "admin") return;
  try {
    seedConnection(viewer);
  } catch {
    // Database errors can include provider URLs or statement parameters.
    console.error("connection seed failed");
  }
}
