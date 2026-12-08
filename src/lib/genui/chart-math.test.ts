import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { scaleLinear } from "d3-scale";
import { barDomain, changeReadout, distinctTicks, formatShort, formatValue, lineDomain, spreadLabels } from "./chart-math";

const usd = { kind: "currency", currency: "USD" } as const;
const finite = ([low, high]: [number, number]) => Number.isFinite(low) && Number.isFinite(high) && high > low;

test("money reads as the prototype prints it, with a true minus sign", () => {
  assert.equal(formatValue(usd, 174_494), "$174,494");
  assert.equal(formatValue({ ...usd, compact: true }, 174_494), "$174.5K");
  assert.equal(formatValue(usd, -37_000), "−$37,000");
  assert.equal(formatShort(usd, 174_494), "$174K");
  assert.equal(formatShort(usd, 0), "$0");
});

test("a currency code is read, not ignored: euros print as euros", () => {
  assert.equal(formatValue({ kind: "currency", currency: "EUR" }, 174_494), "€174,494");
  assert.equal(formatValue({ kind: "currency", currency: "EUR" }, -5), "−€5");
});

test("percent values are the number of percent, with the digits asked for", () => {
  assert.equal(formatValue({ kind: "percent", digits: 1 }, 12.5), "12.5%");
  assert.equal(formatValue({ kind: "percent" }, -3), "−3%");
  assert.equal(formatValue({ kind: "number" }, 1_234_567), "1,234,567");
  assert.equal(formatValue(null, 2026), "2,026");
});

test("a constant line gets a padded domain, and a constant 0 gets -1 to 1", () => {
  const constant = lineDomain([5, 5, 5], "linear");
  assert.ok(finite(constant), `expected finite domain, got ${constant}`);
  assert.deepEqual(constant, [4.5, 5.5]);
  assert.deepEqual(lineDomain([0, 0, 0], "linear"), [-1, 1]);
});

test("a log scale over a constant runs from half to double the value", () => {
  assert.deepEqual(lineDomain([7, 7], "log"), [3.5, 14]);
});

test("a line domain starts at 0 for values above it and covers values below it", () => {
  const [low, high] = lineDomain([10_000, 174_494], "linear");
  assert.equal(low, 0);
  assert.ok(high >= 174_494);
  const [under] = lineDomain([-30, 40], "linear");
  assert.ok(under <= -30);
});

test("a sum of four-decimal values keeps a finite domain", () => {
  const values = [0.1234, 0.2345, 0.3456, 0.4567];
  assert.ok(finite(lineDomain(values, "linear")));
  assert.ok(finite(barDomain(values)));
});

test("all bars at zero get a 0 to 1 domain and $0 labels", () => {
  assert.deepEqual(barDomain([0, 0, 0, 0]), [0, 1]);
  assert.equal(formatValue({ ...usd, compact: true }, 0), "$0");
});

test("the readout of a bar names the change from the bar before", () => {
  const values = [120_000, 135_000, 98_000, 160_000];
  const labels = ["Q1", "Q2", "Q3", "Q4"];
  assert.deepEqual(changeReadout(values, labels, 2, usd, false), { head: "Q3", rest: "−$37,000 (−27%) from Q2" });
  assert.deepEqual(changeReadout(values, labels, 2, usd, true), { head: "Q3", rest: "−27% from Q2" });
  assert.deepEqual(changeReadout(values, labels, 0, usd, false), { head: "Q1", rest: "$120,000" });
});

test("a change from a zero bar gives the amount only, never NaN or Infinity", () => {
  const readout = changeReadout([0, 135_000], ["Q1", "Q2"], 1, usd, false);
  assert.deepEqual(readout, { head: "Q2", rest: "+$135,000 from Q1" });
  assert.doesNotMatch(readout.rest, /NaN|Infinity/);
  assert.doesNotMatch(changeReadout([0, 0], ["Q1", "Q2"], 1, usd, true).rest, /NaN|Infinity/);
});

test("an axis never repeats a tick label: all-zero dollar bars mark $0 and $1, not $1 three times", () => {
  const dollars = (value: number) => formatValue({ kind: "currency", currency: "USD" }, value);
  const ticks = distinctTicks((count) => scaleLinear().domain(barDomain([0, 0, 0])).nice(4).ticks(count), dollars);
  assert.deepEqual(ticks.map(dollars), ["$0", "$1"]);
  const sales = (count: number) => scaleLinear().domain([0, 160_000]).nice(4).ticks(count);
  assert.deepEqual(distinctTicks(sales, dollars), sales(4), "ticks that already differ are kept as they are");
});

test("labels on one vertical run never overlap, keep their order, and end by the bottom", () => {
  // A mean block and a target line 4 px below it: the target's label moves down past the mean's.
  const [mean, target] = spreadLabels([{ top: 100, height: 31 }, { top: 96 + 4, height: 16 }], 300);
  assert.equal(mean, 100);
  assert.equal(target, 131);
  // Three labels wanted at the bottom edge are lifted together until the last one ends there.
  const tops = spreadLabels([{ top: 290, height: 20 }, { top: 295, height: 20 }, { top: 10, height: 20 }], 300);
  assert.deepEqual(tops, [260, 280, 10]);
});

test("the log tick loop ends on bounds that are not positive and finite, instead of appending zero ticks forever", () => {
  // In a child process with a time limit, so a loop that never ends fails this test instead of stopping the run.
  const script = 'const { logTicks } = await import("./src/lib/genui/chart-math.ts"); console.log(JSON.stringify([[0, 10], [-1, 10], [1, Infinity], [Number.NaN, 1], [10, 1]].map((bounds) => logTicks(bounds))));';
  const run = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", script], { encoding: "utf8", timeout: 20_000 });
  assert.equal(run.signal, null, "logTicks([0, 10]) did not end within 20 seconds");
  assert.deepEqual(JSON.parse(run.stdout), [[], [], [], [], []]);
});
