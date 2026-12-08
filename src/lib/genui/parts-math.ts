/**
 * The parts of a whole as Parts draws them: largest first, each with a whole-percent share. Shares are rounded by
 * largest remainder so they add to 100, the rest of a total the parts do not fill is "Not assigned", and sums are taken
 * on cents so they do not drift. The parts may miss the total by a slack of rounding, half a percent of it and at most
 * 50 cents; within it, the parts are the whole.
 */
export type PartsItem = { label: string; value: number; group?: string | null };
export type Part = { label: string; value: number; group: string | null; rest: boolean; drawn: boolean; percent: number; shareText: string };

/** Sums on cents, so 0.1 and 0.2 make exactly 0.3. */
export const toCents = (value: number) => Math.round(value * 100);
/** How far, in cents, the parts may miss a total and still be its whole. */
export const slackCents = (totalCents: number) => Math.min(50, totalCents / 200);

export function partsModel(items: PartsItem[], total?: number | null): { parts: Part[]; total: number } {
  const sorted = items.map((item, order) => ({ item, order })).sort((a, b) => b.item.value - a.item.value || a.order - b.order);
  const sumCents = items.reduce((sum, item) => sum + toCents(item.value), 0);
  const totalCents = total == null ? sumCents : toCents(total);
  const rows = sorted.map(({ item }) => ({ label: item.label, value: item.value, group: item.group ?? null, rest: false, cents: toCents(item.value) }));
  const rest = totalCents - sumCents > slackCents(totalCents);
  if (rest) rows.push({ label: "Not assigned", value: (totalCents - sumCents) / 100, group: null, rest: true, cents: totalCents - sumCents });
  // Shares are of what the figure shows: the total with its unassigned part, or the parts when they are the whole.
  const whole = rest ? totalCents : sumCents;
  const exact = rows.map((row) => (whole > 0 ? (row.cents * 100) / whole : 0));
  const percents = exact.map(Math.floor);
  const left = 100 - percents.reduce((sum, percent) => sum + percent, 0);
  const order = exact.map((value, index) => ({ index, remainder: value - Math.floor(value), cents: rows[index].cents }))
    .sort((a, b) => b.remainder - a.remainder || b.cents - a.cents || a.index - b.index);
  for (let k = 0; k < left && k < order.length; k++) percents[order[k].index] += 1;
  const parts = rows.map(({ cents, ...row }, index) => ({
    ...row,
    drawn: cents > 0,
    percent: percents[index],
    shareText: percents[index] === 0 && row.value > 0 ? "<1%" : `${percents[index]}%`,
  }));
  return { parts, total: totalCents / 100 };
}

/** The drawn width of each part of a bar `avail` wide. A part is its value's share of what the parts add up to, the unassigned part included, so they fill the bar when they miss the total within the slack. */
export function partWidths(parts: Part[], avail: number): number[] {
  const whole = parts.reduce((sum, part) => sum + part.value, 0);
  return parts.map((part) => (whole > 0 ? (part.value / whole) * avail : 0));
}
