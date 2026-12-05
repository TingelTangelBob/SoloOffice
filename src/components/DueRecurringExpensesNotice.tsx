import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CalendarClock, Check, SkipForward } from 'lucide-react';
import type { RecurringExpenseRun } from '../types/finance';
import { financeApi } from '../services/financeApi';
import { useAuth } from '../context/AuthContext';
import { useCompany } from '../context/CompanyContext';
import { calendarToday } from '../../backend/shared/calendarToday.js';
import { formatCurrency, formatDate } from '../utils/formatters';
import { HintPanel } from './HintPanel';

interface Props {
  onBooked: () => void;
  /** Meldet, dass der Ladevorgang abgeschlossen ist, damit die Seite erst danach aufbaut. */
  onSettled?: () => void;
  onActiveChange?: (active: boolean) => void;
}

export function DueRecurringExpensesNotice({ onBooked, onSettled, onActiveChange }: Props) {
  const { workspace, can } = useAuth();
  const { company } = useCompany();
  const timeZone = company?.timeZone;
  const today = useCallback(() => calendarToday(timeZone), [timeZone]);
  const workspaceId = workspace?.id ?? null;
  const canWrite = can('data.write');
  const [dueRuns, setDueRuns] = useState<RecurringExpenseRun[]>([]);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const [paidDates, setPaidDates] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [generationError, setGenerationError] = useState('');
  const version = useRef(0);
  const generatedWorkspaces = useRef(new Set<string>());
  const activeWorkspace = useRef(workspaceId);
  const onBookedRef = useRef(onBooked);
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  activeWorkspace.current = workspaceId;
  onBookedRef.current = onBooked;
  const locale = company?.locale || 'de-DE';

  const load = useCallback(async () => {
    const current = ++version.current;
    if (!workspaceId) { setDueRuns([]); setNames(new Map()); onSettledRef.current?.(); return; }
    try {
      const [runs, expenses] = await Promise.all([financeApi.getRuns(undefined, true), financeApi.getExpenses()]);
      if (version.current !== current || activeWorkspace.current !== workspaceId) return;
      const businessIds = new Set(expenses.filter(item => item.scope === 'business').map(item => item.id));
      setNames(new Map(expenses.filter(item => item.scope === 'business').map(item => [item.id, item.name])));
      setDueRuns(runs.filter(run => run.status === 'planned' && run.dueDate <= today() && (run.scope === 'business' || (!run.scope && businessIds.has(run.expenseId)))));
      setError('');
    } catch (e) { if (version.current === current && activeWorkspace.current === workspaceId) setError(e instanceof Error ? e.message : 'Fällige Fixkosten konnten nicht geladen werden.'); }
    finally { if (version.current === current) onSettledRef.current?.(); }
  }, [workspaceId, today]);

  useLayoutEffect(() => {
    setDueRuns([]); setNames(new Map()); setPaidDates({}); setError(''); setGenerationError(''); setBusy('');
    if (!workspaceId) { onSettledRef.current?.(); return; }
    let cancelled = false;
    const ensureRuns = async () => {
      if (canWrite && !generatedWorkspaces.current.has(workspaceId)) {
        generatedWorkspaces.current.add(workspaceId);
        try {
          const generated = await financeApi.generateRuns(today());
          if (cancelled || activeWorkspace.current !== workspaceId) return;
          if (generated.some(run => run.status === 'confirmed' && run.scope === 'business')) onBookedRef.current();
        } catch (e) {
          generatedWorkspaces.current.delete(workspaceId);
          if (!cancelled && activeWorkspace.current === workspaceId) setGenerationError(e instanceof Error ? e.message : 'Fälligkeiten konnten nicht aktualisiert werden.');
        }
      }
      if (!cancelled && activeWorkspace.current === workspaceId) await load();
    };
    void ensureRuns();
    return () => { cancelled = true; version.current += 1; };
  }, [workspaceId, canWrite, load, today]);

  useEffect(() => {
    const refresh = () => { void load(); };
    window.addEventListener('solooffice-finance-changed', refresh);
    return () => window.removeEventListener('solooffice-finance-changed', refresh);
  }, [load]);

  const setPaid = async (run: RecurringExpenseRun) => {
    const paidOn = paidDates[run.id] || today();
    if (paidOn > today()) { setError('Das Zahlungsdatum darf nicht in der Zukunft liegen.'); return; }
    const targetWorkspace = workspaceId;
    setBusy(run.id); setError('');
    try {
      await financeApi.confirmRun(run.id, paidOn);
      if (activeWorkspace.current !== targetWorkspace) return;
      await load(); onBookedRef.current();
    } catch (e) { if (activeWorkspace.current === targetWorkspace) setError(e instanceof Error ? e.message : 'Die Fixkostenbuchung konnte nicht bestätigt werden.'); }
    finally { if (activeWorkspace.current === targetWorkspace) setBusy(''); }
  };
  const skip = async (run: RecurringExpenseRun) => {
    const targetWorkspace = workspaceId;
    setBusy(run.id); setError('');
    try { await financeApi.skipRun(run.id); if (activeWorkspace.current === targetWorkspace) await load(); }
    catch (e) { if (activeWorkspace.current === targetWorkspace) setError(e instanceof Error ? e.message : 'Die Fälligkeit konnte nicht übersprungen werden.'); }
    finally { if (activeWorkspace.current === targetWorkspace) setBusy(''); }
  };
  const retryGeneration = async () => {
    if (!workspaceId || !canWrite || busy) return;
    const targetWorkspace = workspaceId; setBusy('generate'); setGenerationError('');
    try { const generated = await financeApi.generateRuns(today()); if (activeWorkspace.current === targetWorkspace) { await load(); if (generated.some(run => run.status === 'confirmed' && run.scope === 'business')) onBookedRef.current(); } }
    catch (e) { if (activeWorkspace.current === targetWorkspace) setGenerationError(e instanceof Error ? e.message : 'Fälligkeiten konnten nicht aktualisiert werden.'); }
    finally { if (activeWorkspace.current === targetWorkspace) setBusy(''); }
  };
  const active = Boolean(dueRuns.length || error || generationError);
  useEffect(() => { onActiveChange?.(active); }, [active, onActiveChange]);
  if (!active) return null;
  return <HintPanel icon={CalendarClock} tone="warning" title="Fällige Fixkosten" count={dueRuns.length || undefined}>
    {dueRuns.length > 0 && <p className="py-2 text-sm text-gray-700">Erst „Als bezahlt buchen“ übernimmt den Betrag als EÜR-Ausgabe.</p>}
    {generationError && <div className="flex flex-wrap items-center gap-2 py-2"><p role="alert" className="text-sm text-red-700">{generationError}</p><button type="button" disabled={Boolean(busy)} onClick={() => void retryGeneration()} className="action-button">Fälligkeiten aktualisieren</button></div>}
    {error && <p role="alert" className="py-2 text-sm text-red-700">{error}</p>}
    <ul className="divide-y divide-gray-200">{dueRuns.map(run => <li key={run.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
      <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium text-gray-900">{run.name || names.get(run.expenseId) || 'Fixkosten'}</p><p className="text-xs text-gray-500">Fällig {formatDate(run.dueDate, locale, company?.dateFormat)} · {formatCurrency(run.amountGross, locale, company?.numberFormat, company?.currency || 'EUR')}</p></div>
      {canWrite && <div className="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto sm:shrink-0">
        <input type="date" aria-label="Zahlungsdatum" max={today()} value={paidDates[run.id] || today()} onChange={event => setPaidDates(current => ({ ...current, [run.id]: event.target.value }))} className="form-input form-input-compact min-h-9 w-36 text-xs" />
        <button type="button" disabled={Boolean(busy)} onClick={() => void setPaid(run)} className="action-button whitespace-nowrap"><Check className="h-4 w-4" />Als bezahlt buchen</button>
        <button type="button" disabled={Boolean(busy)} onClick={() => void skip(run)} className="action-button whitespace-nowrap"><SkipForward className="h-4 w-4" />Überspringen</button>
      </div>}
    </li>)}</ul>
  </HintPanel>;
}
