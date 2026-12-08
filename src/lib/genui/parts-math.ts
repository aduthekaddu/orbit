/** The parts of a whole as drawn: order, shares and the unassigned rest. Scaffold: no parts. */
export type PartsItem = { label: string; value: number; group?: string | null };
export type Part = { label: string; value: number; group: string | null; rest: boolean; drawn: boolean; percent: number; shareText: string };

export function partsModel(_items: PartsItem[], total?: number | null): { parts: Part[]; total: number } {
  return { parts: [], total: total ?? 0 };
}
