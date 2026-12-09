import type { Dispatch, FormEvent, ReactNode, SetStateAction } from 'react';
import { DialogActions } from './DialogActions';
import { UnitField } from './UnitInput';
import { Check, Pencil, Plus, Trash2, TrendingUp } from 'lucide-react';
import type { EuerForecastPlan } from '../services/financeApi';
import { DialogShell } from './DialogShell';
import { SwitchTrack } from './ToggleSwitch';

type ForecastDraft = Omit<EuerForecastPlan, 'id'>;

interface EuerForecastDialogProps {
  year: number;
  plans: EuerForecastPlan[];
  draft: ForecastDraft;
  setDraft: Dispatch<SetStateAction<ForecastDraft>>;
  formOpen: boolean;
  editingId: string | null;
  canWrite: boolean;
  busy: boolean;
  ready: boolean;
  /** Steuerelemente und Listen zur automatischen Prognose (Einnahmen-Hochrechnung, automatisch berücksichtigte Posten). */
  projectionControls?: ReactNode;
  /** Gelbe Hinweise (unklare USt, Überschneidungen), stehen ganz unten. */
  projectionNotices?: ReactNode;
  /** Prognose in der Monatsübersicht mitrechnen. */
  /** Monate inklusive Prognose (immer, unabhängig vom Schalter) und Jahressumme. */
  months: ReadonlyArray<{ month: number; income: number; expenses: number; profit: number; forecastIncome: number; forecastExpenses: number }>;
  yearTotal: { income: number; expenses: number; profit: number };
  monthName: (month: number) => string;
  formatPlain: (amount: number) => string;
  includeInOverview: boolean;
  onIncludeInOverviewChange: (value: boolean) => void;
  categoryLabels: Record<string, string>;
  formatAmount: (amount: number) => string;
  formatPlanDate: (isoDate: string) => string;
  onAdd: () => void;
  onEdit: (plan: EuerForecastPlan) => void;
  onRemove: (plan: EuerForecastPlan) => void;
  onCancelForm: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onClose: () => void;
}

const ENTRY_TYPES = [
  { value: 'income', label: 'Einnahme' },
  { value: 'expense', label: 'Ausgabe' },
] as const;

