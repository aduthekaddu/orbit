import type { LeftOut, ShareExpiry, ShareSummary } from "@/lib/share/contract";

export const EXPIRY_LABEL: Record<ShareExpiry, string> = { never: "Never", "1d": "1 day", "7d": "7 days", "30d": "30 days" };

/** The server stops serving a link once `now` reaches `expiresAt`, so the owner's views treat that instant as expired. */
export function isExpired(share: Pick<ShareSummary, "expiresAt">, now: number): boolean {
  return share.expiresAt !== null && Date.parse(share.expiresAt) <= now;
}

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

export function shareDate(iso: string): string {
  return dateFormat.format(new Date(iso));
}

const LEFT_OUT: readonly [keyof LeftOut, string, string][] = [
  ["files", "file", "files"],
  ["reasoning", "reasoning step", "reasoning steps"],
  ["toolDetails", "tool detail", "tool details"],
];

/** What the preview leaves out, counting only what is there, such as `Not shared: 1 file, 2 tool details`. */
export function leftOutLine(leftOut: LeftOut): string | null {
  const counts = LEFT_OUT.filter(([key]) => leftOut[key] > 0).map(([key, one, many]) => `${leftOut[key]} ${leftOut[key] === 1 ? one : many}`);
  return counts.length > 0 ? `Not shared: ${counts.join(", ")}` : null;
}
