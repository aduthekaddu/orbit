import { SHARE_EXPIRIES, type ShareExpiry } from "./contract";

const DAY = 86_400_000;
const days = { "1d": 1, "7d": 7, "30d": 30 } satisfies Record<Exclude<ShareExpiry, "never">, number>;

export function shareExpiresAt(expiry: ShareExpiry, publishedAt: Date): Date | null {
  return expiry === "never" ? null : new Date(publishedAt.getTime() + days[expiry] * DAY);
}

export function shareExpiryFor(expiresAt: Date | null, publishedAt: Date): ShareExpiry {
  if (expiresAt === null) return "never";
  const duration = expiresAt.getTime() - publishedAt.getTime();
  return SHARE_EXPIRIES.find((expiry) => expiry !== "never" && days[expiry] * DAY === duration) ?? "never";
}
