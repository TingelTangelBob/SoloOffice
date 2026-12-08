import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { UnitField } from './UnitInput';
import { DialogActions } from './DialogActions';
import { Calculator } from 'lucide-react';
import type { EuerAllowanceKind, EuerAllowanceMethod, EuerEntry, EuerEntryPayload, NumberFormat } from '../types';
import type { EuerAllowanceSeries, EuerAllowanceSeriesPayload, IncomeTaxItemKind, IncomeTaxItemPayload, RecurringExpense, RecurringExpenseRun } from '../types/finance';
import type { EuerForecastPlan } from '../services/financeApi';
import { formatCurrency } from '../utils/formatters';
import { localDateKey } from '../utils/workLocationDays';
import { calculateAllowanceWorkdays, getAllowanceYearRange, isHomeOfficeAllowanceEntry, parseAllowanceDayBasis, readLegacyAllowanceDayCount, serializeAllowanceDayBasis, type AllowanceDayBasis } from '../utils/euerAllowanceDays';
import { allowanceDescription, allowanceLabel, buildOneTimePayload, buildPerUnitPayload, calculatePerUnitDraft, usedAllowanceTotals, type AllowanceLineDraft, type AllowancePeriod, type PerUnitDraft } from '../utils/euerAllowanceDraft';
import type { AllowanceEntryLike } from '../../backend/shared/allowances.js';
import { ALLOWANCE_CATALOG, detectAllowanceIssues, formatMonthSet, getAllowanceDefinition, monthEndDate, splitAnnualAmount } from '../../backend/shared/allowances.js';
import { useFeedback } from '../context/FeedbackContext';
import { LocalizedNumberInput } from './LocalizedNumberInput';
import { DialogShell } from './DialogShell';

interface EuerAllowanceDialogProps {
  year: number;
  locale: string;
  timeZone?: string;
  numberFormat?: NumberFormat;
  canWrite: boolean;
  /** Private Posten für die Einkommensteuer sind wie private Abgaben nur mit „Einstellungen verwalten“ sichtbar. */
  canManagePrivate: boolean;
  entriesReady: boolean;
  /** Buchungen des ausgewählten EÜR-Jahres (inkl. stornierter). */
  entries: EuerEntry[];
  series: EuerAllowanceSeries[];
  recurringExpenses: RecurringExpense[];
  runs: RecurringExpenseRun[];
  plans: EuerForecastPlan[];
  onClose: () => void;
  onSave: (payload: EuerEntryPayload, existingEntryId?: string) => Promise<void>;
  onCreateSeries: (payload: EuerAllowanceSeriesPayload) => Promise<void>;
  onCancelSeries: (series: EuerAllowanceSeries) => Promise<void>;
  onRemoveEntry: (entry: EuerEntry) => Promise<void>;
  onSaveIncomeTaxItem: (payload: IncomeTaxItemPayload) => Promise<void>;
  initialKind?: EuerAllowanceKind | IncomeTaxItemKind;
}

type DialogKind = EuerAllowanceKind | IncomeTaxItemKind;
const weekdays = [
  { value: 1, label: 'Mo' }, { value: 2, label: 'Di' }, { value: 3, label: 'Mi' },
  { value: 4, label: 'Do' }, { value: 5, label: 'Fr' }, { value: 6, label: 'Sa' }, { value: 0, label: 'So' },
];
const methodLabels: Record<EuerAllowanceMethod, string> = { time_proportional: 'Zeitanteilig', per_unit: 'Pro Einheit', one_time: 'Einmalig' };
const segmentClass = (active: boolean) => `min-h-10 rounded-lg border px-3 py-2 text-sm ${active ? 'border-primary-custom bg-primary-light-custom text-gray-900' : 'border-gray-300 bg-white text-gray-700'}`;
const monthName = (locale: string, month: number, style: 'long' | 'short' = 'long') => new Intl.DateTimeFormat(locale, { month: style, timeZone: 'UTC' }).format(new Date(Date.UTC(2026, month - 1, 15)));

function readSavedParameters(notes: string | null | undefined, year: number) {
  const line = notes?.split('\n').find(item => item.startsWith(`Berechnungswerte für ${year} (vom Nutzer erfasst): `));
  const match = line?.match(/^Berechnungswerte für (\d{4}) \(vom Nutzer erfasst\): ([\d.]+) EUR je Tag; Tagesgrenze=(keine|\d+); Betragsgrenze=(keine|[\d.]+) EUR; Quelle=(.*)$/);
  if (!match || Number(match[1]) !== year) return null;
  const rate = Number(match[2]);
  const maxDays: number | '' = match[3] === 'keine' ? '' : Number(match[3]);
  const maxAmount: number | '' = match[4] === 'keine' ? '' : Number(match[4]);
  if (!Number.isFinite(rate) || rate <= 0 || !match[5]) return null;
  if (maxAmount !== '' && !Number.isFinite(maxAmount)) return null;
  return { rate, maxDays, maxAmount, source: match[5] };
}

const validMoney = (value: number | '') => typeof value === 'number' && Number.isFinite(value)
  && value > 0 && value < 10_000_000_000 && Math.abs(value - Math.round((value + Number.EPSILON) * 100) / 100) < 0.000001;

