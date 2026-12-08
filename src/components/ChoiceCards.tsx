import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

export interface ChoiceCardOption<T extends string> {
  id: T;
  label: string;
  hint?: string;
  icon?: LucideIcon;
  disabled?: boolean;
  /** Warum die Option gesperrt ist; erscheint als Tooltip. */
  disabledReason?: string;
  /** Zusatzinhalt, der nur bei der gewählten Karte erscheint (z. B. ein Datumsfeld). */
  extra?: ReactNode;
}

interface ChoiceCardsProps<T extends string> {
  /** Beschriftung für Screenreader und Gruppenzuordnung (id der sichtbaren Überschrift). */
  labelledBy: string;
  value: T;
  onChange: (value: T) => void;
  options: Array<ChoiceCardOption<T>>;
  /** Spalten ab „sm“; unter „sm“ stehen die Karten untereinander. */
  columns?: 2 | 3;
}

/**
 * Auswahl zwischen wenigen Betriebsarten als Karten (Radiogruppe), z. B. „Verwendung“ im
 * Beleg-Dialog. Überall dort einsetzen, wo die Wahl den Rest der Maske bestimmt.
 */
export function ChoiceCards<T extends string>({ labelledBy, value, onChange, options, columns = 3 }: ChoiceCardsProps<T>) {
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} className={`grid gap-2 ${columns === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
      {options.map(option => {
        const Icon = option.icon;
        const active = value === option.id;
        return (
          <div
            key={option.id}
            className={`min-w-0 rounded-lg border transition-colors ${active ? 'border-primary-custom bg-primary-light-custom' : 'border-gray-200 bg-white hover:bg-gray-50'} ${option.disabled ? 'opacity-50' : ''}`}
          >
            <button
              type="button"
              role="radio"
              aria-checked={active}
              disabled={option.disabled}
              title={option.disabled ? option.disabledReason : undefined}
              onClick={() => onChange(option.id)}
              className="flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left disabled:cursor-not-allowed"
            >
              {Icon && <Icon className={`h-5 w-5 shrink-0 ${active ? 'text-primary-custom' : 'text-gray-500'}`} aria-hidden="true" />}
              <span className="min-w-0">
                <span className="block text-sm font-medium text-gray-900">{option.label}</span>
                {option.hint && <span className="block text-xs text-gray-500">{option.hint}</span>}
              </span>
            </button>
            {active && option.extra && <div className="px-3 pb-3">{option.extra}</div>}
          </div>
        );
      })}
    </div>
  );
}
