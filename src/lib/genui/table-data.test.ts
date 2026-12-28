import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_CSV_BYTES,
  MAX_EXPAND_COLUMNS,
  MAX_EXPAND_ROWS,
  MAX_SORT_COLUMNS,
  MAX_SORT_ROWS,
  csvFileName,
  evaluateTableCapabilities,
  isFormulaLike,
  isNumericText,
  nextSortState,
  parseTableNumber,
  serializeTableCsv,
  sortKeyOf,
  sortRows,
  type TableSortState,
} from "./table-data";

test("parseTableNumber accepts formatted numbers and rejects invalid groupings, dates, versions, and IDs", () => {
  assert.equal(parseTableNumber("−$450"), -450);
  assert.equal(parseTableNumber("-$450"), -450);
  assert.equal(parseTableNumber("$-450"), -450);
  assert.equal(parseTableNumber("$900"), 900);
  assert.equal(parseTableNumber("$1,250"), 1250);
  assert.equal(parseTableNumber("12.5%"), 12.5);
  assert.equal(parseTableNumber("4%"), 4);
  assert.equal(parseTableNumber("+12%"), 12);
  assert.equal(parseTableNumber(" €1,000,000.25 "), 1000000.25);
  assert.equal(parseTableNumber("£0"), 0);
  assert.equal(parseTableNumber("¥500"), 500);
  assert.equal(parseTableNumber("0.75"), 0.75);

  for (const bad of ["", "   ", "-", "—", "$", "1,25", "12,34", "1,2345", "1,234,56", "2026-10-01", "1.2.3", "#42", "10-20", "NaN", "Infinity", "$1,250 USD"]) {
    assert.equal(parseTableNumber(bad), null, `expected null for ${JSON.stringify(bad)}`);
    assert.equal(isNumericText(bad), false, `expected isNumericText false for ${JSON.stringify(bad)}`);
  }
  assert.equal(isNumericText("−$450"), true);
});

test("nextSortState cycles unsorted -> ascending -> descending -> unsorted and resets on a new column", () => {
  let state: TableSortState = { kind: "unsorted" };
  state = nextSortState(state, 2);
  assert.deepEqual(state, { kind: "sorted", column: 2, direction: "ascending" });
  state = nextSortState(state, 2);
  assert.deepEqual(state, { kind: "sorted", column: 2, direction: "descending" });
  state = nextSortState(state, 2);
  assert.deepEqual(state, { kind: "unsorted" });

  state = nextSortState({ kind: "sorted", column: 1, direction: "descending" }, 3);
  assert.deepEqual(state, { kind: "sorted", column: 3, direction: "ascending" });
});

