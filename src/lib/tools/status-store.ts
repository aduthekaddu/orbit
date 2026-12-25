import { and, eq } from "drizzle-orm";
import { getDb } from "../db";
import { toolStatus } from "../db/schema";
import type { UserId } from "../policy";
import type { TestableToolId, ToolId } from "./metadata";

export const MEMORY_UNAVAILABLE = "Memory storage is unavailable.";

// Test and chat can load separate copies of this module. A Memory call recorded while Test waits for Ollama
// supersedes the storage check, even when both calls share a timestamp.
export type MemoryCheckResult = { state: "current" | "recorded" } | { state: "unrecorded-failure"; failedAt: Date };
type MemoryCheck = { result: MemoryCheckResult };
const globalStatus = globalThis as typeof globalThis & { __orbitMemoryChecks?: Map<UserId, MemoryCheck> };
const pendingMemoryChecks = globalStatus.__orbitMemoryChecks ??= new Map<UserId, MemoryCheck>();

export function beginMemoryCheck(userId: UserId) {
  const check: MemoryCheck = { result: { state: "current" } };
  pendingMemoryChecks.set(userId, check);
  return (): MemoryCheckResult => {
    if (pendingMemoryChecks.get(userId) !== check) return { state: "recorded" };
    pendingMemoryChecks.delete(userId);
    return check.result;
  };
}

export function storedStatus(userId: UserId, id: ToolId) {
  return getDb().select().from(toolStatus).where(and(eq(toolStatus.userId, userId), eq(toolStatus.toolId, id))).get();
}

/** Store only a fixed or sanitized error. A null error records success. */
export function writeToolStatus(userId: UserId, toolId: TestableToolId, error: string | null) {
  const now = new Date();
  // If SQLite rejects the status too, Test must still report the newer storage failure.
  const pending = toolId === "memory" && pendingMemoryChecks.get(userId);
  if (pending && error !== null) pending.result = { state: "unrecorded-failure", failedAt: now };
  const values = error === null
    ? { lastOkAt: now, lastFailedAt: null, lastError: null }
    : { lastFailedAt: now, lastError: error };
  getDb().insert(toolStatus).values({ userId, toolId, ...values })
    .onConflictDoUpdate({ target: [toolStatus.userId, toolStatus.toolId], set: values }).run();
  if (pending) pending.result = { state: "recorded" };
}
