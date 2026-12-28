import { utf8ByteLength } from "@/lib/utf8-length";

export const MAX_SORT_ROWS = 1_000;
export const MAX_SORT_COLUMNS = 50;
export const MAX_EXPAND_ROWS = 500;
export const MAX_EXPAND_COLUMNS = 40;
export const MAX_CSV_BYTES = 5_242_880;

export type SortKey =
  | { readonly kind: "empty" }
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "text"; readonly value: string };

export type RefusalReason = "rows" | "columns";

export type SortCapability =
  | { readonly kind: "allowed" }
  | { readonly kind: "inactive" }
  | { readonly kind: "refused"; readonly reason: RefusalReason };

export type ExpandCapability =
  | { readonly kind: "allowed" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "refused"; readonly reason: RefusalReason };

export type TableCapabilities = {
  readonly sort: SortCapability;
  readonly expand: ExpandCapability;
  readonly copyCsv: boolean;
  readonly downloadCsv: boolean;
};

export type TableSortState =
  | { readonly kind: "unsorted" }
  | { readonly kind: "sorted"; readonly column: number; readonly direction: "ascending" | "descending" };

export type TableDialogState =
  | { readonly kind: "closed" }
  | { readonly kind: "open" };

export type CopyCsvState =
  | { readonly kind: "idle" }
  | { readonly kind: "copied" }
  | { readonly kind: "failed" };

export type DownloadCsvState =
  | { readonly kind: "idle" }
  | { readonly kind: "downloaded" }
  | { readonly kind: "failed" };

export type CsvResult =
  | { readonly ok: true; readonly text: string; readonly bytes: number }
  | { readonly ok: false; readonly reason: "too-large" | "formula" };

export type TableHostValue = {
  readonly shared: boolean;
  readonly streaming: boolean;
};

