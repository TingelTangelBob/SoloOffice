import type { CategoryShare } from '../utils/dashboardTimeSeries';

export const EXPENSE_COLOR = '#e11d48';

const formatShare = (share: number) => {
  if (share <= 0) return '0 %';
  if (share < 0.01) return '< 1 %';
  return `${new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 }).format(share * 100)} %`;
};

/**
 * Aufteilung nach Kategorie als Liste mit Balken, Betrag und Anteil. Reine Darstellung ohne
 * Diagrammbibliothek; die Zahlen stehen als Text da und sind damit auch ohne Balken lesbar.
 */
export function CategoryBreakdownList({ rows, formatValue, tone, ariaLabel }: {
  rows: CategoryShare[];
  formatValue: (value: number) => string;
  tone: 'income' | 'expense';
  ariaLabel: string;
}) {
  const color = tone === 'income' ? 'var(--dashboard-chart-line)' : EXPENSE_COLOR;
  return (
    <ul className="space-y-3" aria-label={ariaLabel}>
      {rows.map(row => (
        <li key={row.key}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate text-gray-700" title={row.label}>{row.label}</span>
            <span className="shrink-0 whitespace-nowrap tabular-nums">
              <span className="font-medium text-gray-900">{formatValue(row.amount)}</span>
              <span className="ml-2 inline-block w-10 text-right text-xs text-gray-500">{formatShare(row.share)}</span>
            </span>
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-gray-100" aria-hidden="true">
            <div className="chart-bar-grow h-full rounded-full" style={{ width: `${Math.min(100, Math.max(row.share > 0 ? 2 : 0, row.share * 100))}%`, backgroundColor: color }} />
          </div>
        </li>
      ))}
    </ul>
  );
}