export function EuerForecastDialog({
  year, plans, draft, setDraft, formOpen, editingId, canWrite, busy, ready, projectionControls, projectionNotices, months, yearTotal, monthName, formatPlain, includeInOverview, onIncludeInOverviewChange,
  categoryLabels, formatAmount, formatPlanDate, onAdd, onEdit, onRemove, onCancelForm, onSubmit, onClose,
}: EuerForecastDialogProps) {
  const sortedPlans = [...plans].sort((a, b) => a.date.localeCompare(b.date));
  const categoryOptions = Object.entries(categoryLabels).filter(([key]) =>
    key !== 'vat_payment' && key !== 'vat_refund' && (draft.entryType === 'expense' || key === 'other_income' || key === 'operating_income'));

  return (
    <DialogShell unsavedChangesGuard
      titleId="euer-forecast-dialog-title"
      title={`Prognose ${year}`}
      description="Planwerte für erwartete Einnahmen und Ausgaben. Sie ändern keine Ist-Zahlen, Exporte oder Steuerberechnungen."
      icon={TrendingUp}
      size="lg"
      fitContent
      onClose={onClose}
      footer={<DialogActions onCancel={onClose} cancelLabel="Schließen" primaryType="button" primaryIcon={Check} primaryLabel="In EÜR übernehmen" primaryTitle="Prognose in der Monatsübersicht einrechnen und schließen" onPrimary={() => { onIncludeInOverviewChange(true); onClose(); }} primaryDisabled={includeInOverview} />}
    >
      <div className="space-y-4 pb-4">
        <div className="flex justify-end">
          <button type="button" role="switch" aria-checked={includeInOverview} onClick={() => onIncludeInOverviewChange(!includeInOverview)} className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg px-1 text-sm font-medium text-gray-700">
            <span>Prognose</span><SwitchTrack checked={includeInOverview} />
          </button>
        </div>

        <div className="divide-y divide-gray-100" role="table" aria-label={`Monate ${year} inklusive Prognose`}>
          {months.map(item => (
            <div key={item.month} role="row" className="py-1">
              <div className="grid grid-cols-[2.75rem_minmax(0,1fr)_minmax(0,1fr)_5.75rem] items-baseline gap-x-3 sm:grid-cols-[4rem_minmax(0,1fr)_minmax(0,1fr)_7rem] px-2 py-1.5 tabular-nums">
                <span className="text-sm font-medium text-gray-900" title={monthName(item.month)}>{monthName(item.month).slice(0, 3)}</span>
                <span className="text-right text-xs font-medium text-emerald-700" aria-label={`Einnahmen ${formatAmount(item.income)}`}>+{formatPlain(item.income)}</span>
                <span className="text-right text-xs font-medium text-rose-700" aria-label={`Ausgaben ${formatAmount(item.expenses)}`}>−{formatPlain(item.expenses)}</span>
                <span className={`text-right text-sm font-semibold ${item.profit >= 0 ? 'text-gray-900' : 'text-rose-700'}`}>{formatAmount(item.profit)}</span>
              </div>
              {(item.forecastIncome !== 0 || item.forecastExpenses !== 0) && <p className="px-2 text-xs text-gray-500">davon Prognose {formatAmount(item.forecastIncome - item.forecastExpenses)}</p>}
            </div>
          ))}
          <div className="grid grid-cols-[2.75rem_minmax(0,1fr)_minmax(0,1fr)_5.75rem] items-baseline gap-x-3 sm:grid-cols-[4rem_minmax(0,1fr)_minmax(0,1fr)_7rem] border-t-2 border-gray-200 px-2 pt-2 tabular-nums" role="row">
            <span className="text-sm font-semibold text-gray-900" title="Summe inkl. Prognose">Σ</span>
            <span className="text-right text-xs font-semibold text-emerald-700">+{formatPlain(yearTotal.income)}</span>
            <span className="text-right text-xs font-semibold text-rose-700">−{formatPlain(yearTotal.expenses)}</span>
            <span className={`text-right text-sm font-semibold ${yearTotal.profit >= 0 ? 'text-gray-900' : 'text-rose-700'}`}>{formatAmount(yearTotal.profit)}</span>
          </div>
        </div>


        {includeInOverview && projectionControls && <div data-unsaved-ignore>{projectionControls}</div>}

        <section aria-labelledby="euer-forecast-plans-title">
          <div className="flex items-center justify-between gap-3">
            <h3 id="euer-forecast-plans-title" className="text-base font-semibold text-gray-900">
              Planwerte{sortedPlans.length > 0 && <span className="ml-2 text-sm font-normal text-gray-500">{sortedPlans.length}</span>}
            </h3>
            {canWrite && !formOpen && (
              <button
                type="button"
                disabled={!ready || busy}
                onClick={onAdd}
                className="btn-primary inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-sm font-medium text-white disabled:opacity-50"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />Planwert hinzufügen
              </button>
            )}
          </div>

          {formOpen && (
            <form onSubmit={onSubmit} className="mt-3 space-y-4 rounded-lg border border-gray-200 bg-gray-50 p-4">
              <fieldset>
                <legend className="text-sm font-medium text-gray-700">Art</legend>
                <div className="mt-1.5 grid grid-cols-2 gap-2" role="radiogroup" aria-label="Art des Planwerts">
                  {ENTRY_TYPES.map(option => (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={draft.entryType === option.value}
                      onClick={() => setDraft(value => ({
                        ...value,
                        entryType: option.value,
                        category: option.value === 'income' ? 'other_income' : null,
                      }))}
                      className={`min-h-10 rounded-lg border px-3 text-sm font-medium ${draft.entryType === option.value
                        ? 'border-primary-custom bg-primary-light-custom text-gray-900'
                        : 'border-gray-300 bg-white text-gray-700'}`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </fieldset>

              <label className="block text-sm font-medium text-gray-700">
                Bezeichnung
                <input
                  required
                  maxLength={255}
                  autoFocus
                  placeholder="z. B. Softwareprojekt Herbst"
                  className="form-input form-input-compact mt-1.5 w-full"
                  value={draft.description}
                  onChange={event => setDraft(value => ({ ...value, description: event.target.value }))}
                />
              </label>

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block text-sm font-medium text-gray-700">
                  Betrag
                  <UnitField unit="€" className="mt-1.5"><input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.01"
                    required
                    className="form-input form-input-compact w-full text-right tabular-nums pr-8"
                    value={draft.amount || ''}
                    onChange={event => setDraft(value => ({ ...value, amount: Number(event.target.value) }))}
                  /></UnitField>
                </label>
                <label className="block text-sm font-medium text-gray-700">
                  Datum
                  <input
                    type="date"
                    required
                    min={`${year}-01-01`}
                    max={`${year}-12-31`}
                    className="form-input form-input-compact mt-1.5 w-full"
                    value={draft.date}
                    onChange={event => setDraft(value => ({ ...value, date: event.target.value }))}
                  />
                </label>
              </div>

              <label className="block text-sm font-medium text-gray-700">
                Kategorie <span className="font-normal text-gray-500">(optional)</span>
                <select
                  className="form-input form-input-compact mt-1.5 w-full"
                  value={draft.category || ''}
                  onChange={event => setDraft(value => ({ ...value, category: event.target.value || null }))}
                >
                  <option value="">Keine</option>
                  {categoryOptions.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
              </label>

              <div className="border-t border-gray-200 pt-4">
                <DialogActions onCancel={onCancelForm} primaryDisabled={busy} primaryIcon={Check} primaryLabel={editingId ? 'Änderungen speichern' : 'Planwert speichern'} />
              </div>
            </form>
          )}

          {sortedPlans.length === 0 ? (
            !formOpen && (
              <p className="mt-3 rounded-lg border border-dashed border-gray-300 px-4 py-6 text-center text-sm text-gray-500">
                Für {year} sind noch keine Planwerte erfasst.
              </p>
            )
          ) : (
            <ul className="mt-3 divide-y divide-gray-100 border-y border-gray-100">
              {sortedPlans.map(plan => (
                <li key={plan.id} className="flex items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-gray-900">{plan.description}</p>
                    <p className="mt-0.5 truncate text-xs text-gray-500">
                      {formatPlanDate(plan.date)} · {plan.category ? categoryLabels[plan.category] || plan.category : 'Keine Kategorie'}
                    </p>
                  </div>
                  <span className={`shrink-0 text-sm font-medium tabular-nums ${plan.entryType === 'income' ? 'text-emerald-700' : 'text-rose-700'}`}>
                    {plan.entryType === 'income' ? '+' : '−'}{formatAmount(plan.amount)}
                  </span>
                  {canWrite && (
                    <div className="flex shrink-0 items-center">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onEdit(plan)}
                        aria-label={`Planwert „${plan.description}“ bearbeiten`}
                        title="Bearbeiten"
                        className="inline-flex h-10 w-10 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 hover:text-gray-900 disabled:opacity-50"
                      >
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onRemove(plan)}
                        aria-label={`Planwert „${plan.description}“ löschen`}
                        title="Löschen"
                        className="inline-flex h-10 w-10 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 hover:text-rose-700 disabled:opacity-50"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
        {projectionNotices && <div data-unsaved-ignore className="space-y-2">{projectionNotices}</div>}
      </div>
    </DialogShell>
  );
}