const TABLE_NUMBER = /^(?:[+-]?[$€£¥]?|[$€£¥][+-])(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/;
const MAX_SLUG = 60;

export function parseTableNumber(text: string): number | null {
  const normalized = text.trim().replace(/\u2212/g, "-");
  if (!TABLE_NUMBER.test(normalized)) return null;
  const value = Number(normalized.replace(/[$€£¥,%]/g, ""));
  if (!Number.isFinite(value)) return null;
  return value === 0 ? 0 : value;
}

export function isNumericText(text: string): boolean {
  return parseTableNumber(text) !== null;
}

export function isFormulaLike(text: string): boolean {
  const trimmed = text.replace(/^[ \t\r]+/, "");
  if (!trimmed) return false;
  const first = trimmed[0];
  if (first === "=" || first === "@") return true;
  if (first === "+" || first === "-") {
    if (trimmed.trim() === "-") return false;
    return parseTableNumber(trimmed) === null;
  }
  return false;
}

export function sortKeyOf(text: string): SortKey {
  const trimmed = text.trim();
  if (!trimmed) return { kind: "empty" };
  const numeric = parseTableNumber(trimmed);
  if (numeric !== null) return { kind: "number", value: numeric };
  return { kind: "text", value: trimmed };
}

export function nextSortState(current: TableSortState, column: number): TableSortState {
  if (current.kind === "unsorted" || current.column !== column) {
    return { kind: "sorted", column, direction: "ascending" };
  }
  if (current.direction === "ascending") {
    return { kind: "sorted", column, direction: "descending" };
  }
  return { kind: "unsorted" };
}

function compareSortKeys(a: SortKey, b: SortKey, direction: 1 | -1): number {
  if (a.kind === "empty" && b.kind === "empty") return 0;
  if (a.kind === "empty") return 1;
  if (b.kind === "empty") return -1;
  if (a.kind === "number" && b.kind === "number") return (a.value - b.value) * direction;
  if (a.kind === "number") return -1 * direction;
  if (b.kind === "number") return 1 * direction;
  return a.value.localeCompare(b.value, "en", { numeric: true, sensitivity: "base" }) * direction;
}

export function sortRows(keys: readonly (readonly SortKey[])[], sort: TableSortState): number[] {
  const indices = Array.from({ length: keys.length }, (_, index) => index);
  if (sort.kind === "unsorted" || keys.length < 2) return indices;
  const column = sort.column;
  if (column < 0 || column >= (keys[0]?.length ?? 0)) return indices;
  const direction: 1 | -1 = sort.direction === "ascending" ? 1 : -1;
  return indices.sort((a, b) => {
    const keyA = keys[a]?.[column] ?? { kind: "empty" };
    const keyB = keys[b]?.[column] ?? { kind: "empty" };
    return compareSortKeys(keyA, keyB, direction) || a - b;
  });
}

export function evaluateTableCapabilities({
  rowCount,
  columnCount,
  streaming,
  inDialog,
  shared,
}: {
  rowCount: number;
  columnCount: number;
  streaming: boolean;
  inDialog: boolean;
  shared: boolean;
}): TableCapabilities {
  if (streaming || columnCount === 0) {
    return {
      sort: { kind: "inactive" },
      expand: { kind: "unavailable" },
      copyCsv: false,
      downloadCsv: false,
    };
  }
  const sort: SortCapability =
    rowCount > MAX_SORT_ROWS
      ? { kind: "refused", reason: "rows" }
      : columnCount > MAX_SORT_COLUMNS
        ? { kind: "refused", reason: "columns" }
        : rowCount < 2
          ? { kind: "inactive" }
          : { kind: "allowed" };
  const expand: ExpandCapability = inDialog
    ? { kind: "unavailable" }
    : rowCount > MAX_EXPAND_ROWS
      ? { kind: "refused", reason: "rows" }
      : columnCount > MAX_EXPAND_COLUMNS
        ? { kind: "refused", reason: "columns" }
        : { kind: "allowed" };
  return {
    sort,
    expand,
    copyCsv: true,
    downloadCsv: !shared,
  };
}

function escapeCsvField(text: string): string {
  if (!/[,"\r\n]/.test(text)) return text;
  return `"${text.replace(/"/g, '""')}"`;
}

export function serializeTableCsv(
  labels: readonly string[],
  texts: readonly (readonly string[])[],
  order: readonly number[],
): CsvResult {
  const pieces: string[] = [];
  let bytes = 0;

  const pushRow = (cells: readonly string[], columnCount: number, isFirstRow: boolean): CsvResult | null => {
    if (!isFirstRow) {
      bytes += 2;
      if (bytes > MAX_CSV_BYTES) return { ok: false, reason: "too-large" };
      pieces.push("\r\n");
    }
    for (let col = 0; col < columnCount; col += 1) {
      const raw = cells[col] ?? "";
      if (isFormulaLike(raw)) return { ok: false, reason: "formula" };
      if (col > 0) {
        bytes += 1;
        if (bytes > MAX_CSV_BYTES) return { ok: false, reason: "too-large" };
        pieces.push(",");
      }
      if (raw.length > MAX_CSV_BYTES - bytes) return { ok: false, reason: "too-large" };
      const escaped = escapeCsvField(raw);
      const remaining = MAX_CSV_BYTES - bytes;
      const fieldBytes = utf8ByteLength(escaped, remaining);
      if (fieldBytes > remaining) return { ok: false, reason: "too-large" };
      bytes += fieldBytes;
      pieces.push(escaped);
    }
    return null;
  };

  const columnCount = labels.length;
  const headerFailure = pushRow(labels, columnCount, true);
  if (headerFailure) return headerFailure;

  for (let i = 0; i < order.length; i += 1) {
    const row = texts[order[i]] ?? [];
    const failure = pushRow(row, columnCount, false);
    if (failure) return failure;
  }

  return { ok: true, text: pieces.join(""), bytes };
}

export function csvFileName(caption?: string | null): string {
  const slug = (caption ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  const bounded = Array.from(slug).slice(0, MAX_SLUG).join("").replace(/-+$/, "");
  return `${bounded || "table"}.csv`;
}
