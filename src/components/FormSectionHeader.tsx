import type { ReactNode } from 'react';

interface FormSectionHeaderProps {
  title: string;
  /** Rechts in der Überschriftzeile: Haken für Optionales, Aktionen oder Hinweise. */
  aside?: ReactNode;
  id?: string;
}

/** Überschrift eines flachen Abschnitts; Optionales steht rechtsbündig in derselben Zeile. */
export function FormSectionHeader({ title, aside, id }: FormSectionHeaderProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <h3 id={id} className="text-sm font-semibold text-gray-900">{title}</h3>
      {aside && <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1">{aside}</div>}
    </div>
  );
}

/** Haken für ein optionales Feld in der Überschriftzeile (`aside` von FormSectionHeader). */
export function OptionalFieldToggle({ checked, onChange, label, title }: { checked: boolean; onChange: (checked: boolean) => void; label: string; title?: string }) {
  return (
    <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm text-gray-700" title={title}>
      <input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} className="custom-checkbox" />
      {label}
    </label>
  );
}