test("sortRows sorts numbers numerically, keeps empty cells last in both directions, and preserves tie order", () => {
  const values = [["$1,250"], [""], ["−$450"], ["Alpha"], ["$900"], ["  "], ["$900"], ["beta"]];
  const keys = values.map((row) => row.map(sortKeyOf));

  assert.deepEqual(sortRows(keys, { kind: "unsorted" }), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(sortRows(keys, { kind: "sorted", column: 0, direction: "ascending" }), [2, 4, 6, 0, 3, 7, 1, 5]);
  assert.deepEqual(sortRows(keys, { kind: "sorted", column: 0, direction: "descending" }), [7, 3, 0, 4, 6, 2, 1, 5]);
  assert.deepEqual(sortRows(keys, { kind: "sorted", column: 5, direction: "ascending" }), [0, 1, 2, 3, 4, 5, 6, 7]);
});

test("evaluateTableCapabilities enforces streaming, row/column limits, inDialog, and shared rules", () => {
  assert.deepEqual(evaluateTableCapabilities({ rowCount: 10, columnCount: 4, streaming: true, inDialog: false, shared: false }), {
    sort: { kind: "inactive" },
    expand: { kind: "unavailable" },
    copyCsv: false,
    downloadCsv: false,
  });
  assert.deepEqual(evaluateTableCapabilities({ rowCount: 1, columnCount: 4, streaming: false, inDialog: false, shared: false }), {
    sort: { kind: "inactive" },
    expand: { kind: "allowed" },
    copyCsv: true,
    downloadCsv: true,
  });
  assert.deepEqual(evaluateTableCapabilities({ rowCount: 10, columnCount: 4, streaming: false, inDialog: true, shared: true }), {
    sort: { kind: "allowed" },
    expand: { kind: "unavailable" },
    copyCsv: true,
    downloadCsv: false,
  });
  assert.deepEqual(evaluateTableCapabilities({ rowCount: MAX_EXPAND_ROWS + 1, columnCount: 4, streaming: false, inDialog: false, shared: false }), {
    sort: { kind: "allowed" },
    expand: { kind: "refused", reason: "rows" },
    copyCsv: true,
    downloadCsv: true,
  });
  assert.deepEqual(evaluateTableCapabilities({ rowCount: MAX_SORT_ROWS + 1, columnCount: MAX_SORT_COLUMNS + 1, streaming: false, inDialog: false, shared: false }), {
    sort: { kind: "refused", reason: "rows" },
    expand: { kind: "refused", reason: "rows" },
    copyCsv: true,
    downloadCsv: true,
  });
  assert.deepEqual(evaluateTableCapabilities({ rowCount: 3, columnCount: MAX_EXPAND_COLUMNS + 1, streaming: false, inDialog: false, shared: false }), {
    sort: { kind: "allowed" },
    expand: { kind: "refused", reason: "columns" },
    copyCsv: true,
    downloadCsv: true,
  });
  assert.deepEqual(evaluateTableCapabilities({ rowCount: 3, columnCount: MAX_SORT_COLUMNS + 1, streaming: false, inDialog: false, shared: false }), {
    sort: { kind: "refused", reason: "columns" },
    expand: { kind: "refused", reason: "columns" },
    copyCsv: true,
    downloadCsv: true,
  });
});

test("serializeTableCsv formats RFC 4180 CSV in the requested row order and reports exact UTF-8 byte length", () => {
  const result = serializeTableCsv(
    ["Task", "Region", "Notes", "Q1"],
    [
      ["Launch", "North, East", 'Review "v2"', "−$450"],
      ["Audit", "EU\nWest", "Line\rbreak", "+12%"],
      ["Bare", "US", "-", "—"],
    ],
    [1, 0, 2],
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const expected = [
    "Task,Region,Notes,Q1",
    'Audit,"EU\nWest","Line\rbreak",+12%',
    'Launch,"North, East","Review ""v2""",−$450',
    "Bare,US,-,—",
  ].join("\r\n");
  assert.equal(result.text, expected);
  assert.equal(result.bytes, Buffer.byteLength(expected, "utf8"));
});

test("serializeTableCsv refuses a single oversized field without calling TextEncoder or joining output", () => {
  const originalEncoder = globalThis.TextEncoder;
  const originalJoin = Array.prototype.join;
  let joinedLarge = false;
  globalThis.TextEncoder = class {
    encode(): never {
      throw new Error("TextEncoder must not be used");
    }
  } as unknown as typeof TextEncoder;
  Array.prototype.join = function (separator?: string) {
    if (this.length > 0 && typeof this[0] === "string" && this[0].length > 1000) joinedLarge = true;
    return originalJoin.call(this, separator);
  };
  try {
    const hugeCell = "a".repeat(MAX_CSV_BYTES + 1024);
    const result = serializeTableCsv(["Col"], [[hugeCell]], [0]);
    assert.deepEqual(result, { ok: false, reason: "too-large" });
    assert.equal(joinedLarge, false);
  } finally {
    globalThis.TextEncoder = originalEncoder;
    Array.prototype.join = originalJoin;
  }
});

test("serializeTableCsv stops reading rows as soon as running UTF-8 bytes pass MAX_CSV_BYTES", () => {
  const rowPayload = "x".repeat(65_536);
  const rawRows = Array.from({ length: 200 }, () => [rowPayload]);
  let reads = 0;
  const proxy = new Proxy(rawRows, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && /^\d+$/.test(prop)) reads += 1;
      return Reflect.get(target, prop, receiver);
    },
  });
  const order = Array.from({ length: rawRows.length }, (_, i) => i);
  const result = serializeTableCsv(["Payload"], proxy, order);
  assert.deepEqual(result, { ok: false, reason: "too-large" });
  assert.ok(reads > 0 && reads < rawRows.length, `expected early stop before ${rawRows.length} rows, read ${reads}`);
});

test("serializeTableCsv refuses formula-like text in cells and headers while keeping signed numbers and bare dashes", () => {
  for (const formula of ["=1+1", "@SUM(A1)", "+cmd|' /c calc'!A0", "-1+1", "\t=1", " =SUM(A1)", "\r@x"]) {
    assert.equal(isFormulaLike(formula), true, `expected formula for ${JSON.stringify(formula)}`);
    assert.deepEqual(serializeTableCsv(["Col"], [[formula]], [0]), { ok: false, reason: "formula" }, `cell ${JSON.stringify(formula)}`);
    assert.deepEqual(serializeTableCsv([formula], [["ok"]], [0]), { ok: false, reason: "formula" }, `header ${JSON.stringify(formula)}`);
  }
  for (const safe of ["-450", "+12%", "−$450", "$-450", "-", "—", "a=b", "email@example.test"]) {
    assert.equal(isFormulaLike(safe), false, `expected safe for ${JSON.stringify(safe)}`);
    const csv = serializeTableCsv(["Col"], [[safe]], [0]);
    assert.equal(csv.ok, true, `expected ok for ${JSON.stringify(safe)}`);
    if (csv.ok) assert.equal(csv.text, `Col\r\n${safe}`);
  }
});

test("csvFileName sanitizes captions into bounded slugs and falls back to table.csv", () => {
  assert.equal(csvFileName("Quarterly Budget: Q1/Q2!"), "quarterly-budget-q1-q2.csv");
  assert.equal(csvFileName(null), "table.csv");
  assert.equal(csvFileName("   "), "table.csv");
  assert.equal(csvFileName("!!!"), "table.csv");
  const longName = csvFileName("word ".repeat(30));
  assert.ok(longName.endsWith(".csv"));
  assert.ok(longName.length <= 64);
  assert.ok(!longName.endsWith("-.csv"));
});
