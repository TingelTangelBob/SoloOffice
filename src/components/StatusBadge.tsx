export type StatusBadgeTone = 'rose' | 'gray' | 'amber' | 'emerald' | 'blue';

const toneClasses: Record<StatusBadgeTone, { badge: string; dot: string }> = {
  rose: { badge: 'border-rose-200 bg-rose-50 text-rose-700', dot: 'bg-rose-500' },
  gray: { badge: 'border-gray-200 bg-gray-50 text-gray-600', dot: 'bg-gray-400' },
  amber: { badge: 'border-amber-200 bg-amber-50 text-amber-800', dot: 'bg-amber-500' },
  emerald: { badge: 'border-emerald-200 bg-emerald-50 text-emerald-700', dot: 'bg-emerald-500' },
  blue: { badge: 'border-blue-200 bg-blue-50 text-blue-700', dot: 'bg-blue-500' },
};

/** Kleines Statusabzeichen für Tabellen und Listen der Belegseite. */
export function StatusBadge({ label, tone }: { label: string; tone: StatusBadgeTone }) {
  const style = toneClasses[tone];
  return (
    <span className={`inline-flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium ${style.badge}`}>
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${style.dot}`} aria-hidden="true" />
      <span className="truncate">{label}</span>
    </span>
  );
}
