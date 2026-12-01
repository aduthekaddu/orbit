import type Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { Redactor } from "./chat-errors";
import { redactionSecrets } from "./connections";
import { getDb, scrubDroppedSecrets, type OrbitDb } from "./db";
import { withMigrationLock } from "./db/migration-lock";
import { instanceSettings, startupPasses, user } from "./db/schema";
import { getInstance } from "./instance-settings";
import { mcpRedactionSecrets } from "./mcp/store";
import { memoryTextNorm } from "./memory/store";
import { maskTextRuns } from "./messages";
import { dataDirectory } from "./paths";
import { parseViewer } from "./policy";
import { getGithub } from "./user-github";

const PASS = "mask-saved-credentials";
const BATCH = 500;

type Row = { rowid: number } & Record<string, unknown>;
type Mask = (value: string) => string;

/** Every stored credential of every account, so a reply that repeated another account's key is masked too. */
function everyStoredCredential(db: OrbitDb): Redactor {
  // A new install opens the database once before its settings row is seeded, and has nothing saved to mask.
  const seeded = db.select({ id: instanceSettings.id }).from(instanceSettings).where(eq(instanceSettings.id, 1)).get();
  const accounts = db.select({ id: user.id, role: user.role }).from(user).all().map((row) => parseViewer(row).id);
  return new Redactor(
    seeded ? getInstance(db) : null,
    ...accounts.flatMap((id) => [
      getGithub(id, db),
      ...redactionSecrets(id, db),
      ...mcpRedactionSecrets(id, db).map((apiKey) => ({ apiKey })),
    ]),
  );
}

function eachRow(sqlite: Database.Database, table: string, columns: readonly string[], visit: (row: Row) => void) {
  const read = sqlite.prepare(`SELECT rowid AS rowid, ${columns.join(", ")} FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ${BATCH}`);
  let after = Number.MIN_SAFE_INTEGER;
  for (;;) {
    const rows = read.all(after) as Row[];
    for (const row of rows) visit(row);
    if (rows.length < BATCH) return;
    after = rows[rows.length - 1].rowid;
  }
}

