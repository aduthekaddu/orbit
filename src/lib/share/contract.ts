import type { Spec } from "@json-render/core";
import { NOTE_PATH } from "../genui/note";
import { z } from "zod";

export const SHARE_EXPIRIES = ["never", "1d", "7d", "30d"] as const;
export const SHARE_HASH_PATTERN = /^[a-f0-9]{64}$/;
export const SHARE_LINK_CHANGED = "The link changed. Check it and try again.";
export const shareRevisionTag = (revision: number) => `"${revision}"`;

/** A shared widget's only rules name the Button notes that show an element. */
const noteEquals = z.strictObject({ $state: z.literal(NOTE_PATH), eq: z.string() });
const shownWhenSchema = z.union([noteEquals, z.strictObject({ $or: z.array(noteEquals).min(2) })]);

const widgetSpecSchema = z.strictObject({
  root: z.string(),
  elements: z.record(z.string(), z.strictObject({
    type: z.string(),
    props: z.record(z.string(), z.unknown()),
    children: z.array(z.string()).optional(),
    visible: shownWhenSchema.optional(),
  })),
}) satisfies z.ZodType<Spec>;

export const sharePartSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text"), text: z.string() }),
  z.strictObject({ type: z.literal("widget"), spec: widgetSpecSchema }),
  z.strictObject({
    type: z.literal("tool"),
    label: z.string(),
    outcome: z.enum(["succeeded", "failed", "cancelled"]),
  }),
  z.strictObject({ type: z.literal("file") }),
]);

export const shareMessageSchema = z.strictObject({
  id: z.string(),
  role: z.enum(["user", "assistant"]),
  parts: z.array(sharePartSchema),
});

export const shareSnapshotSchema = z.strictObject({
  version: z.literal(1),
  title: z.string(),
  messages: z.array(shareMessageSchema),
  artifacts: z.array(z.strictObject({ key: z.string(), title: z.string() })),
});

const utcMilliseconds = z.iso.datetime({ precision: 3 });
export const shareExpirySchema = z.enum(SHARE_EXPIRIES);
export const leftOutSchema = z.strictObject({
  files: z.int().nonnegative(),
  reasoning: z.int().nonnegative(),
  toolDetails: z.int().nonnegative(),
});
export const publicShareSchema = z.strictObject({ snapshot: shareSnapshotSchema, updatedAt: utcMilliseconds });
const shareDetailsSchema = z.strictObject({
  chatId: z.string(),
  title: z.string(),
  url: z.url(),
  updatedAt: utcMilliseconds,
  expiresAt: utcMilliseconds.nullable(),
  expiry: shareExpirySchema,
});
const shareRevisionSchema = z.int().nonnegative();
const snapshotHashSchema = z.string().length(64).regex(SHARE_HASH_PATTERN);
export const sharePreviewSchema = z.strictObject({
  snapshot: shareSnapshotSchema,
  leftOut: leftOutSchema,
  previewHash: snapshotHashSchema,
});
/** One chat's link as its owner manages it. `snapshotHash` hashes the published bytes, so it equals a preview's hash exactly when the link shows that preview. */
const chatShareSchema = shareDetailsSchema.extend({ snapshotHash: snapshotHashSchema });
export const chatShareResponseSchema = z.strictObject({ revision: shareRevisionSchema, share: chatShareSchema.nullable() });
export const shareResponseSchema = chatShareResponseSchema.extend({ share: chatShareSchema });
const shareSummarySchema = shareDetailsSchema.extend({ revision: shareRevisionSchema });
export const shareListSchema = z.strictObject({ shares: z.array(shareSummarySchema) });

export type SharePart = z.infer<typeof sharePartSchema>;
export type ShareMessage = z.infer<typeof shareMessageSchema>;
export type ShareSnapshot = z.infer<typeof shareSnapshotSchema>;
export type ShareExpiry = z.infer<typeof shareExpirySchema>;
export type LeftOut = z.infer<typeof leftOutSchema>;
export type PublicShare = z.infer<typeof publicShareSchema>;
export type ShareSummary = z.infer<typeof shareSummarySchema>;
export type ShareList = z.infer<typeof shareListSchema>;
export type ChatShare = z.infer<typeof chatShareSchema>;
export type ChatShareState = z.infer<typeof chatShareResponseSchema>;
export type PublishedShare = z.infer<typeof shareResponseSchema>;
export type SharePreview = z.infer<typeof sharePreviewSchema>;
