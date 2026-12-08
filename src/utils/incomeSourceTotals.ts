/** Summen der Einnahmen je Einnahmequelle (SO-82). */

export interface IncomeSourceTotal {
  /** `null`: Einnahmen ohne Einnahmequelle. */
  id: string | null;
  name: string;
  amount: number;
  count: number;
}

export const WITHOUT_INCOME_SOURCE = 'Ohne Einnahmequelle';

/**
 * Gruppiert Einnahmen nach Quelle. `sum` rechnet den Betrag einer Gruppe so, wie die
 * Aufstellung die Einnahmen zeigt (netto oder bei Kleinunternehmern brutto).
 * Liefert eine leere Liste, solange keine Einnahme einer Quelle zugeordnet ist.
 */
export function incomeSourceTotals<T>(
  rows: readonly T[],
  options: {
    isIncome: (row: T) => boolean;
    sourceOf: (row: T) => string | null | undefined;
    sources: ReadonlyArray<{ id: string; name: string }>;
    sum: (subset: T[]) => number;
  },
): IncomeSourceTotal[] {
  const groups = new Map<string | null, T[]>();
  for (const row of rows) {
    if (!options.isIncome(row)) continue;
    const key = options.sourceOf(row) || null;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  if (![...groups.keys()].some(key => key !== null)) return [];
  const names = new Map(options.sources.map(source => [source.id, source.name]));
  const totals = [...groups.entries()].map(([id, subset]): IncomeSourceTotal => ({
    id,
    name: id === null ? WITHOUT_INCOME_SOURCE : names.get(id) ?? 'Unbekannte Einnahmequelle',
    amount: Math.round(options.sum(subset) * 100) / 100,
    count: subset.length,
  }));
  return totals.sort((left, right) => {
    if ((left.id === null) !== (right.id === null)) return left.id === null ? 1 : -1;
    return right.amount - left.amount || left.name.localeCompare(right.name, 'de');
  });
}