export function EuerAllowanceDialog({
  year, locale, timeZone, numberFormat, canWrite, canManagePrivate, entriesReady, entries, series, recurringExpenses, runs, plans,
  onClose, onSave, onCreateSeries, onCancelSeries, onRemoveEntry, onSaveIncomeTaxItem, initialKind = 'home_office_day',
}: EuerAllowanceDialogProps) {
  const { confirm } = useFeedback();
  const today = localDateKey(new Date(), timeZone);
  const range = getAllowanceYearRange(year, today);
  const currentMonth = Number(today.slice(0, 4)) === year ? Number(today.slice(5, 7)) : Number(today.slice(0, 4)) > year ? 12 : 1;
  const [kind, setKind] = useState<DialogKind>(initialKind);
  const [customMethod, setCustomMethod] = useState<EuerAllowanceMethod>('time_proportional');
  const [customLabel, setCustomLabel] = useState('');
  // Zeitanteilig
  const [annualAmount, setAnnualAmount] = useState<number | ''>('');
  const [fromMonth, setFromMonth] = useState(1);
  const [toMonth, setToMonth] = useState(12);
  // Pro Einheit
  const [period, setPeriod] = useState<AllowancePeriod>('year');
  const [periodMonth, setPeriodMonth] = useState(currentMonth);
  const [periodDate, setPeriodDate] = useState(today.startsWith(`${year}-`) ? today : `${year}-12-31`);
  const [lines, setLines] = useState<AllowanceLineDraft[]>([]);
  const [capUnits, setCapUnits] = useState<number | ''>('');
  const [capAmount, setCapAmount] = useState<number | ''>('');
  // Homeoffice-Tagesermittlung
  const [dayMethod, setDayMethod] = useState<'annual' | 'weekly'>('annual');
  const [from, setFrom] = useState(range.from);
  const [to, setTo] = useState(range.maxDays ? range.to : range.from);
  const [selectedWeekdays, setSelectedWeekdays] = useState([1, 2, 3, 4, 5]);
  const [vacationDays, setVacationDays] = useState<number | ''>(0);
  const [otherDays, setOtherDays] = useState<number | ''>(0);
  // Einmalig und Einkommensteuer
  const [singleAmount, setSingleAmount] = useState<number | ''>('');
  const [singleDate, setSingleDate] = useState(today.startsWith(`${year}-`) ? today : `${year}-12-31`);
  const [source, setSource] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const hydrated = useRef<string | null>(null);

  const definition = getAllowanceDefinition(kind)!;
  const incomeTax = definition.scope === 'income_tax';
  const method: EuerAllowanceMethod = kind === 'custom' ? customMethod : definition.methods[0];
  const isHomeOffice = kind === 'home_office_day';
  const homeOfficeEntries = entries.filter(entry => isHomeOfficeAllowanceEntry(entry, year));
  const existingYearEntry = isHomeOffice && period === 'year' && homeOfficeEntries.length === 1 ? homeOfficeEntries[0] : undefined;
  const duplicateYearEntries = isHomeOffice && period === 'year' && homeOfficeEntries.length > 1;
  const disabled = !canWrite || !entriesReady || saving || busyId !== null;

  // Positionen und Zuordnung beim Wechsel der Art auf die Katalogvorgabe setzen.
  useEffect(() => {
    const lineDefinitions = kind === 'custom' ? getAllowanceDefinition('custom')!.lines : getAllowanceDefinition(kind)!.lines;
    setLines(lineDefinitions.map(line => ({ key: line.key, label: line.label, quantity: '', rate: '', ...(line.multiplierLabel ? { multiplier: '' as const } : {}) })));
    setPeriod(kind === 'home_office_day' ? 'year' : 'month');
    setCapUnits(''); setCapAmount(''); setReviewed(false); setError('');
    hydrated.current = null;
  }, [kind]);

  // Vorhandenen Homeoffice-Jahresposten wie bisher zum Aktualisieren laden.
  useEffect(() => {
    if (!entriesReady || !existingYearEntry) return;
    const key = `${existingYearEntry.id}:${existingYearEntry.updatedAt ?? ''}`;
    if (hydrated.current === key) return;
    hydrated.current = key;
    const basis = parseAllowanceDayBasis(existingYearEntry.notes, year);
    const savedLine = existingYearEntry.allowanceDetails?.lines?.[0];
    let days: number | '' = '';
    if (basis) {
      setDayMethod(basis.mode); days = basis.days; setFrom(basis.from); setTo(basis.to);
      setSelectedWeekdays(basis.weekdays); setVacationDays(basis.vacationDays); setOtherDays(basis.otherDays);
    } else {
      const legacyCount = readLegacyAllowanceDayCount(existingYearEntry.notes, year, today);
      if (legacyCount !== null) days = legacyCount;
    }
    const parameters = readSavedParameters(existingYearEntry.notes, year);
    const rate = savedLine ? savedLine.rate : parameters?.rate ?? '';
    setLines([{ key: 'days', label: 'Tage', quantity: days, rate }]);
    setCapUnits(existingYearEntry.allowanceDetails?.capUnits ?? parameters?.maxDays ?? '');
    setCapAmount(existingYearEntry.allowanceDetails?.capAmount ?? parameters?.maxAmount ?? '');
    setSource(existingYearEntry.allowanceDetails?.source ?? parameters?.source ?? '');
  }, [entriesReady, existingYearEntry, today, year]);

  const markEdited = () => { setReviewed(false); setError(''); };

  // Homeoffice-Tage aus Wochen berechnen, begrenzt auf die gewählte Zuordnung und auf heute.
  const periodRange = period === 'month'
    ? { from: `${year}-${String(periodMonth).padStart(2, '0')}-01`, to: monthEndDate(year, periodMonth) }
    : { from: range.from, to: `${year}-12-31` };
  const weekly = useMemo(() => calculateAllowanceWorkdays({
    year, from, to, weekdays: selectedWeekdays,
    vacationDays: vacationDays === '' ? 0 : vacationDays, otherDays: otherDays === '' ? 0 : otherDays, today,
  }), [year, from, to, selectedWeekdays, vacationDays, otherDays, today]);
  const useWeekly = isHomeOffice && period !== 'date' && dayMethod === 'weekly';
  const effectiveLines = useWeekly && lines[0] ? [{ ...lines[0], quantity: weekly.error ? '' as const : weekly.days }, ...lines.slice(1)] : lines;
  const used = usedAllowanceTotals(entries, kind as EuerAllowanceKind, year, existingYearEntry?.id);
  const perUnitDraft: PerUnitDraft = {
    kind: kind as EuerAllowanceKind, year, period, month: periodMonth, date: periodDate, lines: effectiveLines, capUnits, capAmount, source,
    customLabel, usedUnits: used.units, usedAmount: used.amount,
    ...(useWeekly ? { from, to } : {}),
  };
  const perUnit = method === 'per_unit' ? calculatePerUnitDraft(perUnitDraft) : null;
  const split = useMemo(() => {
    if (method !== 'time_proportional' || !validMoney(annualAmount) || fromMonth > toMonth) return null;
    return splitAnnualAmount(Number(annualAmount), fromMonth, toMonth);
  }, [annualAmount, fromMonth, method, toMonth]);
  const currency = (amount: number) => formatCurrency(amount, locale, numberFormat, 'EUR');
  const label = incomeTax ? (customLabel.trim() || definition.label) : allowanceLabel(kind as EuerAllowanceKind, customLabel);

  // Prüfhinweise, die durch diesen Entwurf neu entstehen würden.
  const draftIssues = useMemo(() => {
    if (incomeTax || (kind === 'custom' && !customLabel.trim())) return [];
    const base: Parameters<typeof detectAllowanceIssues>[0] = { year, entries, series, recurringExpenses, runs, plans, formatAmount: currency };
    const before = new Set(detectAllowanceIssues(base).map(issue => issue.id));
    const draftDescription = method === 'per_unit' ? allowanceDescription(kind as EuerAllowanceKind, year, period, periodMonth, periodDate, customLabel) : `${label} ${year}`;
    let withDraft: typeof base;
    if (method === 'time_proportional' && split) {
      withDraft = { ...base, series: [...series, { id: 'entwurf', year, allowanceKind: kind as EuerAllowanceKind, description: draftDescription, annualAmount: Number(annualAmount), fromMonth, toMonth, cancelledAt: null, labelSuffix: 'neu' }] };
    } else if (method === 'per_unit' || method === 'one_time') {
      const date = method === 'one_time' ? singleDate : period === 'year' ? `${year}-12-31` : period === 'month' ? monthEndDate(year, periodMonth) : periodDate;
      const details = method === 'per_unit' ? { version: 1 as const, period, ...(useWeekly ? { from, to } : {}), units: perUnit?.rawUnits ?? 0, capUnits: capUnits === '' ? null : capUnits, capAmount: capAmount === '' ? null : capAmount } : { version: 1 as const, period: 'date' as const };
      const draftEntry: AllowanceEntryLike = { id: 'entwurf', labelSuffix: 'neu', entryType: 'expense', entryDate: date, description: draftDescription, category: 'allowance',
        amount: method === 'per_unit' ? perUnit?.amount ?? 0 : Number(singleAmount || 0), status: 'active', allowanceKind: kind as EuerAllowanceKind, allowanceMethod: method, allowanceDetails: details };
      withDraft = { ...base, entries: [...entries.filter(entry => entry.id !== existingYearEntry?.id), draftEntry] };
    } else return [];
    return detectAllowanceIssues(withDraft).filter(issue => !before.has(issue.id) || (existingYearEntry && issue.id.includes(existingYearEntry.id)));
    // currency ist von locale/numberFormat abhängig und stabil genug für die Anzeige.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [annualAmount, capAmount, capUnits, customLabel, entries, existingYearEntry, from, fromMonth, incomeTax, kind, label, method, perUnit?.amount, perUnit?.rawUnits, period, periodDate, periodMonth, plans, recurringExpenses, runs, series, singleAmount, singleDate, split, to, toMonth, useWeekly, year]);

  const savedSeries = series.filter(item => item.year === year);
  const savedEntries = entries.filter(entry => entry.category === 'allowance' && entry.status !== 'voided' && !entry.allowanceSeriesId && entry.entryType === 'expense');
  const bookedMonths = (item: EuerAllowanceSeries) => entries.filter(entry => entry.allowanceSeriesId === item.id && entry.status !== 'voided').length;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    if (disabled) return;
    if (kind === 'custom' && !customLabel.trim()) { setError('Bitte eine Bezeichnung eintragen.'); return; }
    if (incomeTax) {
      if (!label || !(typeof singleAmount === 'number' && singleAmount >= 0 && Number.isFinite(singleAmount))) { setError('Bitte Bezeichnung und Betrag eintragen.'); return; }
      if (singleDate && !singleDate.startsWith(`${year}-`)) { setError(`Das Zahlungsdatum muss in ${year} liegen.`); return; }
    } else if (!source.trim()) { setError('Bitte eine Quelle oder einen Verweis auf Ihre Aufstellung eintragen.'); return; }
    if (!reviewed) { setError('Bitte die Angaben und Berechnung bestätigen.'); return; }
    setSaving(true);
    try {
      if (incomeTax) {
        await onSaveIncomeTaxItem({ year, kind: kind as IncomeTaxItemKind, description: label, amount: Number(singleAmount), paidOn: singleDate || null, notes: source.trim() });
      } else if (method === 'time_proportional') {
        if (!split) { setError('Bitte Jahresbetrag und Zeitraum prüfen.'); return; }
        await onCreateSeries({ year, allowanceKind: kind as EuerAllowanceKind, description: `${label} ${year}`, annualAmount: Number(annualAmount), fromMonth, toMonth, source: source.trim() });
      } else if (method === 'per_unit') {
        if (duplicateYearEntries) { setError('Bitte zuerst die doppelten Homeoffice-Jahresposten bereinigen.'); return; }
        if (useWeekly && weekly.error) { setError(weekly.error); return; }
        const extraNotes: string[] = [];
        if (isHomeOffice && period === 'year') {
          const days = Number(effectiveLines[0]?.quantity || 0);
          const basis: AllowanceDayBasis = {
            version: 1, year, mode: useWeekly ? 'weekly' : 'annual', days,
            from: useWeekly ? from : range.from, to: useWeekly ? to : range.to, weekdays: useWeekly ? selectedWeekdays : [],
            vacationDays: useWeekly ? Number(vacationDays || 0) : 0, otherDays: useWeekly ? Number(otherDays || 0) : 0,
          };
          if (days > range.maxDays) { setError(`Bitte höchstens ${range.maxDays} Tage bis heute eintragen.`); return; }
          extraNotes.push(serializeAllowanceDayBasis(basis));
          extraNotes.push(`Berechnungswerte für ${year} (vom Nutzer erfasst): ${Number(lines[0]?.rate || 0).toFixed(2)} EUR je Tag; Tagesgrenze=${capUnits === '' ? 'keine' : capUnits}; Betragsgrenze=${capAmount === '' ? 'keine' : Number(capAmount).toFixed(2)} EUR; Quelle=${source.trim().replace(/\s+/g, ' ')}`);
        }
        if (period === 'date' && !periodDate.startsWith(`${year}-`)) { setError(`Das Datum muss in ${year} liegen.`); return; }
        const payload = buildPerUnitPayload({ ...perUnitDraft, extraNotes });
        if (!payload) { setError('Bitte Anzahl, Satz und optionale Grenzen prüfen. Der Betrag muss größer als 0 sein.'); return; }
        await onSave(payload, existingYearEntry?.id);
      } else {
        if (!validMoney(singleAmount) || !singleDate.startsWith(`${year}-`)) { setError(`Bitte Betrag und ein Datum in ${year} eintragen.`); return; }
        await onSave(buildOneTimePayload({ year, date: singleDate, amount: Number(singleAmount), label, basis: source }));
      }
      onClose();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Die Pauschale konnte nicht gespeichert werden.');
    } finally { setSaving(false); }
  };

  const cancelSaved = async (target: { series?: EuerAllowanceSeries; entry?: EuerEntry }) => {
    if (disabled) return;
    const title = target.series ? target.series.description : target.entry!.description;
    if (!await confirm({ title: 'Pauschale stornieren', message: `„${title}“ stornieren? Gebuchte Beträge bleiben im Änderungsverlauf erhalten.`, confirmText: 'Stornieren', isDestructive: true })) return;
    setBusyId(target.series?.id ?? target.entry!.id);
    setError('');
    try {
      if (target.series) await onCancelSeries(target.series); else await onRemoveEntry(target.entry!);
    } catch (cancelError) {
      setError(cancelError instanceof Error ? cancelError.message : 'Die Pauschale konnte nicht storniert werden.');
    } finally { setBusyId(null); }
  };

  const ended = (month: number) => monthEndDate(year, month) <= today;
  const bookedNow = split ? split.months.filter(item => ended(item.month)).map(item => item.month) : [];
  const laterMonths = split ? split.months.filter(item => !ended(item.month)).map(item => item.month) : [];
  const submitLabel = saving ? 'Speichern …' : incomeTax ? 'Posten speichern' : existingYearEntry && method === 'per_unit' ? 'Pauschale aktualisieren' : 'Pauschale speichern';

  return <DialogShell unsavedChangesGuard titleId="euer-allowance-dialog-title" icon={Calculator} title="Pauschale erfassen" description={`Steuerjahr ${year}`} onClose={onClose} onSubmit={submit} size="lg" fitContent footer={<DialogActions onCancel={onClose} cancelDisabled={saving} primaryLabel={submitLabel} primaryDisabled={disabled || duplicateYearEntries} hidePrimary={!canWrite} />}>
    <div className="space-y-4 pb-2">
      {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {!entriesReady && <p role="status" className="text-sm text-gray-600">EÜR-Buchungen werden geladen …</p>}
      {!canWrite && <p role="status" className="text-sm text-gray-600">Sie können die Angaben ansehen.</p>}

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm font-medium text-gray-700">Art
          <select value={kind} disabled={disabled} onChange={event => { setKind(event.target.value as DialogKind); setCustomLabel(''); }} className="form-input mt-1 w-full">
            <optgroup label="Betriebsausgaben (EÜR)">
              {ALLOWANCE_CATALOG.filter(item => item.scope === 'euer').map(item => <option key={item.kind} value={item.kind}>{item.label}</option>)}
            </optgroup>
            {canManagePrivate && <optgroup label="Nur für die Einkommensteuererklärung">
              {ALLOWANCE_CATALOG.filter(item => item.scope === 'income_tax').map(item => <option key={item.kind} value={item.kind}>{item.label}</option>)}
            </optgroup>}
          </select>
        </label>
        {(kind === 'custom' || incomeTax) && <label className="text-sm font-medium text-gray-700">Bezeichnung
          <input maxLength={180} value={customLabel} onChange={event => { setCustomLabel(event.target.value); markEdited(); }} disabled={disabled} placeholder={incomeTax ? definition.label : 'Name der Pauschale'} className="form-input mt-1 w-full" />
        </label>}
      </div>
      <p className="text-xs leading-5 text-gray-600"><span className="font-medium text-gray-700">Rechenweg:</span> {definition.calculation}</p>

      {incomeTax && <p className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700">Nicht Teil der EÜR. Der Posten erscheint getrennt unter „Nur für die Einkommensteuererklärung“ und ändert weder Gewinn noch Exporte.</p>}

      {kind === 'custom' && <div role="group" aria-label="Rechenweg" className="flex flex-wrap gap-2">
        {(['time_proportional', 'per_unit', 'one_time'] as const).map(option => <button key={option} type="button" aria-pressed={customMethod === option} disabled={disabled} onClick={() => { setCustomMethod(option); markEdited(); }} className={segmentClass(customMethod === option)}>{methodLabels[option]}</button>)}
      </div>}

      {!incomeTax && method === 'time_proportional' && <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="text-sm font-medium text-gray-700">Jahresbetrag<UnitField unit="€" className="mt-1"><LocalizedNumberInput minimumFractionDigits={2} locale={locale} numberFormat={numberFormat} value={annualAmount} onValueChange={value => { setAnnualAmount(value); markEdited(); }} min={0} disabled={disabled} placeholder="0,00" className="w-full text-right pr-8" /></UnitField></label>
          <label className="text-sm font-medium text-gray-700">Von<select value={fromMonth} disabled={disabled} onChange={event => { const value = Number(event.target.value); setFromMonth(value); if (value > toMonth) setToMonth(value); markEdited(); }} className="form-input mt-1 w-full">{Array.from({ length: 12 }, (_, index) => <option key={index + 1} value={index + 1}>{monthName(locale, index + 1)}</option>)}</select></label>
          <label className="text-sm font-medium text-gray-700">Bis<select value={toMonth} disabled={disabled} onChange={event => { setToMonth(Number(event.target.value)); markEdited(); }} className="form-input mt-1 w-full">{Array.from({ length: 12 }, (_, index) => <option key={index + 1} value={index + 1} disabled={index + 1 < fromMonth}>{monthName(locale, index + 1)}</option>)}</select></label>
        </div>
        {split ? <div className="rounded-lg border border-gray-200 p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2"><span className="text-sm text-gray-700">{split.monthCount} von 12 Monaten</span><strong className="text-lg text-gray-900">{currency(split.total)}</strong></div>
          <ul aria-label="Monatsaufteilung" className="mt-2 grid grid-cols-3 gap-x-3 gap-y-1 text-sm sm:grid-cols-6">
            {split.months.map(item => <li key={item.month} className={ended(item.month) ? 'text-gray-800' : 'text-gray-500'}><span className="block text-xs text-gray-500">{monthName(locale, item.month, 'short')}</span>{currency(item.amount)}</li>)}
          </ul>
          <p className="mt-2 text-xs leading-5 text-gray-600">
            {bookedNow.length > 0 && <>{formatMonthSet(bookedNow)} {bookedNow.length === 1 ? 'wird' : 'werden'} jetzt gebucht. </>}
            {laterMonths.length > 0 && <>{formatMonthSet(laterMonths)} {laterMonths.length === 1 ? 'erscheint' : 'erscheinen'} bis zum Monatsende als Prognose und {laterMonths.length === 1 ? 'kann' : 'können'} danach gebucht werden.</>}
            {split.months.length > 1 && split.months.at(-1)!.amount !== split.months[0].amount && ' Restcent im letzten Monat.'}
          </p>
        </div> : <p className="text-xs text-gray-500">Monatsanteil = Jahresbetrag ÷ 12. Monate ohne Voraussetzungen über den Zeitraum ausschließen.</p>}
      </div>}

      {!incomeTax && method === 'per_unit' && <div className="space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <div role="group" aria-label="Zuordnung" className="flex flex-wrap gap-2">
            {(['year', 'month', 'date'] as const).map(option => <button key={option} type="button" aria-pressed={period === option} disabled={disabled} onClick={() => { setPeriod(option); if (option === 'date') setDayMethod('annual'); markEdited(); }} className={segmentClass(period === option)}>{option === 'year' ? 'Ganzes Jahr' : option === 'month' ? 'Monat' : 'Datum'}</button>)}
          </div>
          {period === 'month' && <select aria-label="Monat" value={periodMonth} disabled={disabled} onChange={event => { const value = Number(event.target.value); setPeriodMonth(value); setFrom(`${year}-${String(value).padStart(2, '0')}-01`); setTo(monthEndDate(year, value) < today ? monthEndDate(year, value) : today); markEdited(); }} className="form-input min-h-10 w-40">{Array.from({ length: 12 }, (_, index) => <option key={index + 1} value={index + 1}>{monthName(locale, index + 1)}</option>)}</select>}
          {period === 'date' && <input aria-label="Datum" type="date" value={periodDate} min={`${year}-01-01`} max={`${year}-12-31`} disabled={disabled} onChange={event => { setPeriodDate(event.target.value); markEdited(); }} className="form-input min-h-10 w-44" />}
        </div>
        {duplicateYearEntries && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">Für {year} gibt es mehrere Homeoffice-Jahresposten. Bitte zuerst unten einen stornieren.</p>}
        {existingYearEntry && <p className="text-xs text-gray-600">Gespeicherter Jahresposten: {currency(existingYearEntry.amount)} · wird beim Speichern aktualisiert.</p>}
        {isHomeOffice && period !== 'date' && <div role="group" aria-label="Tagesanzahl ermitteln" className="flex flex-wrap gap-2">
          <button type="button" aria-pressed={dayMethod === 'annual'} disabled={disabled} onClick={() => { if (dayMethod === 'weekly' && !weekly.error) setLines(current => current.map((line, index) => index === 0 ? { ...line, quantity: weekly.days } : line)); setDayMethod('annual'); markEdited(); }} className={segmentClass(dayMethod === 'annual')}>Anzahl eingeben</button>
          <button type="button" aria-pressed={dayMethod === 'weekly'} disabled={disabled} onClick={() => { setDayMethod('weekly'); setFrom(periodRange.from); setTo(periodRange.to < today ? periodRange.to : today < periodRange.from ? periodRange.from : today); markEdited(); }} className={segmentClass(dayMethod === 'weekly')}>Mit Wochen berechnen</button>
        </div>}
        {useWeekly && <div className="space-y-3 rounded-lg border border-gray-200 p-3 sm:p-4">
          <div className="grid grid-cols-2 gap-3">
            <label className="min-w-0 text-sm font-medium text-gray-700">Von<input type="date" value={from} min={periodRange.from} max={periodRange.to} disabled={disabled} onChange={event => { setFrom(event.target.value); markEdited(); }} className="form-input mt-1 w-full min-w-0" /></label>
            <label className="min-w-0 text-sm font-medium text-gray-700">Bis<input type="date" value={to} min={from} max={periodRange.to} disabled={disabled} onChange={event => { setTo(event.target.value); markEdited(); }} className="form-input mt-1 w-full min-w-0" /></label>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-sm font-medium text-gray-700">Tage pro KW<select value={selectedWeekdays.length} disabled={disabled} onChange={event => { setSelectedWeekdays(weekdays.slice(0, Number(event.target.value)).map(day => day.value)); markEdited(); }} className="form-input mt-1 w-full">{!selectedWeekdays.length && <option value={0}>Auswählen</option>}{weekdays.map((_, index) => <option key={index + 1} value={index + 1}>{index + 1} {index === 0 ? 'Tag' : 'Tage'}</option>)}</select></label>
            <label className="text-sm font-medium text-gray-700">Urlaubstage<LocalizedNumberInput locale={locale} numberFormat={numberFormat} inputMode="numeric" value={vacationDays} onValueChange={value => { setVacationDays(value); markEdited(); }} min={0} disabled={disabled} className="mt-1 w-full" /></label>
            <label className="text-sm font-medium text-gray-700">Weitere freie Tage<LocalizedNumberInput locale={locale} numberFormat={numberFormat} inputMode="numeric" value={otherDays} onValueChange={value => { setOtherDays(value); markEdited(); }} min={0} disabled={disabled} className="mt-1 w-full" /></label>
          </div>
          <details className="text-xs text-gray-600"><summary className="cursor-pointer py-1">Wochentage anpassen · {weekdays.filter(day => selectedWeekdays.includes(day.value)).map(day => day.label).join(', ') || 'keine'}</summary><div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Wochentage">{weekdays.map(day => <button key={day.value} type="button" aria-pressed={selectedWeekdays.includes(day.value)} disabled={disabled} onClick={() => { setSelectedWeekdays(current => current.includes(day.value) ? current.filter(value => value !== day.value) : [...current, day.value]); markEdited(); }} className={`min-h-10 min-w-10 rounded-lg border px-2 font-medium ${selectedWeekdays.includes(day.value) ? 'border-primary-custom bg-primary-light-custom text-gray-900' : 'border-gray-300 text-gray-700'}`}>{day.label}</button>)}</div></details>
          {weekly.error ? <p role="alert" className="text-sm text-red-700">{weekly.error}</p> : <p role="status" className="text-sm text-gray-700">{weekly.baseDays} Arbeitstage − {Number(vacationDays || 0)} Urlaub − {Number(otherDays || 0)} weitere freie Tage = <strong>{weekly.days} Tage</strong></p>}
        </div>}
        {lines.map((line, index) => {
          const lineDefinition = (kind === 'custom' ? getAllowanceDefinition('custom')! : definition).lines.find(item => item.key === line.key);
          const update = (patch: Partial<AllowanceLineDraft>) => { setLines(current => current.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item)); markEdited(); };
          return <div key={line.key} className={`grid gap-3 ${line.multiplier === undefined ? 'sm:grid-cols-2' : 'sm:grid-cols-3'}`}>
            {!(useWeekly && index === 0) && <label className="text-sm font-medium text-gray-700">{kind === 'custom' ? 'Anzahl' : line.label}<LocalizedNumberInput locale={locale} numberFormat={numberFormat} value={line.quantity} onValueChange={value => update({ quantity: value })} min={0} disabled={disabled} placeholder="0" className="mt-1 w-full" /></label>}
            {useWeekly && index === 0 && <p className="self-end pb-2 text-sm text-gray-700">{line.label}: <strong>{weekly.error ? '–' : weekly.days}</strong></p>}
            {line.multiplier !== undefined && <label className="text-sm font-medium text-gray-700">{lineDefinition?.multiplierLabel}<LocalizedNumberInput locale={locale} numberFormat={numberFormat} value={line.multiplier} onValueChange={value => update({ multiplier: value })} min={0} disabled={disabled} placeholder="0" className="mt-1 w-full" /></label>}
            <label className="text-sm font-medium text-gray-700">{(lineDefinition?.rateLabel || 'Satz').replace(/\s*\(EUR\)/, '')}<UnitField unit="€" className="mt-1"><LocalizedNumberInput minimumFractionDigits={2} locale={locale} numberFormat={numberFormat} value={line.rate} onValueChange={value => update({ rate: value })} min={0} disabled={disabled} placeholder="0,00" className="w-full text-right pr-8" /></UnitField></label>
          </div>;
        })}
        {(definition.capUnitsLabel || definition.capAmount) && <details className="text-sm text-gray-600"><summary className="cursor-pointer py-1">Optionale Jahresgrenzen{capUnits !== '' || capAmount !== '' ? ' · gesetzt' : ''}</summary><div className="mt-2 grid gap-3 sm:grid-cols-2">
          {definition.capUnitsLabel && <label className="text-sm font-medium text-gray-700">{definition.capUnitsLabel}<LocalizedNumberInput locale={locale} numberFormat={numberFormat} inputMode="numeric" value={capUnits} onValueChange={value => { setCapUnits(value); markEdited(); }} min={0} disabled={disabled} placeholder="Keine Grenze" className="mt-1 w-full" /></label>}
          {definition.capAmount && <label className="text-sm font-medium text-gray-700">Höchstbetrag im Jahr <UnitField unit="€" className="mt-1"><LocalizedNumberInput minimumFractionDigits={2} locale={locale} numberFormat={numberFormat} value={capAmount} onValueChange={value => { setCapAmount(value); markEdited(); }} min={0} disabled={disabled} placeholder="Keine Grenze" className="w-full text-right pr-8" /></UnitField></label>}
          <p className="text-xs text-gray-500 sm:col-span-2">Grenzen gelten über alle Posten dieser Art in {year}. Bereits erfasst: {used.units > 0 ? `${used.units} Einheiten, ` : ''}{currency(used.amount)}.</p>
        </div></details>}
        <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg bg-primary-light-custom px-4 py-3">
          <span className="text-sm text-gray-700">{perUnit ? `${perUnit.cappedByUnits ? `${perUnit.countedUnits} von ${perUnit.rawUnits}` : perUnit.rawUnits} ${isHomeOffice ? 'Tage' : 'Einheiten'}${perUnit.cappedByAmount ? ' · Höchstbetrag erreicht' : perUnit.cappedByUnits ? ' · Jahresgrenze erreicht' : ''}` : 'Betrag'}</span>
          <strong className="text-xl text-gray-900">{perUnit ? currency(perUnit.amount) : '—'}</strong>
        </div>
      </div>}

      {(incomeTax || method === 'one_time') && <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm font-medium text-gray-700">Betrag<UnitField unit="€" className="mt-1"><LocalizedNumberInput minimumFractionDigits={2} locale={locale} numberFormat={numberFormat} value={singleAmount} onValueChange={value => { setSingleAmount(value); markEdited(); }} min={0} disabled={disabled} placeholder="0,00" className="w-full text-right pr-8" /></UnitField></label>
        <label className="text-sm font-medium text-gray-700">{incomeTax ? 'Gezahlt am (optional)' : 'Datum'}<input type="date" value={singleDate} min={`${year}-01-01`} max={`${year}-12-31`} disabled={disabled} onChange={event => { setSingleDate(event.target.value); markEdited(); }} className="form-input mt-1 w-full" /></label>
      </div>}

      {draftIssues.length > 0 && <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
        <p className="font-medium">Bitte prüfen</p>
        <ul className="mt-1 list-disc space-y-1 pl-5">{draftIssues.map(issue => <li key={issue.id}>{issue.message}</li>)}</ul>
        <p className="mt-1 text-xs text-amber-800">Sie können trotzdem speichern.</p>
      </div>}

      <label className="block text-sm font-medium text-gray-700">{incomeTax ? 'Notiz (optional)' : method === 'one_time' ? 'Berechnungsgrundlage' : 'Quelle / eigene Aufstellung'}
        <input value={source} onChange={event => { setSource(event.target.value); markEdited(); }} maxLength={1000} disabled={disabled} placeholder={incomeTax ? 'z. B. Beleg oder Bescheinigung' : 'Verweis zu Werten und Nachweis'} className="form-input mt-1 w-full" />
      </label>



      <label className="flex items-start gap-2 text-sm text-gray-700"><input type="checkbox" checked={reviewed} onChange={event => setReviewed(event.target.checked)} disabled={disabled} className="mt-1 h-4 w-4 shrink-0 accent-primary-custom" /><span>Angaben, Berechnung und steuerliche Voraussetzungen selbst geprüft.</span></label>

      {(savedSeries.length > 0 || savedEntries.length > 0) && <details className="text-sm text-gray-700">
        <summary className="cursor-pointer py-1 text-gray-600">Erfasste Pauschalen {year} ({savedSeries.filter(item => !item.cancelledAt).length + savedEntries.length})</summary>
        <ul className="mt-2 divide-y divide-gray-100 rounded-lg border border-gray-200">
          {savedSeries.map(item => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <span className="min-w-0"><span className="font-medium">{item.description}</span><span className="block text-xs text-gray-500">{item.cancelledAt ? 'Storniert' : `Zeitanteilig · ${formatMonthSet(Array.from({ length: item.toMonth - item.fromMonth + 1 }, (_, index) => item.fromMonth + index))} · ${bookedMonths(item)} von ${item.toMonth - item.fromMonth + 1} Monaten gebucht`}</span></span>
            <span className="flex items-center gap-3"><span>{currency(splitAnnualAmount(item.annualAmount, item.fromMonth, item.toMonth).total)}</span>{canWrite && !item.cancelledAt && <button type="button" onClick={() => void cancelSaved({ series: item })} disabled={disabled} className="text-xs font-medium text-red-700 underline disabled:opacity-50">{busyId === item.id ? 'Wird storniert …' : 'Stornieren'}</button>}</span>
          </li>)}
          {savedEntries.map(entry => <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <span className="min-w-0"><span className="font-medium">{entry.description}</span><span className="block text-xs text-gray-500">{entry.allowanceMethod ? methodLabels[entry.allowanceMethod] : 'Ohne Rechenweg'} · {String(entry.entryDate).slice(8, 10)}.{String(entry.entryDate).slice(5, 7)}.</span></span>
            <span className="flex items-center gap-3"><span>{currency(entry.amount)}</span>{canWrite && <button type="button" onClick={() => void cancelSaved({ entry })} disabled={disabled} className="text-xs font-medium text-red-700 underline disabled:opacity-50">{busyId === entry.id ? 'Wird storniert …' : 'Stornieren'}</button>}</span>
          </li>)}
        </ul>
      </details>}

      <details className="text-xs leading-5 text-gray-500"><summary className="cursor-pointer py-1">Hinweis und Quellen</summary>
        <p className="mt-1">{definition.hint}</p>
        <p className="mt-1">SoloOffice verwendet Ihre Angaben, liefert keine gesetzlichen Werte vor und prüft keinen steuerlichen Anspruch. Pauschalen werden ohne Umsatzsteuer gespeichert. Bewahren Sie Ihre Aufstellung auf.</p>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">{definition.sources.map(item => <a key={item.url} href={item.url} target="_blank" rel="noreferrer" className="text-primary-custom underline">{item.label}</a>)}</div>
      </details>
    </div>
  </DialogShell>;
}
