import { cache } from "react";
import { eq, sql } from "drizzle-orm";
import { headers } from "next/headers";
import { DEFAULT_APPEARANCE, LEGACY_ACCENTS, normalizeAccent, parseAppearance, type AcceptedAccent, type Appearance } from "./appearance";
import { getDb } from "./db";
import { userPreferences } from "./db/schema";
import { getSession, type UserId } from "./session";
import { PUBLIC_SHARE_HEADER } from "./share/public-http";

export const MEMORY_PREFERENCES = ["on", "off"] as const;
export type MemoryPreference = (typeof MEMORY_PREFERENCES)[number];
export type UserPreferences = Appearance & { memory: MemoryPreference };

function parseMemory(value: unknown): MemoryPreference {
  return value === "off" ? "off" : "on";
}

export function getPreferences(userId: UserId): UserPreferences {
  const row = getDb().select().from(userPreferences).where(eq(userPreferences.userId, userId)).get();
  return { ...parseAppearance(row), memory: parseMemory(row?.memory) };
}

type PreferencesPatch = Partial<Omit<UserPreferences, "accent">> & { accent?: AcceptedAccent };

// A save that sends no accent still rewrites a legacy stored accent in the new form, in the same statement.
const newAccentOfStored = sql.join(
  [
    sql`CASE ${userPreferences.accent}`,
    ...Object.entries(LEGACY_ACCENTS).map(([legacy, accent]) => sql`WHEN ${legacy} THEN ${accent}`),
    sql`ELSE ${userPreferences.accent} END`,
  ],
  sql` `,
);

export function savePreferences(userId: UserId, patch: PreferencesPatch): UserPreferences {
  const updatedAt = new Date();
  const accent = patch.accent === undefined ? undefined : normalizeAccent(patch.accent);
  const changes = { ...patch, accent: accent ?? newAccentOfStored, updatedAt };
  const row = getDb()
    .insert(userPreferences)
    .values({ userId, ...DEFAULT_APPEARANCE, ...patch, accent: accent ?? DEFAULT_APPEARANCE.accent, updatedAt })
    .onConflictDoUpdate({ target: userPreferences.userId, set: changes })
    .returning()
    .get();
  return { ...parseAppearance(row), memory: parseMemory(row.memory) };
}

export function getMemoryEnabled(userId: UserId): boolean {
  const row = getDb().select({ memory: userPreferences.memory }).from(userPreferences).where(eq(userPreferences.userId, userId)).get();
  return parseMemory(row?.memory) === "on";
}

export const appearanceForRequest = cache(async (): Promise<Appearance> => {
  if ((await headers()).get(PUBLIC_SHARE_HEADER) === "1") return DEFAULT_APPEARANCE;
  const session = await getSession();
  return session ? parseAppearance(getPreferences(session.user.id)) : DEFAULT_APPEARANCE;
});
