import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowRight, FileDown, FilePlus2, RotateCcw } from 'lucide-react';
import { useFeedback } from '../../context/FeedbackContext';
import { useInvoices } from '../../context/InvoiceContext';
import { coursesApi, type ContributionPreview, type ContributionRun } from '../../services/coursesApi';
import { VAT_MODES, bankDayAfter, collectionDateError, contributionInvoices, periodLabel, type ContributionLine } from '../../../backend/shared/courses/index.js';
import { csvFileName, downloadCsv } from '../../utils/csvExport';
import { EmptyState } from '../EmptyState';
import { LocalizedDateInput } from '../LocalizedDateInput';
import { Notice } from '../Notice';
import { StatusBadge } from '../StatusBadge';
import { TableSkeleton } from '../TableSkeleton';
import { cardClass, errorText, inputClass, useCourseFormat, type CourseTabProps } from './courseFormat';
import { CentsInput, Field } from './courseUi';

const monthOptions = (today: string) => Array.from({ length: 14 }, (_, index) => {
  const date = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - index, 1));
  return date.toISOString().slice(0, 7);
});

export function ContributionsTab({ data, writable, onNavigate }: CourseTabProps) {
  const { confirm, notify } = useFeedback();
  const { refreshInvoices } = useInvoices();
  const { locale, company, money } = useCourseFormat();
  const [period, setPeriod] = useState(data.today.slice(0, 7));
  const [preview, setPreview] = useState<ContributionPreview | null>(null);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [amounts, setAmounts] = useState<Record<string, number>>({});
  const [issueDate, setIssueDate] = useState(data.today);
  const [debit, setDebit] = useState(false);
  const [collectionDate, setCollectionDate] = useState(() => bankDayAfter(data.today, 7));
  const [result, setResult] = useState<ContributionRun | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try { setPreview(await coursesApi.contributions(period)); setError(''); } catch (loadError) { setPreview({ period, creditorId: null, lines: [] }); setError(errorText(loadError)); }
  }, [period]);
  useEffect(() => { setPreview(null); setExcluded(new Set()); setAmounts({}); void load(); }, [load]);

  const lines = useMemo(() => preview?.lines ?? [], [preview]);
  const open = lines.filter(line => !line.charge);
  const selected = open.filter(line => !excluded.has(line.enrollmentId)).map(line => ({ ...line, amountCents: amounts[line.enrollmentId] ?? line.amountCents }));
  const drafts = contributionInvoices(selected, period);
  const total = selected.reduce((sum, line) => sum + line.amountCents, 0);
  const canDebit = Boolean(preview?.creditorId) && open.some(line => line.directDebit);
  const dateProblem = debit && canDebit ? collectionDateError(collectionDate, data.today) : null;
  const ready = writable && selected.length > 0 && selected.every(line => line.amountCents > 0) && Boolean(issueDate) && !dateProblem && !busy;
  const toggle = (id: string) => setExcluded(current => { const next = new Set(current); if (!next.delete(id)) next.add(id); return next; });

  const run = async () => {
    if (!await confirm({ title: `${periodLabel(period)} abrechnen?`, message: `Es ${drafts.length === 1 ? 'entsteht eine Rechnung' : `entstehen ${drafts.length} Rechnungen`} über zusammen ${money(total)} als Entwurf. Verschickt wird noch nichts.`, confirmText: 'Entwürfe erstellen' })) return;
    setBusy(true); setError('');
    try {
      const outcome = await coursesApi.runContributions({ period, issueDate, collectionDate: debit && canDebit ? collectionDate : null, lines: selected.map(({ enrollmentId, amountCents }) => ({ enrollmentId, amountCents })) });
      setResult(outcome);
      await Promise.all([load(), refreshInvoices()]);
    } catch (runError) { setError(errorText(runError)); } finally { setBusy(false); }
  };
  const release = async (line: ContributionLine) => {
    if (!await confirm({ title: 'Beitrag wieder freigeben?', message: `Die Rechnung ${line.charge!.invoiceNumber} ist per Gutschrift korrigiert. Danach können Sie den Beitrag neu abrechnen.`, confirmText: 'Freigeben' })) return;
    try { await coursesApi.releaseCharge(line.charge!.id); await load(); } catch (releaseError) { notify({ variant: 'error', message: errorText(releaseError) }); }
  };
  const exportCsv = () => downloadCsv(csvFileName(`beitraege-${period}`), lines, [
    { header: 'Teilnehmer', value: line => line.participantName }, { header: 'Gruppe', value: line => line.groupName }, { header: 'Zahler', value: line => line.customerName },
    { header: 'Beitrag', value: line => line.amountCents / 100, decimals: 2 }, { header: 'Rechnung', value: line => line.charge?.invoiceNumber ?? '' },
  ]);
  const state = (line: ContributionLine) => line.charge
    ? <span className="inline-flex flex-wrap items-center justify-end gap-2"><StatusBadge tone={line.charge.credited ? 'amber' : 'emerald'} label={line.charge.credited ? `${line.charge.invoiceNumber} storniert` : `${line.charge.invoiceNumber}`} />{line.charge.credited && writable && <button type="button" className="action-button" onClick={() => void release(line)}><RotateCcw className="h-4 w-4" />Freigeben</button>}</span>
    : line.directDebit ? <StatusBadge tone="blue" label="Lastschrift" /> : <StatusBadge tone="gray" label="Überweisung" />;
  const sub = (line: ContributionLine) => [line.groupName, line.customerName !== line.participantName && line.customerName].filter(Boolean).join(' · ');

  return <div className="space-y-5">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <Field label="Monat" className="w-48"><select value={period} onChange={event => { setPeriod(event.target.value); setResult(null); }} className={inputClass}>{monthOptions(data.today).map(item => <option key={item} value={item}>{periodLabel(item)}</option>)}</select></Field>
      {lines.length > 0 && <button type="button" onClick={exportCsv} className="action-button"><FileDown className="h-4 w-4" />Als CSV</button>}
    </div>
    {error && <Notice variant="error" onDismiss={() => setError('')}>{error}</Notice>}
    {result && <Notice variant={result.failed.length ? 'warning' : 'success'} onDismiss={() => setResult(null)}
      title={result.invoices.length === 1 ? 'Eine Rechnung liegt als Entwurf bereit' : `${result.invoices.length} Rechnungen liegen als Entwurf bereit`}
      action={result.invoices.length ? <button type="button" className="action-button" onClick={() => onNavigate('invoices', 'draft')}>Entwürfe öffnen<ArrowRight className="h-4 w-4" /></button> : undefined}>
      {result.failed.length ? <ul className="list-disc pl-5">{result.failed.map(item => <li key={item.customerName}>{item.customerName}: {item.error}</li>)}</ul> : 'Prüfen und versenden Sie die Entwürfe unter „Rechnungen“. Danach lassen sich Lastschriften einreichen.'}
    </Notice>}
    {!preview ? <TableSkeleton rows={5} columns={3} label="Beiträge werden geladen …" className={cardClass} />
      : !lines.length ? <EmptyState variant="invoices" title={`Keine Beiträge im ${periodLabel(period)}`} description="Beiträge entstehen aus festen Plätzen in Gruppen mit einem Beitrag." />
      : <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <section className={cardClass} aria-label="Beiträge">
          <ul className="divide-y divide-gray-100">{lines.map(line => {
            const picked = !line.charge && !excluded.has(line.enrollmentId);
            return <li key={line.enrollmentId} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
              <label className={`flex min-h-11 min-w-0 flex-1 basis-48 items-center gap-3 ${line.charge ? '' : 'cursor-pointer'}`}>
                <input type="checkbox" className="h-5 w-5 shrink-0" checked={picked} disabled={Boolean(line.charge) || !writable} onChange={() => toggle(line.enrollmentId)} />
                <span className="min-w-0"><span className={`block truncate text-sm font-medium ${line.charge ? 'text-gray-500' : 'text-gray-900'}`}>{line.participantName}</span><span className="block truncate text-xs text-gray-500">{sub(line)}</span></span>
              </label>
              <span className="flex flex-wrap items-center justify-end gap-3">{state(line)}
                {line.charge ? <span className="w-28 text-right text-sm tabular-nums text-gray-500">{money(line.amountCents)}</span>
                  : <CentsInput className="w-28" aria-label={`Beitrag für ${line.participantName}, ${line.groupName}`} disabled={!writable || !picked} value={amounts[line.enrollmentId] ?? line.amountCents} onChange={value => setAmounts(current => ({ ...current, [line.enrollmentId]: value ?? 0 }))} />}
              </span>
            </li>;
          })}</ul>
        </section>
        <section className={`${cardClass} !overflow-visible p-4 xl:sticky xl:top-4`} aria-label="Abrechnung">
          {open.length === 0 ? <p className="text-sm text-gray-600">Dieser Monat ist vollständig abgerechnet.</p> : <div className="space-y-4">
            <dl className="space-y-1.5 text-sm">
              <div className="flex justify-between gap-3"><dt className="text-gray-600">Beiträge</dt><dd className="tabular-nums text-gray-900">{selected.length} von {open.length}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-gray-600">Rechnungen</dt><dd className="tabular-nums text-gray-900">{drafts.length}</dd></div>
              <div className="flex justify-between gap-3 font-semibold text-gray-900"><dt>Summe</dt><dd className="tabular-nums">{money(total)}</dd></div>
              {[...new Set(selected.map(line => line.vatMode))].map(mode => <div key={mode} className="text-xs text-gray-500">{VAT_MODES[mode].label}</div>)}
            </dl>
            <Field label="Rechnungsdatum"><LocalizedDateInput required value={issueDate} onChange={setIssueDate} disabled={!writable} locale={locale} dateFormat={company?.dateFormat} className={inputClass} /></Field>
            {canDebit ? <div>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium text-gray-700"><input type="checkbox" className="h-5 w-5" checked={debit} disabled={!writable} onChange={() => setDebit(value => !value)} />Einzug ankündigen</label>
              {debit && <Field label="Einzugstermin" hint={dateProblem ? <span className="text-red-600">{dateProblem}</span> : 'Der Hinweis steht auf Rechnungen von Zahlern mit Mandat und ist zugleich deren Fälligkeit.'}><LocalizedDateInput required value={collectionDate} onChange={setCollectionDate} locale={locale} dateFormat={company?.dateFormat} className={inputClass} /></Field>}
            </div> : <p className="text-xs text-gray-500">Für den Einzug per Lastschrift hinterlegen Sie unter „Lastschriften“ Gläubiger-ID und Mandate.</p>}
            <button type="button" disabled={!ready} onClick={() => void run()} className="btn-primary inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold text-white transition hover:brightness-90 disabled:cursor-not-allowed disabled:opacity-50"><FilePlus2 className="h-4 w-4" />{busy ? 'Entwürfe entstehen …' : 'Entwürfe erstellen'}</button>
          </div>}
        </section>
      </div>}
  </div>;
}
