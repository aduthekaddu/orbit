/**
 * The parts of a whole as Parts draws them: largest first, each with a whole-percent share. Shares are rounded by
 * largest remainder so they add to 100, the rest of a total the parts do not fill is "Not assigned", and sums are taken
 * on cents so they do not drift.
 */
export type PartsItem = { label: string; value: number; group?: string | null };
export type Part = { label: string; value: number; group: string | null; rest: boolean; drawn: boolean; percent: number; shareText: string };

/** Sums on cents, so 0.1 and 0.2 make exactly 0.3. */
export const toCents = (value: number) => Math.round(value * 100);

export function partsModel(items: PartsItem[], total?: number | null): { parts: Part[]; total: number } {
  const sorted = items.map((item, order) => ({ item, order })).sort((a, b) => b.item.value - a.item.value || a.order - b.order);
  const sumCents = items.reduce((sum, item) => sum + toCents(item.value), 0);
  const totalCents = total == null ? sumCents : toCents(total);
  const rows = sorted.map(({ item }) => ({ label: item.label, value: item.value, group: item.group ?? null, rest: false, cents: toCents(item.value) }));
  if (totalCents - sumCents > 50) rows.push({ label: "Not assigned", value: (totalCents - sumCents) / 100, group: null, rest: true, cents: totalCents - sumCents });
  const exact = rows.map((row) => (totalCents > 0 ? (row.cents * 100) / totalCents : 0));
  const percents = exact.map(Math.floor);
  const left = 100 - percents.reduce((sum, percent) => sum + percent, 0);
  const order = exact.map((value, index) => ({ index, remainder: value - Math.floor(value), cents: rows[index].cents }))
    .sort((a, b) => b.remainder - a.remainder || b.cents - a.cents || a.index - b.index);
  for (let k = 0; k < left && k < order.length; k++) percents[order[k].index] += 1;
  const parts = rows.map(({ cents, ...row }, index) => ({
    ...row,
    drawn: cents > 0,
    percent: percents[index],
    shareText: percents[index] === 0 && cents > 0 ? "<1%" : `${percents[index]}%`,
  }));
  return { parts, total: totalCents / 100 };
}
