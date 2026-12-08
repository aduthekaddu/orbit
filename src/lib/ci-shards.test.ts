import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";

type Entry = { suite?: unknown; shard?: unknown; shards?: unknown };

// The end-to-end job runs scripts/qa/ci-e2e.sh once for each matrix entry. A suite split into shards is run in full only
// when the matrix lists every shard, so a missing or repeated entry is a part of the suite that CI no longer checks.
function coverProblems(source: string): string[] {
  const workflow = parse(source) as { jobs?: { e2e?: { strategy?: { matrix?: { include?: Entry[] } & Record<string, unknown> } } } } | null;
  const matrix = workflow?.jobs?.e2e?.strategy?.matrix;
  const entries = matrix?.include;
  if (!Array.isArray(entries)) return ["the e2e job has no matrix.include list"];
  // With any other key GitHub builds base rows first and folds matching include entries into them, so two shards can become one job.
  const others = Object.keys(matrix ?? {}).filter((key) => key !== "include");
  if (others.length > 0) return [`the e2e matrix must hold only an include list, but it also has: ${others.join(", ")}`];
  const problems: string[] = [];
  for (const suite of ["core", "browse", "sandbox"]) {
    const runs = entries.filter((entry) => entry.suite === suite);
    const whole = runs.filter((entry) => entry.shard === undefined && entry.shards === undefined);
    if (runs.length === 1 && whole.length === 1) continue;
    const counts = new Set(runs.map((entry) => entry.shards));
    const [count] = counts;
    const listed = new Set(runs.map((entry) => entry.shard));
    const inRange = (shard: unknown) => typeof shard === "number" && Number.isInteger(shard) && shard >= 1 && shard <= (count as number);
    const complete = typeof count === "number" && Number.isInteger(count) && count > 1 && runs.length === count && listed.size === count && [...listed].every(inRange);
    if (suite !== "browse" || whole.length > 0 || counts.size !== 1 || !complete) {
      problems.push(`the ${suite} suite must run once, whole${suite === "browse" ? " or as shards 1 to N of N" : ""}, but the matrix lists ${JSON.stringify(runs)}`);
    }
  }
  const known = entries.filter((entry) => ["core", "browse", "sandbox"].includes(entry.suite as string));
  if (known.length !== entries.length) problems.push("the matrix lists a suite that scripts/qa/ci-e2e.sh does not know");
  return problems;
}

const matrix = (entries: string[]) => `jobs:\n  e2e:\n    strategy:\n      matrix:\n        include:\n${entries.map((entry) => `          - ${entry}\n`).join("")}`;
const WHOLE = ["{ suite: core }", "{ suite: sandbox }"];

test("a matrix that runs each suite whole, or the browse suite as every shard, covers the suites", () => {
  assert.deepEqual(coverProblems(matrix([...WHOLE, "{ suite: browse }"])), []);
  assert.deepEqual(coverProblems(matrix([...WHOLE, "{ suite: browse, shard: 1, shards: 2 }", "{ suite: browse, shard: 2, shards: 2 }"])), []);
  assert.deepEqual(coverProblems(matrix([...WHOLE, "{ suite: browse, shard: 3, shards: 3 }", "{ suite: browse, shard: 1, shards: 3 }", "{ suite: browse, shard: 2, shards: 3 }"])), []);
});

for (const [why, entries] of [
  ["a missing shard", [...WHOLE, "{ suite: browse, shard: 1, shards: 2 }"]],
  ["a repeated shard", [...WHOLE, "{ suite: browse, shard: 1, shards: 2 }", "{ suite: browse, shard: 1, shards: 2 }"]],
  ["shards of different counts", [...WHOLE, "{ suite: browse, shard: 1, shards: 2 }", "{ suite: browse, shard: 2, shards: 3 }"]],
  ["a shard past the count", [...WHOLE, "{ suite: browse, shard: 1, shards: 2 }", "{ suite: browse, shard: 3, shards: 2 }"]],
  ["the whole suite beside a shard", [...WHOLE, "{ suite: browse }", "{ suite: browse, shard: 1, shards: 2 }"]],
  ["a shard with no count", [...WHOLE, "{ suite: browse, shard: 1 }", "{ suite: browse, shard: 2 }"]],
  ["no browse suite", WHOLE],
  ["no core suite", ["{ suite: sandbox }", "{ suite: browse }"]],
  ["a sharded sandbox suite, which the script refuses", ["{ suite: core }", "{ suite: browse }", "{ suite: sandbox, shard: 1, shards: 2 }", "{ suite: sandbox, shard: 2, shards: 2 }"]],
  ["a suite the script does not know", [...WHOLE, "{ suite: browse }", "{ suite: smoke }"]],
] as const) {
  test(`a matrix with ${why} fails`, () => {
    assert.equal(coverProblems(matrix([...entries])).length, 1);
  });
}

test("ten shards listed in full cover the browse suite", () => {
  const ten = Array.from({ length: 10 }, (_, index) => `{ suite: browse, shard: ${index + 1}, shards: 10 }`);
  assert.deepEqual(coverProblems(matrix([...WHOLE, ...ten])), []);
});

// GitHub adds an include entry to every base row it does not contradict. With a base row for browse, both shard entries land
// on that one row and the second overwrites the first, so one job runs and half the suite is skipped.
test("a matrix with a base list beside include fails, because GitHub would fold the shards into one job", () => {
  const source = matrix([...WHOLE, "{ suite: browse, shard: 1, shards: 2 }", "{ suite: browse, shard: 2, shards: 2 }"]).replace("        include:", "        suite: [browse]\n        include:");
  assert.match(source, /suite: \[browse\]\n {8}include:/);
  assert.deepEqual(coverProblems(source), ["the e2e matrix must hold only an include list, but it also has: suite"]);
  const excluded = matrix([...WHOLE, "{ suite: browse }"]).replace("        include:", "        exclude: [{ suite: core }]\n        include:");
  assert.deepEqual(coverProblems(excluded), ["the e2e matrix must hold only an include list, but it also has: exclude"]);
});

test("a matrix written as a plain suite list fails, because a shard cannot be listed in it", () => {
  assert.deepEqual(coverProblems("jobs:\n  e2e:\n    strategy:\n      matrix:\n        suite: [core, browse, sandbox]\n"), ["the e2e job has no matrix.include list"]);
});

test("CI runs every end-to-end suite, and every shard of the browse suite", () => {
  const source = fs.readFileSync(path.join(import.meta.dirname, "../../.github/workflows/ci.yml"), "utf8");
  assert.deepEqual(coverProblems(source), []);
});
