import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";

type Entry = { suite?: unknown; shard?: unknown; shards?: unknown };

// The end-to-end job runs scripts/qa/ci-e2e.sh once for each matrix entry. A suite split into shards is run in full only
// when the matrix lists every shard, so a missing or repeated entry is a part of the suite that CI no longer checks.
function coverProblems(source: string): string[] {
  const workflow = parse(source) as { jobs?: { e2e?: { strategy?: { matrix?: { include?: Entry[] } } } } } | null;
  const entries = workflow?.jobs?.e2e?.strategy?.matrix?.include;
  if (!Array.isArray(entries)) return ["the e2e job has no matrix.include list"];
  const problems: string[] = [];
  for (const suite of ["core", "browse", "sandbox"]) {
    const runs = entries.filter((entry) => entry.suite === suite);
    const whole = runs.filter((entry) => entry.shard === undefined && entry.shards === undefined);
    if (runs.length === 1 && whole.length === 1) continue;
    const counts = new Set(runs.map((entry) => entry.shards));
    const [count] = counts;
    const listed = runs.map((entry) => entry.shard).sort();
    const wanted = typeof count === "number" && Number.isInteger(count) && count > 1 ? Array.from({ length: count }, (_, index) => index + 1) : null;
    if (suite !== "browse" || whole.length > 0 || counts.size !== 1 || !wanted || JSON.stringify(listed) !== JSON.stringify(wanted)) {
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

test("a matrix written as a plain suite list fails, because a shard cannot be listed in it", () => {
  assert.deepEqual(coverProblems("jobs:\n  e2e:\n    strategy:\n      matrix:\n        suite: [core, browse, sandbox]\n"), ["the e2e job has no matrix.include list"]);
});

test("CI runs every end-to-end suite, and every shard of the browse suite", () => {
  const source = fs.readFileSync(path.join(import.meta.dirname, "../../.github/workflows/ci.yml"), "utf8");
  assert.deepEqual(coverProblems(source), []);
});
