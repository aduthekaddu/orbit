// Orbit's file limits and the shapes the browser and the server share. A MiB is 1,048,576 bytes.
export const MIB = 1_048_576;

export const FILE_KINDS = ["image", "pdf", "text"] as const;
export type FileKind = (typeof FILE_KINDS)[number];

export const FILE_LIMITS = {
  bytes: { image: 5 * MIB, pdf: 10 * MIB, text: 1 * MIB } satisfies Record<FileKind, number>,
  /** The largest single upload of any kind. A declared length above it is refused before any byte is read. */
  maxUploadBytes: 10 * MIB,
  filesPerMessage: 5,
  binaryBytesPerMessage: 16 * MIB,
  modelTextPerFile: 100_000,
  modelTextTotal: 200_000,
  modelBinaryBytes: 16 * MIB,
  nameChars: 255,
  /** The longest `name` query an upload accepts before sanitizing. */
  rawNameChars: 1024,
  listPage: 100,
  pendingTtlMs: 24 * 60 * 60 * 1000,
  uploadsPerOwner: 3,
  stallMs: 5 * 60 * 1000,
  defaultQuotaMiB: 1024,
} as const;

export const TEXT_EXTENSIONS = new Set([
  "txt", "md", "csv", "tsv", "json", "yaml", "yml", "xml", "html", "css", "js", "jsx", "ts", "tsx", "py", "go", "rs",
  "java", "c", "h", "cpp", "rb", "sh", "sql", "toml", "ini", "log", "svg",
]);

export const BINARY_EXTENSIONS = new Map<string, Exclude<FileKind, "text">>([
  ["png", "image"], ["jpg", "image"], ["jpeg", "image"], ["gif", "image"], ["webp", "image"], ["pdf", "pdf"],
]);

export const ATTACH_ACCEPT = [
  "image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf",
  ...[...BINARY_EXTENSIONS.keys(), ...TEXT_EXTENSIONS].map((extension) => `.${extension}`),
].join(",");

/** What `POST /api/files` answers. Orbit's attachment adapter keeps it on the composer chip. */
export type FileReceipt = {
  id: string;
  name: string;
  kind: FileKind;
  mediaType: string;
  size: number;
  textChars: number | null;
};

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
export const FILE_ID = new RegExp(`^${UUID}$`);
const FILE_URL = new RegExp(`^/api/files/(${UUID})$`);

export function fileUrl(id: string) {
  return `/api/files/${id}`;
}

/** The file id in a canonical `/api/files/<uuid>` reference, or null for anything else. */
export function fileIdFromUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  return FILE_URL.exec(url)?.[1] ?? null;
}

/** The saved user part for an upload. Names and types are display copies of the receipt. */
export type FileRefPart = { type: "file"; url: string; mediaType: string; filename: string };

export function fileRefPart(receipt: Pick<FileReceipt, "id" | "name" | "mediaType">): FileRefPart {
  return { type: "file", url: fileUrl(receipt.id), mediaType: receipt.mediaType, filename: receipt.name };
}

/** How much of each text file in one prompt fits the model allowance, in attachment order. */
export function textAllowance(chars: readonly (number | null)[]): number[] {
  let left: number = FILE_LIMITS.modelTextTotal;
  return chars.map((total) => {
    if (total === null) return 0;
    const included = Math.min(total, FILE_LIMITS.modelTextPerFile, left);
    left -= included;
    return included;
  });
}

/** Why Orbit left a file out of a reply's input. The reply's `data-file-context` part records it. */
export const OMIT_REASONS = ["deleted", "missing", "unsupported", "unknown-support", "budget", "invalid", "too-large", "unavailable"] as const;
export type OmitReason = (typeof OMIT_REASONS)[number];

export type FileOutcome = {
  id: string | null;
  name: string;
  kind: FileKind | null;
  /** Characters of a text file the model got, and the file's full length. */
  includedChars?: number;
  totalChars?: number;
} & ({ status: "included" } | { status: "omitted"; reason: OmitReason });

/** The private `data-file-context` part of a reply: what Orbit supplied from the files on the branch. */
export type FileContext = {
  current: FileOutcome[];
  earlier: { included: number; partial: number; omitted: number; budgetPartial?: number };
};

export const FILE_CONTEXT_PART = "data-file-context";