function maskColumns(sqlite: Database.Database, table: string, masks: Record<string, Mask>): number {
  const columns = Object.keys(masks);
  let rewritten = 0;
  eachRow(sqlite, table, columns, (row) => {
    const changed = columns.flatMap((column) => {
      const value = row[column];
      if (typeof value !== "string") return [];
      const next = masks[column](value);
      return next === value ? [] : [[column, next] as const];
    });
    if (changed.length === 0) return;
    sqlite.prepare(`UPDATE ${table} SET ${changed.map(([column]) => `${column} = ?`).join(", ")} WHERE rowid = ?`)
      .run(...changed.map(([, next]) => next), row.rowid);
    rewritten++;
  });
  return rewritten;
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const isContainer = (value: unknown): value is object => !!value && typeof value === "object";

// The fields that say what a part is. A credential that spells one of them is not a credential here, and masking it
// would break the part for the page that shows it.
const PART_KEEP: ReadonlySet<string> = new Set(["type", "state", "toolCallId", "id", "outcome"]);
const MESSAGE_KEEP: ReadonlySet<string> = new Set(["id", "role", "parts"]);
const SNAPSHOT_KEEP: ReadonlySet<string> = new Set(["version", "messages", "artifacts"]);
const ARTIFACT_KEEP: ReadonlySet<string> = new Set(["key"]);

/** Masks one string value in place. Returns whether it changed. */
function maskSlot(slots: object, key: string, redact: Redactor): boolean {
  const container = slots as Record<string, unknown>;
  const value = container[key];
  if (typeof value !== "string") return false;
  const next = redact.text(value);
  if (next === value) return false;
  container[key] = next;
  return true;
}

/**
 * Masks every string value under `root` in place. It never renames a property and never reorders one, so no value is
 * lost when two names would mask alike. It keeps its own stack, so a reply nested 20 000 levels deep is walked like any
 * other, where recursion would throw and stop the start.
 */
function maskStrings(root: unknown, redact: Redactor): boolean {
  let changed = false;
  const pending: unknown[] = [root];
  while (pending.length > 0) {
    const node = pending.pop();
    if (!isContainer(node)) continue;
    for (const key of Object.keys(node)) {
      changed = maskSlot(node, key, redact) || changed;
      const child = (node as Record<string, unknown>)[key];
      if (isContainer(child)) pending.push(child);
    }
  }
  return changed;
}

/** Masks the string values under every field of `record` that is not in `keep`. */
function maskFields(record: Record<string, unknown>, keep: ReadonlySet<string>, redact: Redactor): boolean {
  let changed = false;
  for (const key of Object.keys(record)) {
    if (keep.has(key)) continue;
    changed = maskSlot(record, key, redact) || changed;
    changed = maskStrings(record[key], redact) || changed;
  }
  return changed;
}

// Saved parts keep the words of an old tool error and change only where a credential stands, like every other saved
// text. A write shows an error only when it holds no credential at all, which history cannot do without losing the error.
function maskParts(parts: unknown, redact: Redactor): boolean {
  if (!Array.isArray(parts)) return maskStrings(parts, redact);
  let changed = false;
  parts.forEach((part, index) => {
    changed = (isRecord(part) ? maskFields(part, PART_KEEP, redact) : maskSlot(parts, String(index), redact) || maskStrings(part, redact)) || changed;
  });
  return maskTextRuns(parts, redact) || changed;
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function maskSnapshot(snapshot: unknown, redact: Redactor): boolean {
  if (!isRecord(snapshot)) return maskStrings(snapshot, redact);
  let changed = maskFields(snapshot, SNAPSHOT_KEEP, redact);
  for (const message of list(snapshot.messages)) {
    if (!isRecord(message)) continue;
    changed = maskFields(message, MESSAGE_KEEP, redact) || changed;
    changed = maskParts(message.parts, redact) || changed;
  }
  for (const artifact of list(snapshot.artifacts)) if (isRecord(artifact)) changed = maskFields(artifact, ARTIFACT_KEEP, redact) || changed;
  return changed;
}

/** JSON.stringify with a stack of its own, for the same reason as `maskStrings`. */
function stringify(root: unknown): string {
  const out: string[] = [];
  const todo: (string | { value: unknown })[] = [{ value: root }];
  for (let item = todo.pop(); item !== undefined; item = todo.pop()) {
    if (typeof item === "string") {
      out.push(item);
      continue;
    }
    const { value } = item;
    if (!isContainer(value)) {
      out.push(JSON.stringify(value));
      continue;
    }
    if (Array.isArray(value)) {
      out.push("[");
      todo.push("]");
      for (let i = value.length - 1; i >= 0; i--) todo.push({ value: value[i] }, ...(i > 0 ? [","] : []));
    } else {
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record);
      out.push("{");
      todo.push("}");
      for (let i = keys.length - 1; i >= 0; i--) todo.push({ value: record[keys[i]] }, `${JSON.stringify(keys[i])}:`, ...(i > 0 ? [","] : []));
    }
  }
  return out.join("");
}

// Parts and snapshots were saved with JSON.stringify. A row that holds no credential is left as saved, and so is text
// that is not a JSON list or object, because nothing can show it.
function maskJson(mask: (root: unknown) => boolean): Mask {
  return (text) => {
    let root: unknown;
    try {
      root = JSON.parse(text);
    } catch {
      return text;
    }
    return isContainer(root) && mask(root) ? stringify(root) : text;
  };
}

// A masked memory that now says what another memory of its owner says is that memory, so it is dropped, as saving the
// same text twice keeps one. A memory whose text changed loses its embedding, so the next embed run indexes the new text.
// The dedupe text is the lowercase of the text, so a credential that the text spells in capitals is spelled exactly in it.
function maskMemories(sqlite: Database.Database, redact: Redactor): number {
  const same = sqlite.prepare("SELECT 1 FROM memories WHERE user_id = ? AND text_norm = ? AND seq <> ?");
  const drop = sqlite.prepare("DELETE FROM memories WHERE seq = ?");
  const updateText = sqlite.prepare("UPDATE memories SET text = ?, text_norm = ? WHERE seq = ?");
  const updateNorm = sqlite.prepare("UPDATE memories SET text_norm = ? WHERE seq = ?");
  const unembed = sqlite.prepare("DELETE FROM memories_vec WHERE rowid = cast(? AS integer)");
  let rewritten = 0;
  eachRow(sqlite, "memories", ["user_id", "text", "text_norm"], (row) => {
    const text = redact.text(String(row.text));
    const textChanged = text !== row.text;
    const textNorm = redact.text(textChanged ? memoryTextNorm(text) : String(row.text_norm));
    if (!textChanged && textNorm === row.text_norm) return;
    if (same.get(row.user_id, textNorm, row.rowid)) {
      drop.run(row.rowid);
    } else if (textChanged) {
      unembed.run(row.rowid);
      updateText.run(text, textNorm, row.rowid);
    } else {
      updateNorm.run(textNorm, row.rowid);
    }
    rewritten++;
  });
  return rewritten;
}

function maskHistory(sqlite: Database.Database, redact: Redactor) {
  const text: Mask = (value) => redact.text(value);
  return {
    messages: maskColumns(sqlite, "messages", { parts: maskJson((parts) => maskParts(parts, redact)), content: text, model: text }),
    chats: maskColumns(sqlite, "chats", { title: text }),
    memories: maskMemories(sqlite, redact),
    shares: maskColumns(sqlite, "shares", { title: text, snapshot: maskJson((snapshot) => maskSnapshot(snapshot, redact)) }),
    artifacts: maskColumns(sqlite, "artifacts", { code: text, derived_title: text, user_title: text }),
  };
}

const SEARCH_INDEXES = ["messages_fts", "memories_fts", "artifacts_fts"] as const;
const NOTHING_MASKED = { messages: 0, chats: 0, memories: 0, shares: 0, artifacts: 0 };

/**
 * Masks every stored credential in history saved before writes were masked: message parts, search text and model,
 * chat titles, memories, share snapshots, artifacts and their search indexes. It runs once per install with the
 * credentials stored at that moment (docs/adr/0005-mask-credentials-in-saved-history.md). It returns what it changed, or
 * null when an earlier pass has finished.
 */
export function maskSavedCredentials(db: OrbitDb) {
  const sqlite = db.$client;
  if (db.select().from(startupPasses).where(eq(startupPasses.name, PASS)).get()) return null;
  return sqlite.transaction(() => {
    const redact = everyStoredCredential(db);
    const counts = redact.hasLongSecrets ? maskHistory(sqlite, redact) : NOTHING_MASKED;
    // The triggers mark a deleted or changed term deleted, but FTS5 keeps it in its segments until a merge. A message
    // deleted before the upgrade can have left a key there with no live row to show for it, so every index is rebuilt
    // from its table, whatever the pass changed.
    for (const index of SEARCH_INDEXES) sqlite.exec(`INSERT INTO ${index}(${index}) VALUES ('rebuild')`);
    // The old text stays in free pages and the WAL. Setting SCRUB_PENDING (src/lib/db/index.ts) in this transaction
    // has scrubDroppedSecrets VACUUM and checkpoint right after, and again on every open until that finishes.
    sqlite.pragma("user_version = 1");
    db.insert(startupPasses).values({ name: PASS, finishedAt: new Date() }).run();
    return counts;
  }).immediate();
}

// Server start runs the pass after getDb has migrated, under the migration lock, so two servers starting together run
// it once. It is not called from getDb, because that would pull the chat and tool modules into every database user,
// the auth proxy included. A command that reads history without starting the server calls it first, with a `log` that
// keeps its own output clean.
export function maskSavedCredentialsAtStart(log: (message: string, counts: object) => void = console.info) {
  const db = getDb();
  withMigrationLock(() => {
    const masked = maskSavedCredentials(db);
    if (masked) log("[history] masked saved credentials", masked);
    scrubDroppedSecrets(db.$client);
  }, { dir: dataDirectory() });
}
