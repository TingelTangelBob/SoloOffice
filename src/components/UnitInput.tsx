import type { InputHTMLAttributes, ReactNode } from 'react';
import { unitPaddingClass } from '../utils/unitPaddingClass';

interface UnitInputProps extends InputHTMLAttributes<HTMLInputElement> {
  /** Einheit im Feld, rechts: „€“, „%“, „Tage“ … */
  unit: string;
}

/**
 * Eingabefeld mit Einheit im Feld statt in der Beschriftung. Alle Beträge, Prozent-
 * und Mengenfelder nutzen es, damit Einheiten überall gleich aussehen.
 * Rechtsbündig, weil Zahlen so untereinander lesbar bleiben.
 */
export function UnitInput({ unit, className = '', ...props }: UnitInputProps) {
  const padding = unitPaddingClass(unit);
  return (
    <span className="relative block">
      <input {...props} className={`form-input form-input-compact w-full text-right tabular-nums ${padding} ${className}`} />
      <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-sm font-normal text-gray-500" aria-hidden="true">{unit}</span>
    </span>
  );
}

/**
 * Setzt die Einheit rechts in ein beliebiges Eingabefeld (z. B. LocalizedNumberInput).
 * Das Feld selbst bekommt `unitPaddingClass(unit)` und `text-right` als Klasse.
 */
export function UnitField({ unit, children, className = '' }: { unit: string; children: ReactNode; className?: string }) {
  return (
    <span className={`relative block ${className}`}>
      {children}
      <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-sm font-normal text-gray-500" aria-hidden="true">{unit}</span>
    </span>
  );
}
