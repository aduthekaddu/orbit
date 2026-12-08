import assert from "node:assert/strict";

const SAMPLES = 3;
// Twice the input takes twice as long when the work is linear and four times as long when it is quadratic.
const MAX_GROWTH = 3;
// A stuck run fails here. It is no speed limit, which depends on the machine.
const HANG_GUARD_MS = 10_000;

// `run` does the work once and returns the milliseconds that the work alone took. The best of a few samples is used,
// so one slow sample on a busy machine does not decide the result.
async function best(run: () => number | Promise<number>): Promise<number> {
  let fastest = Infinity;
  for (let sample = 0; sample < SAMPLES; sample++) fastest = Math.min(fastest, await run());
  return fastest;
}

// Time for one input of `size` against time for one of twice the size.
export async function assertLinearGrowth(what: string, size: number, run: (size: number) => number | Promise<number>): Promise<void> {
  await run(size);
  const small = await best(() => run(size));
  const large = await best(() => run(size * 2));
  assert.ok(large < HANG_GUARD_MS, `${what}: ${size * 2} took ${large.toFixed(0)} ms`);
  const growth = large / small;
  assert.ok(
    growth < MAX_GROWTH,
    `${what}: ${size} took ${small.toFixed(1)} ms and ${size * 2} took ${large.toFixed(1)} ms, ${growth.toFixed(1)} times as long for twice the input (linear is 2, quadratic is 4)`,
  );
}

// `run` does the work once and returns how many operations it took, a count that is the same on every machine, and the
// milliseconds it took. Twice the input takes twice the operations when the work is linear and four times as many when
// it is quadratic. The time only guards against a hang: wall-clock time on a shared runner varies by more than the
// factor between linear and quadratic.
export async function assertLinearWork(what: string, size: number, run: (size: number) => { operations: number; elapsed: number } | Promise<{ operations: number; elapsed: number }>): Promise<void> {
  const small = await run(size);
  const large = await run(size * 2);
  assert.ok(large.elapsed < HANG_GUARD_MS, `${what}: ${size * 2} took ${large.elapsed.toFixed(0)} ms`);
  const growth = large.operations / small.operations;
  assert.ok(
    growth < MAX_GROWTH,
    `${what}: ${small.operations} operations at ${size} and ${large.operations} at ${size * 2}, ${growth.toFixed(2)} times as many for twice the input (linear is 2, quadratic is 4)`,
  );
}

// Time for an input built to be slow against time for an input of the same size that gives the work nothing to chew on.
// A text-times-key search takes hundreds of times as long on the first, a linear one a few times.
export async function assertNoSlowerThan(what: string, factor: number, hard: () => number | Promise<number>, easy: () => number | Promise<number>): Promise<void> {
  await hard();
  await easy();
  const [slow, quick] = [await best(hard), await best(easy)];
  assert.ok(slow < HANG_GUARD_MS, `${what}: took ${slow.toFixed(0)} ms`);
  assert.ok(slow < factor * quick, `${what}: took ${slow.toFixed(1)} ms against ${quick.toFixed(1)} ms for the same size of easy input, ${(slow / quick).toFixed(1)} times as long (limit ${factor})`);
}
