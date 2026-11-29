import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import { resolveAuthBaseUrl } from "../auth-origins";
import { getDb } from "../db";
import { shares } from "../db/schema";
import { getChatForUser } from "../messages";
import type { UserId } from "../policy";
import { shareSnapshotSchema, type ChatShare, type PublicShare, type ShareExpiry, type ShareSummary } from "./contract";
import { shareExpiresAt, shareExpiryFor } from "./expiry";
import { isShareToken } from "./public-http";
import { snapshotForShare } from "./snapshot";

type ChatOwner = { userId: UserId; chatId: string };
type ShareBranch = ChatOwner & { leafId: string };
type PublishRequest = ShareBranch & { expiry: ShareExpiry; previewHash: string };

const summaryFields = {
  chatId: shares.chatId,
  title: shares.title,
  token: shares.token,
  updatedAt: shares.updatedAt,
  expiresAt: shares.expiresAt,
};
type SummaryRow = Pick<typeof shares.$inferSelect, keyof typeof summaryFields>;

function toSummary(row: SummaryRow): ShareSummary {
  const baseUrl = resolveAuthBaseUrl({ ORBIT_PUBLIC_URL: process.env.ORBIT_PUBLIC_URL, BETTER_AUTH_URL: process.env.BETTER_AUTH_URL });
  return {
    chatId: row.chatId,
    title: row.title,
    url: new URL(`/s/${row.token}`, baseUrl).href,
    updatedAt: row.updatedAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
    expiry: shareExpiryFor(row.expiresAt, row.updatedAt),
  };
}

function ownedShare({ userId, chatId }: ChatOwner) {
  return and(eq(shares.userId, userId), eq(shares.chatId, chatId));
}

export function previewShare(input: ShareBranch) {
  return getDb().transaction(() => {
    const candidate = snapshotForShare(input);
    if (candidate.kind !== "ready") return candidate;
    const { snapshot, leftOut, previewHash } = candidate;
    return { kind: "preview", preview: { snapshot, leftOut, previewHash } } as const;
  });
}

/** The chat's link with the hash of the bytes it serves, or null before the first publish and after a revoke. */
export function chatShare(input: ChatOwner): { kind: "found"; share: ChatShare | null } | { kind: "not-found" } {
  return getDb().transaction(() => {
    if (!getChatForUser(input.chatId, input.userId)) return { kind: "not-found" };
    const row = getDb().select({ ...summaryFields, snapshot: shares.snapshot }).from(shares).where(ownedShare(input)).get();
    const share = row ? { ...toSummary(row), snapshotHash: createHash("sha256").update(row.snapshot).digest("hex") } : null;
    return { kind: "found", share };
  });
}

export function publishShare(input: PublishRequest) {
  return getDb().transaction((tx) => {
    const candidate = snapshotForShare(input);
    if (candidate.kind !== "ready") return candidate;
    if (candidate.previewHash !== input.previewHash) {
      const { snapshot, leftOut, previewHash } = candidate;
      return { kind: "changed", preview: { snapshot, leftOut, previewHash } } as const;
    }

    const { userId, chatId, expiry } = input;
    const updatedAt = new Date();
    const published = {
      title: candidate.snapshot.title,
      snapshot: candidate.bytes,
      updatedAt,
      expiresAt: shareExpiresAt(expiry, updatedAt),
    };
    const row = tx.insert(shares).values({
      ...published, userId, chatId, id: randomUUID(), token: randomBytes(32).toString("base64url"), createdAt: updatedAt,
    }).onConflictDoUpdate({
      target: shares.chatId,
      set: published,
      setWhere: eq(shares.userId, userId),
    }).returning(summaryFields).get();
    return row ? { kind: "published", share: { ...toSummary(row), snapshotHash: candidate.previewHash } } as const : { kind: "not-found" } as const;
  }, { behavior: "immediate" });
}

export function revokeShare(input: ChatOwner): boolean {
  return getDb().transaction((tx) => {
    if (!getChatForUser(input.chatId, input.userId)) return false;
    tx.delete(shares).where(ownedShare(input)).run();
    return true;
  }, { behavior: "immediate" });
}

export function listShares(userId: UserId): ShareSummary[] {
  return getDb().select(summaryFields).from(shares).where(eq(shares.userId, userId))
    .orderBy(desc(shares.updatedAt), asc(shares.chatId)).all().map(toSummary);
}

export function shareByToken(token: string, now: number): PublicShare | null {
  if (!isShareToken(token)) return null;
  const row = getDb().select({
    snapshot: shares.snapshot, updatedAt: shares.updatedAt, expiresAt: shares.expiresAt,
  }).from(shares).where(eq(shares.token, token)).get();
  if (!row || (row.expiresAt !== null && now >= row.expiresAt.getTime())) return null;

  try {
    const parsed = shareSnapshotSchema.safeParse(JSON.parse(row.snapshot));
    return parsed.success ? { snapshot: parsed.data, updatedAt: row.updatedAt.toISOString() } : null;
  } catch {
    return null;
  }
}
