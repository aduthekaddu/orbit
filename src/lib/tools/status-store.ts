import { getDb } from "../db";
import { toolStatus } from "../db/schema";
import type { UserId } from "../policy";
import type { TestableToolId } from "./metadata";

export const MEMORY_UNAVAILABLE = "Memory storage is unavailable.";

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

/** Store only a fixed or sanitized error. A null error records success. */
export function writeToolStatus(userId: UserId, toolId: TestableToolId, error: string | null) {
  if (toolId === "memory") pendingMemoryChecks.delete(userId);
  const now = new Date();
  const values = error === null
    ? { lastOkAt: now, lastFailedAt: null, lastError: null }
    : { lastFailedAt: now, lastError: error };
  getDb().insert(toolStatus).values({ userId, toolId, ...values })
    .onConflictDoUpdate({ target: [toolStatus.userId, toolStatus.toolId], set: values }).run();
}
