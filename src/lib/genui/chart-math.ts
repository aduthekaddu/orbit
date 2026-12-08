/** The numbers a chart draws from: formats, domains and the bar readout. Scaffold: draws nothing. */
export type NumberFormat = { kind: "number" | "currency" | "percent"; currency?: string | null; digits?: number | null; compact?: boolean | null };

export function formatValue(_format: NumberFormat | null | undefined, _value: number): string {
  return "";
}

export function formatShort(_format: NumberFormat | null | undefined, _value: number): string {
  return "";
}

export function lineDomain(_values: number[], _scale: "linear" | "log"): [number, number] {
  return [Number.NaN, Number.NaN];
}

export function barDomain(_values: number[]): [number, number] {
  return [Number.NaN, Number.NaN];
}

export function changeReadout(_values: number[], _labels: string[], _index: number, _format: NumberFormat | null | undefined, _narrow: boolean): { head: string; rest: string } {
  return { head: "", rest: "" };
}
