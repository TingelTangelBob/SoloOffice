import { AlertTriangle, CheckCircle2, Plus, Trash2 } from 'lucide-react';
import type { Partner } from '../../types';
import { MAX_PARTNERS, partnersValidationError, partnershipProblems } from '../../../backend/shared/partnership.js';

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `partner-${Date.now()}-${Math.random().toString(36).slice(2)}`);
const formatPercent = (value: number) => new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 }).format(value);

/** Gesellschafter einer GbR oder Personengesellschaft mit Gewinnanteil (SO-107). */
export function PartnersEditor({ partners, onChange }: { partners: Partner[]; onChange: (partners: Partner[]) => void }) {
  const update = (index: number, patch: Partial<Partner>) => onChange(partners.map((item, position) => (position === index ? { ...item, ...patch } : item)));
  const markSelf = (index: number) => onChange(partners.map((item, position) => ({ ...item, isSelf: position === index })));
  const remove = (index: number) => onChange(partners.filter((_, position) => position !== index));
  const add = () => onChange([...partners, { id: newId(), name: '', sharePercent: null, isSelf: partners.length === 0 }]);
  const sum = Math.round(partners.reduce((total, item) => total + (Number(item.sharePercent) > 0 ? Number(item.sharePercent) : 0), 0) * 100) / 100;
  const formatError = partnersValidationError(partners);
  const problems = partners.length ? partnershipProblems(partners) : [];

  return (
    <div className="mt-4 rounded-lg border border-gray-200 bg-gray-50 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-gray-900">Gesellschafter und Gewinnverteilung</p>
          <p className="mt-0.5 text-xs leading-5 text-gray-600">Der Gewinn wird nach diesen Anteilen verteilt. Ihre Steuer- und Sozialschätzung gilt für den Anteil, der mit „Das bin ich“ markiert ist.</p>
        </div>
        <button type="button" onClick={add} disabled={partners.length >= MAX_PARTNERS} className="btn-secondary inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50">
          <Plus className="h-4 w-4" aria-hidden="true" />Gesellschafter hinzufügen
        </button>
      </div>

      {partners.length === 0 ? (
        <p className="mt-3 rounded-lg border border-dashed border-gray-300 bg-white p-3 text-sm text-gray-600">Noch keine Gesellschafter eingetragen. Bis dahin rechnet die Steuerschätzung so, als stünde Ihnen der ganze Gewinn zu.</p>
      ) : (
        <ul className="mt-3 space-y-2" aria-label="Gesellschafter">
          {partners.map((partner, index) => {
            const nameId = `partner-${partner.id}-name`;
            const shareId = `partner-${partner.id}-share`;
            return (
              <li key={partner.id} className="grid grid-cols-[6.5rem_minmax(0,1fr)_auto] items-end gap-x-2 gap-y-2 sm:gap-x-3 rounded-lg border border-gray-200 bg-white p-3 2xl:grid-cols-[minmax(0,1fr)_8rem_auto_auto]">
                <div className="col-span-3 min-w-0 2xl:col-span-1">
                  <label htmlFor={nameId} className="mb-1 block text-xs font-medium text-gray-700">Name</label>
                  <input id={nameId} type="text" value={partner.name} maxLength={120} autoComplete="off" onChange={event => update(index, { name: event.target.value })} className="form-input" placeholder="Vor- und Nachname" />
                </div>
                <div className="min-w-0">
                  <label htmlFor={shareId} className="mb-1 block text-xs font-medium text-gray-700">Gewinnanteil</label>
                  <div className="relative">
                    <input id={shareId} type="number" inputMode="decimal" min={0.01} max={100} step={0.01} value={partner.sharePercent ?? ''}
                      onChange={event => update(index, { sharePercent: event.target.value === '' ? null : Number(event.target.value) })}
                      className="form-input pr-8 text-right tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" />
                    <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-gray-500" aria-hidden="true">%</span>
                  </div>
                </div>
                <label className="flex min-h-11 cursor-pointer items-center gap-2 whitespace-nowrap text-sm text-gray-700">
                  <input type="radio" name="partner-self" checked={partner.isSelf} onChange={() => markSelf(index)} className="h-4 w-4" />
                  Das bin ich
                </label>
                <button type="button" onClick={() => remove(index)} aria-label={`${partner.name || `Gesellschafter ${index + 1}`} entfernen`}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center justify-self-end rounded-lg text-gray-500 transition-colors hover:bg-red-50 hover:text-red-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {partners.length > 0 && (
        <div className="mt-3 space-y-2" aria-live="polite">
          <p className="text-xs text-gray-600">Summe der Anteile: <span className="font-medium tabular-nums text-gray-900">{formatPercent(sum)} %</span></p>
          {formatError ? (
            <p className="flex items-start gap-2 text-xs text-red-600"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{formatError}</p>
          ) : problems.length > 0 ? (
            <ul className="space-y-1 rounded-md bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">
              {problems.map(problem => <li key={problem} className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{problem}</li>)}
            </ul>
          ) : (
            <p className="flex items-center gap-2 text-xs text-emerald-700"><CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />Gewinnverteilung vollständig.</p>
          )}
        </div>
      )}
    </div>
  );
}
