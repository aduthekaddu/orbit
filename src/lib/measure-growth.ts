import assert from "node:assert/strict";

// A count of operations is the same on every machine and on every run, so its limit sits just above linear: twice the
// input takes twice the operations when the work is linear, about 2.2 times at n log n, 2.8 at n^1.5 and 4 when it is
// quadratic.
const MAX_WORK_GROWTH = 2.1;

// `run` does the work once and returns how many operations it took. A run that never ends is the test's own timeout to
// catch: wall-clock time on a shared runner varies by more than the factor between linear and quadratic.
export async function assertLinearWork(what: string, size: number, run: (size: number) => number | Promise<number>): Promise<void> {
  const small = await run(size);
  const large = await run(size * 2);
  const growth = large / small;
  assert.ok(
    growth < MAX_WORK_GROWTH,
    `${what}: ${small} operations at ${size} and ${large} at ${size * 2}, ${growth.toFixed(2)} times as many for twice the input (linear is 2, quadratic is 4)`,
  );
}
