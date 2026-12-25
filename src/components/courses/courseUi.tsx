import type { ReactNode } from 'react';
import { LocalizedNumberInput } from '../LocalizedNumberInput';
import { UnitField } from '../UnitInput';
import { unitPaddingClass } from '../../utils/unitPaddingClass';
import { labelClass, useCourseFormat } from './courseFormat';

export function Field({ label, required, hint, className = '', children }: { label: string; required?: boolean; hint?: ReactNode; className?: string; children: ReactNode }) {
  return <label className={`${labelClass} ${className}`}>
    {label}{required && <span className="text-red-600"> *</span>}
    {children}
    {hint && <span className="mt-1 block text-xs font-normal text-gray-500">{hint}</span>}
  </label>;
}

/** Betragsfeld in Cent; leer liefert `null`. */
export function CentsInput({ value, onChange, className = 'mt-1.5', ...rest }: { value: number | null; onChange: (cents: number | null) => void; className?: string; 'aria-label'?: string; disabled?: boolean; required?: boolean; placeholder?: string }) {
  const { currency, locale, company } = useCourseFormat();
  return <UnitField unit={currency} className={className}>
    <LocalizedNumberInput {...rest} allowNegative={false} minimumFractionDigits={2} locale={locale} numberFormat={company?.numberFormat}
      value={value === null ? '' : value / 100} onValueChange={next => onChange(next === '' ? null : Math.round(Number(next) * 100))}
      className={`form-input form-input-compact w-full text-right tabular-nums ${unitPaddingClass(currency)}`} />
  </UnitField>;
}
