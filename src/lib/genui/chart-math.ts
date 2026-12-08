/**
 * The numbers a chart draws from: its formats, its domains and the bar readout. Pure, and the same on the server and
 * in the browser: every format is Intl in en-US, and a negative number takes a true minus sign (U+2212).
 */
export type NumberFormat = { kind: "number" | "currency" | "percent"; currency?: string | null; digits?: number | null; compact?: boolean | null };

const MINUS = "−";
const formats = new Map<string, Intl.NumberFormat>();

function intl(options: Intl.NumberFormatOptions) {
  const key = JSON.stringify(options);
  let format = formats.get(key);
  if (!format) {
    format = new Intl.NumberFormat("en-US", options);
    formats.set(key, format);
  }
  return format;
}

const minus = (text: string) => text.replace("-", MINUS);

/** A value as a figure prints it in full: a tooltip, a value label, a readout, a Data table cell. */
export function formatValue(format: NumberFormat | null | undefined, value: number): string {
  const f = format ?? { kind: "number" };
  if (f.kind === "currency") {
    const compact = f.compact === true;
    return minus(intl({ style: "currency", currency: f.currency ?? "USD", notation: compact ? "compact" : "standard", minimumFractionDigits: 0, maximumFractionDigits: compact ? 1 : 0 }).format(value));
  }
  if (f.kind === "percent") {
    const digits = f.digits ?? 0;
    return `${minus(intl({ minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value))}%`;
  }
  if (f.compact) return minus(intl({ notation: "compact", maximumFractionDigits: 1 }).format(value));
  return minus(intl({ maximumFractionDigits: f.digits ?? 2 }).format(value));
}

/** A value where room is short: an axis tick, an end label with no gutter, the mean's label. */
export function formatShort(format: NumberFormat | null | undefined, value: number): string {
  const f = format ?? { kind: "number" };
  if (f.kind === "currency") return minus(intl({ style: "currency", currency: f.currency ?? "USD", notation: "compact", minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(value));
  if (f.kind === "percent") return formatValue(f, value);
  return minus(intl({ notation: "compact", maximumFractionDigits: 1 }).format(value));
}

const floor125 = (v: number) => {
  const e = 10 ** Math.floor(Math.log10(v));
  return [5, 2, 1].map((m) => m * e).find((c) => c <= v) ?? e;
};
const ceil125 = (v: number) => {
  const e = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 5, 10].map((m) => m * e).find((c) => c >= v) ?? 10 * e;
};

/** The 1, 2, 5 steps a log axis marks between its ends. Ends that are not positive, finite and in order mark none. */
export function logTicks([low, high]: [number, number]): number[] {
  if (!(low > 0) || !(high >= low) || !Number.isFinite(high)) return [];
  const out: number[] = [];
  for (let e = Math.floor(Math.log10(low)); e <= Math.ceil(Math.log10(high)); e++) {
    for (const m of [1, 2, 5]) {
      const v = m * 10 ** e;
      if (v >= low && v <= high) out.push(v);
    }
  }
  return out;
}

/**
 * The y domain of a line chart before it is made nice. Linear runs from 0, or the lowest value below it, to the
 * highest. A line that never moves is padded by 10% either side (a constant 0 gets -1 to 1), and on a log scale runs
 * from half to double its value, so no domain is ever empty.
 */
export function lineDomain(values: number[], scale: "linear" | "log"): [number, number] {
  const low = Math.min(...values);
  const high = Math.max(...values);
  if (scale === "log") return low === high ? [low / 2, high * 2] : [floor125(low), ceil125(high)];
  if (low === high) return low === 0 ? [-1, 1] : [low - Math.abs(low) * 0.1, high + Math.abs(high) * 0.1];
  return [Math.min(0, low), high];
}

/**
 * Ticks for a linear axis that each print a label of their own: a step finer than the format can print would repeat a
 * label ("$1", "$1", "$1"), so the axis takes fewer ticks until no two labels are the same.
 */
export function distinctTicks(ticksFor: (count: number) => number[], label: (value: number) => string, count = 4): number[] {
  for (let n = count; n > 1; n--) {
    const ticks = ticksFor(n);
    if (new Set(ticks.map(label)).size === ticks.length) return ticks;
  }
  return ticksFor(1);
}

/**
 * Tops for labels that share one vertical run, such as a chart's end labels or the labels of its reference lines: each
 * as near its wanted top as it can be, none overlapping the next, the last ending by `bottom`. In the order given.
 */
export function spreadLabels(wanted: { top: number; height: number }[], bottom: number): number[] {
  const placed = wanted.map((label, index) => ({ ...label, index })).sort((a, b) => a.top - b.top);
  for (let k = 1; k < placed.length; k++) placed[k].top = Math.max(placed[k].top, placed[k - 1].top + placed[k - 1].height);
  const last = placed.at(-1);
  if (last && last.top + last.height > bottom) last.top = bottom - last.height;
  for (let k = placed.length - 2; k >= 0; k--) placed[k].top = Math.min(placed[k].top, placed[k + 1].top - placed[k].height);
  return placed.sort((a, b) => a.index - b.index).map((label) => label.top);
}

/** A bar chart's domain: always from 0. Bars that are all zero get 0 to 1, so they draw flat with their labels. */
export function barDomain(values: number[]): [number, number] {
  const high = Math.max(...values);
  return [0, high > 0 ? high : 1];
}

/**
 * What the head says about the bar under the hand: what the bar does not, the change from the bar before. The first
 * bar gives its exact value; after a zero bar there is no percent, only the amount. A narrow figure gives the percent.
 */
export function changeReadout(values: number[], labels: string[], index: number, format: NumberFormat | null | undefined, narrow: boolean): { head: string; rest: string } {
  const full = format ? { ...format, compact: false } : null;
  const head = labels[index];
  if (index === 0) return { head, rest: formatValue(full, values[0]) };
  const before = values[index - 1];
  const change = values[index] - before;
  const sign = change >= 0 ? "+" : MINUS;
  const amount = `${sign}${formatValue(full, Math.abs(change))}`;
  if (before === 0) return { head, rest: `${amount} from ${labels[index - 1]}` };
  const share = `${sign}${Math.abs((change / before) * 100).toFixed(0)}%`;
  return { head, rest: narrow ? `${share} from ${labels[index - 1]}` : `${amount} (${share}) from ${labels[index - 1]}` };
}
