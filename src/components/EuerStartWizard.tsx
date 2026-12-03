import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowLeft, ArrowRight, Check, CheckCheck, CheckCircle2, FileSpreadsheet, Landmark, Link2, Loader2, Undo2, Upload } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useCompany } from '../context/CompanyContext';
import { useFeedback } from '../context/FeedbackContext';
import { apiService } from '../services/api';
import type { EuerEntry, EuerEntryCategory, Invoice, Receipt } from '../types';
import { buildManualBankPayload, buildReceiptPaymentPayload, bankPaymentNote } from '../utils/bankBooking';
import { type BankTransaction, parseBankStatement, suggestBankMatches, type BankSuggestion } from '../utils/bankStatement';
import { EUER_START_STEPS, type EuerStartDecision, type EuerStartState, euerStartProgress, readEuerStart, writeEuerStart } from '../utils/euerStart';
import { formatCurrency, formatDate } from '../utils/formatters';
import { parseImportFile } from '../utils/importParser';
import { FileDropZone } from './FileDropZone';
import { ImportStepIllustration, type ImportIllustrationStep } from './ImportStepIllustration';
import { PageHeader } from './PageHeader';
import { registerNavigationGuard } from '../utils/navigationGuard';

interface EuerStartWizardProps {
  onNavigate: (page: string, filter?: string, searchTerm?: string, invoiceId?: string) => void;
}

type Filter = 'open' | 'done' | 'all';
type SortMode = 'date' | 'name' | 'group' | 'amount';

const SORT_LABELS: Array<[SortMode, string]> = [['date', 'Nach Datum'], ['name', 'Nach Name'], ['group', 'Nach Name gruppiert'], ['amount', 'Nach Betrag']];

/** Schlüssel, unter dem ähnliche Abbuchungen zusammenfallen: Gegenstelle ohne Ziffern und Satzzeichen, sonst Anfang des Verwendungszwecks. */
function similarityKey(transaction: BankTransaction): string {
  const source = transaction.counterparty.trim() || transaction.purpose.trim().split(/\s+/).slice(0, 2).join(' ');
  return source.toLowerCase().replace(/[\d.,;:/\\*#_()-]+/g, ' ').replace(/\s+/g, ' ').trim() || 'ohne angabe';
}

const EXPENSE_CATEGORIES: Array<[EuerEntryCategory, string]> = [
  ['materials', 'Material und Waren'], ['office', 'Bürobedarf'], ['software', 'Software und Lizenzen'], ['telecommunications', 'Telefon und Internet'],
  ['travel', 'Reisekosten'], ['vehicle', 'Fahrzeugkosten'], ['marketing', 'Werbung und Marketing'], ['professional_services', 'Fremdleistungen'],
  ['insurance', 'Versicherungen'], ['bank_fees', 'Bankgebühren'], ['rent', 'Miete und Raumkosten'], ['memberships', 'Kammern und Verbände'], ['other_expense', 'Sonstige Betriebsausgaben'],
];
const INCOME_CATEGORIES: Array<[EuerEntryCategory, string]> = [['operating_income', 'Betriebseinnahmen'], ['other_income', 'Sonstige Einnahmen']];

interface ManualChoice { category: EuerEntryCategory; taxRate: number }

const remainingOf = (invoice: Invoice, paid: Map<string, number>) => Math.max(0, Math.round(Number(invoice.total || 0) * 100) - Math.round((paid.get(invoice.id) || 0) * 100)) / 100;

// Datum und Betrag beweisen keine Identität, helfen aber beim Erkennen möglicher Dubletten.
const possibleDuplicates = (transaction: BankTransaction, existingEntries: EuerEntry[]) => existingEntries.filter(entry =>
    (entry.status || 'active') === 'active'
      && entry.entryType === (transaction.amount > 0 ? 'income' : 'expense')
      && String(entry.entryDate).slice(0, 10) === transaction.date
      && Math.round(Math.abs(Number(entry.amount)) * 100) === Math.round(Math.abs(transaction.amount) * 100));

export function EuerStartWizard({ onNavigate }: EuerStartWizardProps) {
  const { company } = useCompany();
  const { workspace, can } = useAuth();
  const { confirm } = useFeedback();
  const workspaceId = workspace?.id ?? null;
  const canWrite = can('data.write');
  const locale = company.locale || 'de-DE';
  const smallBusiness = company.isSmallBusiness === true;
  const money = useCallback((amount: number) => formatCurrency(amount, locale, company.numberFormat, 'EUR'), [company.numberFormat, locale]);
  const thisYear = new Date().getFullYear();

  const [state, setStateRaw] = useState<EuerStartState | null>(() => readEuerStart(workspaceId));
  const [year, setYear] = useState(() => readEuerStart(workspaceId)?.year ?? thisYear);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [entries, setEntries] = useState<EuerEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [reading, setReading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [readInfo, setReadInfo] = useState('');
  const [storageFailed, setStorageFailed] = useState(false);
  const [filter, setFilter] = useState<Filter>('open');
  const [sortMode, setSortMode] = useState<SortMode>('date');
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [manual, setManual] = useState<Record<string, ManualChoice>>({});
  const operationRef = useRef(false);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const stateRef = useRef(state);
  stateRef.current = state;

  const setState = useCallback((next: EuerStartState | null) => {
    stateRef.current = next;
    setStateRaw(next);
    setStorageFailed(!writeEuerStart(workspaceId, next));
  }, [workspaceId]);

  // Beim Verlassen mit offenem Entwurf: behalten (steht dann in der Seitenleiste) oder verwerfen.
  useEffect(() => registerNavigationGuard({
    id: 'euer-start-draft',
    isBlocking: () => !!stateRef.current && !stateRef.current.completedAt,
    confirm: async () => {
      const keep = await confirm({
        title: 'EÜR-Assistent verlassen',
        message: 'Ihr Stand wird als Entwurf gespeichert. Sie können jederzeit über die Seitenleiste fortsetzen.',
        confirmText: 'Als Entwurf speichern',
        cancelText: 'Verwerfen …',
      });
      if (keep) return true;
      const discard = await confirm({
        title: 'Entwurf verwerfen',
        message: 'Der gemerkte Kontoauszug und die Zuordnungen des Assistenten gehen verloren. Bereits angelegte EÜR-Buchungen bleiben bestehen.',
        confirmText: 'Verwerfen',
        cancelText: 'Zurück',
        isDestructive: true,
      });
      if (!discard) return false;
      stateRef.current = null;
      writeEuerStart(workspaceId, null);
      return true;
    },
  }), [confirm, workspaceId]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [invoiceList, receiptList, entryList] = await Promise.all([apiService.getInvoices(), apiService.getReceipts(), apiService.getEuerEntries()]);
      setInvoices(invoiceList);
      setReceipts(receiptList);
      entriesRef.current = entryList;
      setEntries(entryList);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Rechnungen, Belege und Buchungen konnten nicht geladen werden.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void loadData(); }, [loadData]);

  const paidByInvoice = useMemo(() => {
    const totals = new Map<string, number>();
    entries.filter(entry => entry.sourceType === 'invoice_payment' && entry.sourceId && (entry.status || 'active') === 'active')
      .forEach(entry => totals.set(String(entry.sourceId), (totals.get(String(entry.sourceId)) || 0) + Number(entry.amount || 0)));
    return totals;
  }, [entries]);
  const openInvoices = useMemo(() => invoices
    .filter(invoice => invoice.status !== 'draft' && remainingOf(invoice, paidByInvoice) > 0.005)
    .map(invoice => ({ invoice, remaining: remainingOf(invoice, paidByInvoice) })), [invoices, paidByInvoice]);
  const openReceipts = useMemo(() => {
    const assigned = new Set(Object.values(state?.decisions ?? {}).filter(decision => decision.kind === 'receipt').map(decision => decision.ref));
    return receipts.filter(receipt => receipt.ocrStatus === 'completed' && receipt.extractedData?.grossAmount != null && !assigned.has(receipt.id));
  }, [receipts, state]);

  const yearTransactions = useMemo(() => (state?.transactions ?? []).filter(transaction => transaction.date.startsWith(String(state?.year))), [state]);
  const suggestions = useMemo(() => {
    const pending = yearTransactions.filter(transaction => !state?.decisions[transaction.id]);
    return suggestBankMatches(pending, {
      invoices: openInvoices.map(({ invoice, remaining }) => ({ id: invoice.id, invoiceNumber: invoice.invoiceNumber, customerName: invoice.customerName, remaining })),
      receipts: openReceipts.map(receipt => ({ id: receipt.id, name: receipt.name, vendor: receipt.extractedData?.vendorName, gross: receipt.extractedData?.grossAmount, documentDate: receipt.extractedData?.documentDate, documentNumber: receipt.extractedData?.documentNumber })),
      entries: entries.filter(entry => (entry.status || 'active') === 'active' && !openReceipts.some(receipt => receipt.linkedEuerEntryId === entry.id)).map(entry => ({ entryType: entry.entryType, entryDate: String(entry.entryDate).slice(0, 10), amount: Number(entry.amount) })),
    });
  }, [entries, openInvoices, openReceipts, state, yearTransactions]);

  const previewRows = useMemo(() => [...yearTransactions].sort((left, right) => left.date.localeCompare(right.date)).slice(0, 15), [yearTransactions]);
  const progress = state ? euerStartProgress(state) : { total: 0, done: 0, open: 0 };
  const step = state?.step ?? 1;
  const goToStep = (next: 1 | 2 | 3) => { if (stateRef.current) setState({ ...stateRef.current, step: next }); };

  /* ---------------- Schritt 1: Datei lesen ---------------- */
  const readFiles = async (files: File[]) => {
    if (!files.length) return;
    setReading(true); setError(''); setNotice(''); setReadInfo('');
    const minimumLoader = new Promise(resolve => setTimeout(resolve, 450));
    try {
      const incoming: BankTransaction[] = [];
      const names: string[] = [];
      const warnings: string[] = [];
      for (const file of files) {
        const parsed = await parseImportFile(file);
        const result = parseBankStatement(parsed);
        incoming.push(...result.transactions);
        names.push(file.name);
        warnings.push(...[...parsed.warnings, ...result.warnings].map(warning => `${file.name}: ${warning}`));
      }
      await minimumLoader;
      const current = stateRef.current;
      const known = new Set((current?.transactions ?? []).map(transaction => transaction.id));
      const added = incoming.filter(transaction => {
        if (known.has(transaction.id)) return false;
        known.add(transaction.id);
        return true;
      });
      const merged = [...(current?.transactions ?? []), ...added].sort((left, right) => left.date.localeCompare(right.date));
      setState({
        year: current?.year ?? year, step: 1, startedAt: current?.startedAt ?? new Date().toISOString(), completedAt: undefined,
        fileNames: [...(current?.fileNames ?? []), ...names.filter(name => !(current?.fileNames ?? []).includes(name))],
        transactions: merged, decisions: current?.decisions ?? {},
      });
      const skippedKnown = incoming.length - added.length;
      setReadInfo([skippedKnown ? `${skippedKnown} möglicherweise schon bekannte ${skippedKnown === 1 ? 'Umsatz' : 'Umsätze'} übersprungen. Bitte prüfen: Identische Umsätze verschiedener Konten können nicht sicher unterschieden werden.` : '', ...warnings].filter(Boolean).join(' '));
    } catch (readError) {
      await minimumLoader;
      setError(readError instanceof Error ? readError.message : 'Die Datei konnte nicht gelesen werden.');
    } finally {
      setReading(false);
    }
  };

  const changeYear = (next: number) => {
    setYear(next);
    if (stateRef.current) setState({ ...stateRef.current, year: next });
  };

  /* ---------------- Schritt 2: Buchen ---------------- */
  const choiceOf = (transaction: BankTransaction): string => {
    if (choices[transaction.id] !== undefined) return choices[transaction.id];
    const suggestion = suggestions.get(transaction.id);
    if (suggestion?.kind === 'invoice') return `inv:${suggestion.invoiceId}`;
    if (suggestion?.kind === 'receipt') return `rec:${suggestion.receiptId}`;
    return '';
  };
  const manualOf = (transaction: BankTransaction): ManualChoice => manual[transaction.id]
    ?? { category: transaction.amount > 0 ? 'other_income' : 'other_expense', taxRate: smallBusiness ? 0 : 19 };

  const record = (transaction: BankTransaction, decision: EuerStartDecision) => {
    const current = stateRef.current;
    if (!current) return;
    setState({ ...current, decisions: { ...current.decisions, [transaction.id]: decision } });
  };

  const rememberEntry = (entry: EuerEntry) => {
    const next = [...entriesRef.current.filter(item => item.id !== entry.id), entry];
    entriesRef.current = next;
    setEntries(next);
  };

  /** Bucht einen Umsatz; gibt true zurück, wenn er erledigt ist. */
  const book = async (transaction: BankTransaction, choice: string): Promise<boolean> => {
    if (choice === 'ignore') { record(transaction, { kind: 'ignored' }); return true; }
    const booked = suggestions.get(transaction.id);
    if (booked?.kind === 'booked' && !choice) { record(transaction, { kind: 'booked' }); return true; }
    const possible = possibleDuplicates(transaction, entriesRef.current);
    if (choice && possible.length > 0) {
      const descriptions = possible.slice(0, 3).map(entry => `„${entry.description}“`).join(', ');
      const more = possible.length > 3 ? ` und ${possible.length - 3} weitere` : '';
      const accepted = await confirm({
        title: 'Möglicherweise bereits gebucht',
        message: `Für ${formatDate(transaction.date, locale, 'DD.MM.YYYY')} und ${money(Math.abs(transaction.amount))} gibt es bereits ${possible.length === 1 ? 'eine Buchung' : `${possible.length} Buchungen`}: ${descriptions}${more}. Gleicher Betrag und Tag können auch verschiedene Umsätze sein. Bitte prüfen, ob dieser Umsatz schon erfasst wurde.`,
        confirmText: choice.startsWith('rec:') ? 'Trotzdem zuordnen' : 'Trotzdem buchen',
        cancelText: 'Zurück',
      });
      if (!accepted) return false;
    }
    if (choice.startsWith('inv:')) {
      const target = openInvoices.find(item => item.invoice.id === choice.slice(4));
      if (!target) throw new Error('Die Rechnung ist nicht mehr offen.');
      if (Math.round(transaction.amount * 100) > Math.round(target.remaining * 100)) {
        throw new Error('Der Umsatz ist höher als der offene Rechnungsbetrag. Bitte die Überzahlung getrennt erfassen; der Umsatz bleibt bis zur Klärung offen.');
      }
      const amount = transaction.amount;
      if (target.invoice.status === 'paid') {
        // Als „bezahlt“ markiert, aber ohne Zahlungsbuchung: wie „Zahlung nachtragen“ in der EÜR direkt als Zahlungseingang erfassen.
        const subtotal = Number(target.invoice.subtotal || 0);
        const taxRate = subtotal > 0 ? Math.round((Number(target.invoice.taxAmount || 0) / subtotal) * 10000) / 100 : 0;
        const payment = await apiService.createEuerEntry({
          entryType: 'income', entryDate: transaction.date, description: `Zahlung Rechnung ${target.invoice.invoiceNumber}`,
          category: 'operating_income', amount, taxRate: smallBusiness ? 0 : taxRate, notes: bankPaymentNote(transaction),
          sourceType: 'invoice_payment', sourceId: target.invoice.id,
        });
        rememberEntry(payment);
      } else {
        const result = await apiService.recordInvoicePayment(target.invoice.id, { amount, entryDate: transaction.date, notes: bankPaymentNote(transaction) });
        rememberEntry(result.payment);
      }
      record(transaction, { kind: 'invoice', ref: target.invoice.id, label: `Rechnung ${target.invoice.invoiceNumber}` });
      return true;
    }
    if (choice.startsWith('rec:')) {
      const receipt = openReceipts.find(item => item.id === choice.slice(4));
      if (!receipt) throw new Error('Der Beleg ist nicht mehr offen.');
      if (Object.values(stateRef.current?.decisions ?? {}).some(decision => decision.kind === 'receipt' && decision.ref === receipt.id)) {
        throw new Error('Der Beleg wurde bereits einem anderen Umsatz zugeordnet.');
      }
      if (receipt.linkedEuerEntryId) {
        const existing = entries.find(entry => entry.id === receipt.linkedEuerEntryId && (entry.status || 'active') === 'active');
        if (!existing || existing.entryType !== 'expense') throw new Error('Die verknüpfte aktive Ausgabe wurde nicht gefunden. Bitte den Beleg prüfen.');
        if (Math.abs(Math.round(Number(existing.amount) * 100) - Math.round(Math.abs(transaction.amount) * 100)) > 1) {
          throw new Error('Der Betrag der bestehenden Ausgabe stimmt nicht mit dem Umsatz überein. Bitte die Buchung prüfen.');
        }
        const updated = await apiService.updateEuerEntry(existing.id, { entryDate: transaction.date });
        rememberEntry(updated);
        record(transaction, { kind: 'receipt', ref: receipt.id, label: existing.description });
      } else {
        const { payload, error: payloadError } = buildReceiptPaymentPayload(receipt, transaction, { smallBusiness });
        if (!payload) throw new Error(payloadError || 'Die Buchung konnte nicht vorbereitet werden.');
        const result = await apiService.createEuerEntryFromReceipt(receipt.id, payload);
        rememberEntry(result.entry);
        setReceipts(current => current.map(item => item.id === result.receipt.id ? result.receipt : item));
        record(transaction, { kind: 'receipt', ref: receipt.id, label: payload.description });
      }
      return true;
    }
    if (choice === 'manual') {
      const { category, taxRate } = manualOf(transaction);
      const { payload, error: payloadError } = buildManualBankPayload(transaction, { category, taxRate, smallBusiness });
      if (!payload) throw new Error(payloadError || 'Die Buchung konnte nicht vorbereitet werden.');
      const entry = await apiService.createEuerEntry(payload);
      rememberEntry(entry);
      record(transaction, { kind: 'manual', ref: entry.id, label: payload.description });
      return true;
    }
    return false;
  };

  const bookOne = async (transaction: BankTransaction) => {
    if (operationRef.current) return;
    operationRef.current = true;
    setBusyKey(transaction.id); setError(''); setNotice('');
    try {
      await book(transaction, choiceOf(transaction));
    } catch (bookError) {
      setError(`${transaction.counterparty || transaction.purpose || transaction.date}: ${bookError instanceof Error ? bookError.message : 'Die Buchung ist fehlgeschlagen.'}`);
    } finally {
      operationRef.current = false;
      setBusyKey(null);
    }
  };

  const strongSuggestions = useMemo(() => yearTransactions.filter(transaction => {
    if (state?.decisions[transaction.id] || choices[transaction.id] !== undefined || possibleDuplicates(transaction, entries).length) return false;
    const suggestion = suggestions.get(transaction.id);
    return !!suggestion && suggestion.kind !== 'booked' && suggestion.confidence === 'high';
  }), [choices, entries, state, suggestions, yearTransactions]);
  const alreadyBooked = useMemo(() => yearTransactions.filter(transaction => !state?.decisions[transaction.id] && suggestions.get(transaction.id)?.kind === 'booked'), [state, suggestions, yearTransactions]);

  const bookStrong = async () => {
    if (operationRef.current) return;
    operationRef.current = true;
    const accepted = await confirm({
      title: `${strongSuggestions.length} ${strongSuggestions.length === 1 ? 'Vorschlag' : 'Vorschläge'} buchen`,
      message: 'Gebucht werden nur Umsätze, bei denen Rechnungsnummer oder Betrag, Aussteller und Datum eindeutig passen. Rechnungen gelten danach als bezahlt, Belege als bestätigt. Alles Unklare bleibt offen.',
      confirmText: 'Buchen',
    });
    if (!accepted) { operationRef.current = false; return; }
    setBulkBusy(true); setError(''); setNotice('');
    let done = 0;
    const problems: string[] = [];
    for (const transaction of strongSuggestions) {
      try {
        if (await book(transaction, choiceOf(transaction))) done += 1;
      } catch (bookError) {
        problems.push(`${transaction.counterparty || transaction.purpose}: ${bookError instanceof Error ? bookError.message : 'fehlgeschlagen'}`);
      }
    }
    operationRef.current = false;
    setBulkBusy(false);
    if (done) setNotice(`${done} ${done === 1 ? 'Umsatz' : 'Umsätze'} gebucht.`);
    if (problems.length) setError(problems.join(' '));
  };

  const acceptBooked = () => {
    const current = stateRef.current;
    if (!current) return;
    const decisions = { ...current.decisions };
    alreadyBooked.forEach(transaction => { decisions[transaction.id] = { kind: 'booked' }; });
    setState({ ...current, decisions });
    setNotice(`${alreadyBooked.length} bereits gebuchte ${alreadyBooked.length === 1 ? 'Umsatz' : 'Umsätze'} als erledigt markiert.`);
  };

  const undoDecision = (transaction: BankTransaction) => {
    const current = stateRef.current;
    if (!current) return;
    const decisions = { ...current.decisions };
    delete decisions[transaction.id];
    setState({ ...current, decisions });
  };

  const visibleTransactions = useMemo(() => {
    const shown = yearTransactions.filter(transaction => {
      const done = !!state?.decisions[transaction.id];
      return filter === 'all' || (filter === 'done' ? done : !done);
    });
    const byDate = (left: BankTransaction, right: BankTransaction) => left.date.localeCompare(right.date) || left.id.localeCompare(right.id);
    if (sortMode === 'amount') return [...shown].sort((left, right) => left.amount - right.amount || byDate(left, right));
    if (sortMode === 'name' || sortMode === 'group') {
      return [...shown].sort((left, right) => similarityKey(left).localeCompare(similarityKey(right), 'de') || byDate(left, right));
    }
    return [...shown].sort(byDate);
  }, [filter, sortMode, state, yearTransactions]);
  /** Anzahl und Summe je Gruppe, nur für die gruppierte Ansicht. */
  const groupTotals = useMemo(() => {
    const totals = new Map<string, { count: number; sum: number; name: string }>();
    if (sortMode !== 'group') return totals;
    visibleTransactions.forEach(transaction => {
      const key = similarityKey(transaction);
      const current = totals.get(key) ?? { count: 0, sum: 0, name: transaction.counterparty.trim() || transaction.purpose.trim() || 'Ohne Angabe' };
      totals.set(key, { ...current, count: current.count + 1, sum: current.sum + transaction.amount });
    });
    return totals;
  }, [sortMode, visibleTransactions]);

  const finish = () => {
    const current = stateRef.current;
    if (!current) return;
    setState({ ...current, step: 3, completedAt: euerStartProgress(current).open === 0 ? new Date().toISOString() : undefined });
    onNavigate('euer');
  };
  const restart = async () => {
    const accepted = await confirm({ title: 'Assistent zurücksetzen', message: 'Der gemerkte Kontoauszug und die Zuordnungen des Assistenten werden verworfen. Bereits angelegte EÜR-Buchungen bleiben bestehen.', confirmText: 'Zurücksetzen', isDestructive: true });
    if (!accepted) return;
    setState(null); setChoices({}); setManual({}); setNotice(''); setError('');
  };

  const suggestionLabel = (suggestion: BankSuggestion | undefined) => {
    if (!suggestion) return null;
    if (suggestion.kind === 'booked') return { text: 'Schon in der EÜR gebucht', tone: 'text-emerald-700' };
    const target = suggestion.kind === 'invoice'
      ? openInvoices.find(item => item.invoice.id === suggestion.invoiceId)?.invoice
      : undefined;
    const receipt = suggestion.kind === 'receipt' ? openReceipts.find(item => item.id === suggestion.receiptId) : undefined;
    const name = target ? `Rechnung ${target.invoiceNumber}` : receipt ? (receipt.extractedData?.vendorName || receipt.name) : '';
    const level = suggestion.confidence === 'high' ? 'Passt' : suggestion.confidence === 'medium' ? 'Wahrscheinlich' : 'Möglich';
    return { text: `${level}: ${name} · ${suggestion.reason}`, tone: suggestion.confidence === 'low' ? 'text-amber-700' : 'text-gray-600' };
  };

  const rowSelect = (transaction: BankTransaction) => {
    const income = transaction.amount > 0;
    const value = choiceOf(transaction);
    return (
      <select
        value={value}
        onChange={event => setChoices(current => ({ ...current, [transaction.id]: event.target.value }))}
        className="form-input form-input-compact w-auto min-w-[9rem] max-w-full [field-sizing:content] max-sm:min-w-0 max-sm:flex-1"
        aria-label={`Zuordnung für ${transaction.counterparty || transaction.purpose || 'Umsatz'}`}
        disabled={!canWrite || busyKey !== null || bulkBusy}
      >
        <option value="">Zuordnen …</option>
        {income
          ? <optgroup label="Offene Rechnungen">{openInvoices.map(({ invoice, remaining }) => <option key={invoice.id} value={`inv:${invoice.id}`}>{invoice.invoiceNumber} · {invoice.customerName} · {money(remaining)}</option>)}</optgroup>
          : <optgroup label="Belege">{openReceipts.map(receipt => <option key={receipt.id} value={`rec:${receipt.id}`}>{receipt.extractedData?.vendorName || receipt.name} · {money(Number(receipt.extractedData?.grossAmount))}</option>)}</optgroup>}
        <option value="manual">Ohne Beleg buchen …</option>
        <option value="ignore">Nicht buchen (privat)</option>
      </select>
    );
  };

  const stepInfo: Array<{ title: string; text: string; illustration: ImportIllustrationStep }> = [
    { title: EUER_START_STEPS[0], text: 'Datei einlesen', illustration: 'upload' },
    { title: EUER_START_STEPS[1], text: 'Mit Rechnung oder Beleg', illustration: 'detect' },
    { title: EUER_START_STEPS[2], text: 'Prüfen und fertig', illustration: 'finish' },
  ];
  const steps = (
    <nav aria-label="Schritte" className="grid gap-3 sm:grid-cols-3">
      {stepInfo.map((item, index) => {
        const number = index + 1;
        const active = number === step;
        const done = number < step;
        const reachable = number === 1 || !!state;
        return (
          <button
            type="button"
            key={item.title}
            disabled={!reachable}
            onClick={() => goToStep(number as 1 | 2 | 3)}
            aria-current={active ? 'step' : undefined}
            className={`flex min-w-0 items-center gap-3 rounded-xl border p-3 text-left transition-colors disabled:cursor-not-allowed ${active ? 'border-primary-custom bg-primary-light-custom' : 'border-gray-200 bg-white hover:bg-gray-50 disabled:hover:bg-white'}`}
          >
            <ImportStepIllustration step={item.illustration} className={`h-11 w-16 shrink-0 ${active ? 'text-gray-700' : 'text-gray-400'}`} />
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-gray-500">
                Schritt {number}{done ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" /> : null}
              </span>
              <span className="block truncate text-sm font-semibold text-gray-900">{item.title}</span>
              <span className="block truncate text-xs text-gray-500">{item.text}</span>
            </span>
          </button>
        );
      })}
    </nav>
  );

  const yearOptions = Array.from({ length: 6 }, (_, index) => thisYear - index);
  const openReceiptCount = openReceipts.length;
  const doneByKind = (kind: EuerStartDecision['kind']) => yearTransactions.filter(transaction => state?.decisions[transaction.id]?.kind === kind).length;

  return (
    <div className="page-root space-y-4 sm:space-y-6">
      <PageHeader icon={Landmark} title="EÜR starten" shortTitle="EÜR starten" subtitle="Kontoauszug oder Tabelle einlesen und Einnahmen und Ausgaben zuordnen">
        <button type="button" onClick={() => onNavigate('euer')} className="action-button inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 px-2 sm:min-h-10 xl:min-w-0 xl:px-4" aria-label="Zur EÜR öffnen" title="Zur EÜR öffnen">
          <span className="hidden xl:inline">Zur EÜR</span><ArrowRight className="h-4 w-4" />
        </button>
      </PageHeader>

      {steps}

      {(error || notice) && (
        <div role={error ? 'alert' : 'status'} className={`flex items-start gap-3 rounded-xl border p-4 text-sm ${error ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>
          {error ? <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" /> : <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />}
          <span className="flex-1">{error || notice}</span>
          <button type="button" onClick={() => { setError(''); setNotice(''); }} aria-label="Hinweis schließen" className="text-sm underline">Schließen</button>
        </div>
      )}

      {storageFailed && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">Der Entwurf konnte im Browser nicht gespeichert werden. Bereits gebuchte Umsätze bleiben erhalten; beim Neuladen können Zuordnungen verloren gehen. Bitte Browserspeicher freigeben.</p>}
      <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
        {step === 1 && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
              <div className="min-w-0">
                <h2 className="text-lg font-semibold text-gray-900">Kontoauszug oder Tabelle einlesen</h2>
                <p className="mt-1 text-sm text-gray-600">Aus den Umsätzen entsteht Ihre EÜR. Gebucht wird erst nach Ihrer Bestätigung.</p>
              </div>
              <label htmlFor="euer-start-year" className="flex shrink-0 items-center gap-2 text-sm font-medium text-gray-700">EÜR für
                <select id="euer-start-year" value={year} onChange={event => changeYear(Number(event.target.value))} className="form-input form-input-compact w-28">
                  {yearOptions.map(option => <option key={option} value={option}>{option}</option>)}
                </select>
              </label>
            </div>
            <FileDropZone onFiles={files => void readFiles(files)} disabled={!canWrite || reading} title="Kontoauszug oder Tabelle hier ablegen" hint="Excel (.xlsx), CSV, TSV oder JSON · bis 10 MB" className="rounded-xl border border-dashed border-gray-300 bg-gray-50 p-4 sm:p-6">
              {reading ? (
                <div className="flex min-h-[16rem] flex-col items-center justify-center gap-3 text-center" role="status" aria-live="polite">
                  <Loader2 className="h-8 w-8 animate-spin text-primary-custom" aria-hidden="true" />
                  <p className="text-sm font-medium text-gray-900">Datei wird gelesen …</p>
                  <p className="text-xs text-gray-500">Spalten und Umsätze werden erkannt.</p>
                </div>
              ) : state && yearTransactions.length + (state.transactions.length - yearTransactions.length) > 0 ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                    <div className="min-w-0 text-sm">
                      <p className="flex items-center gap-2 font-medium text-gray-900"><CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />{state.transactions.length} {state.transactions.length === 1 ? 'Umsatz' : 'Umsätze'} gelesen</p>
                      <p className="mt-0.5 text-gray-600">
                        {state.fileNames.join(', ')} · {progress.total} aus {state.year}
                        {state.transactions.length > progress.total && ` · ${state.transactions.length - progress.total} aus anderen Jahren werden ignoriert`}
                      </p>
                      {readInfo && <p className="mt-0.5 text-xs text-gray-500">{readInfo}</p>}
                    </div>
                    <label className="action-button inline-flex shrink-0 cursor-pointer items-center gap-2 !min-h-8 !py-1 text-xs">
                      <Upload className="h-4 w-4" />Weitere Datei einlesen
                      <input type="file" accept=".xlsx,.xlsm,.csv,.tsv,.txt,.json,text/csv,application/json" multiple className="sr-only" disabled={!canWrite}
                        onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; void readFiles(files); }} />
                    </label>
                  </div>
                  <div className="overflow-hidden rounded-lg border border-gray-200 bg-white">
                    {/* Die Seite selbst bleibt ohne Bildlauf: Die Tabelle nimmt die verbleibende Höhe und scrollt bei Bedarf in sich. */}
                    <div className="max-h-[max(11rem,calc(100dvh-38rem))] overflow-y-auto">
                    <table className="w-full table-fixed text-sm">
                      <colgroup><col className="w-28" /><col /><col className="w-36" /></colgroup>
                      <thead className="sticky top-0 bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
                        <tr><th scope="col" className="px-3 py-2">Datum</th><th scope="col" className="px-3 py-2">Name und Verwendungszweck</th><th scope="col" className="px-3 py-2 text-right">Betrag</th></tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {previewRows.map(transaction => (
                          <tr key={transaction.id}>
                            <td className="px-3 py-2 tabular-nums text-gray-600">{formatDate(transaction.date, locale, 'DD.MM.YYYY')}</td>
                            <td className="px-3 py-2">
                              <span className="block truncate font-medium text-gray-900" title={transaction.counterparty || transaction.purpose}>{transaction.counterparty || transaction.purpose || 'Ohne Angabe'}</span>
                              {transaction.counterparty && <span className="block truncate text-xs text-gray-500" title={transaction.purpose}>{transaction.purpose || '—'}</span>}
                            </td>
                            <td className={`px-3 py-2 text-right font-medium tabular-nums ${transaction.amount > 0 ? 'text-emerald-700' : 'text-gray-900'}`}>{money(transaction.amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    </div>
                    {yearTransactions.length > previewRows.length && <p className="border-t border-gray-100 bg-gray-50 px-3 py-2 text-xs text-gray-500">… und {yearTransactions.length - previewRows.length} weitere. Im nächsten Schritt sehen Sie alle.</p>}
                  </div>
                </div>
              ) : (
                <div className="flex min-h-[16rem] flex-col items-center justify-center gap-3 text-center">
                  <ImportStepIllustration step="upload" className="h-20 w-28 text-gray-500" />
                  <p className="text-sm font-medium text-gray-900">Datei hierher ziehen oder auswählen</p>
                  <p className="text-xs text-gray-500">Excel, CSV, TSV oder JSON · bis 10 MB</p>
                  <label className="btn-primary inline-flex cursor-pointer items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium text-white hover:brightness-90">
                    <Upload className="h-4 w-4" />Datei auswählen
                    <input type="file" accept=".xlsx,.xlsm,.csv,.tsv,.txt,.json,text/csv,application/json" multiple className="sr-only" disabled={!canWrite}
                      onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; void readFiles(files); }} />
                  </label>
                </div>
              )}
            </FileDropZone>
            {!state && !reading && (
              <ul className="grid gap-3 text-sm sm:grid-cols-3">
                <li className="flex items-start gap-3">
                  <Landmark className="mt-0.5 h-5 w-5 shrink-0 text-gray-400" aria-hidden="true" />
                  <span><span className="block font-medium text-gray-900">Kontoauszug</span><span className="text-gray-600">Export aus dem Online-Banking für das ganze Jahr.</span></span>
                </li>
                <li className="flex items-start gap-3">
                  <FileSpreadsheet className="mt-0.5 h-5 w-5 shrink-0 text-gray-400" aria-hidden="true" />
                  <span><span className="block font-medium text-gray-900">Eigene Tabelle</span><span className="text-gray-600">Für Barzahlungen: Datum, Art, Beschreibung, Betrag.</span></span>
                </li>
                <li className="flex items-start gap-3">
                  <Link2 className="mt-0.5 h-5 w-5 shrink-0 text-gray-400" aria-hidden="true" />
                  <span><span className="block font-medium text-gray-900">Vorschläge</span><span className="text-gray-600">Umsätze werden Rechnungen und Belegen zugeordnet.</span></span>
                </li>
              </ul>
            )}
            {!canWrite && <p className="text-sm text-gray-600">Für den Assistenten sind Schreibrechte nötig.</p>}
          </div>
        )}

        {step === 2 && state && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-gray-900">Umsätze zuordnen</h2>
                <p className="mt-1 text-sm text-gray-600">{progress.done} von {progress.total} Umsätzen aus {state.year} erledigt. Eingänge gehören zu Rechnungen, Abgänge zu Belegen.</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {alreadyBooked.length > 0 && <button type="button" onClick={acceptBooked} disabled={!canWrite || busyKey !== null || bulkBusy} className="action-button !min-h-8 !py-1 text-xs" title="Umsätze, die schon als EÜR-Buchung vorhanden sind, als erledigt markieren"><Check className="h-4 w-4" />{alreadyBooked.length} schon gebucht</button>}
                {strongSuggestions.length > 0 && <button type="button" onClick={() => void bookStrong()} disabled={!canWrite || busyKey !== null || bulkBusy} className="btn-primary inline-flex min-h-8 items-center gap-2 rounded-lg px-3 py-1 text-xs font-medium text-white hover:brightness-90">{bulkBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCheck className="h-4 w-4" />}Sichere Vorschläge buchen ({strongSuggestions.length})</button>}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Umsätze filtern">
              {([['open', 'Offen', progress.open], ['done', 'Erledigt', progress.done], ['all', 'Alle', progress.total]] as const).map(([key, label, count]) => (
                <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)} className="filter-chip">{label}<span className="filter-chip-count">{count}</span></button>
              ))}
              <select value={sortMode} onChange={event => setSortMode(event.target.value as SortMode)} aria-label="Sortierung" title="Ähnliche Abbuchungen untereinander anzeigen" className="form-input form-input-compact ml-auto w-auto min-w-0 max-w-full [field-sizing:content]">
                {SORT_LABELS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </div>

            {loading ? <p className="flex items-center gap-2 text-sm text-gray-600"><Loader2 className="h-4 w-4 animate-spin" />Rechnungen und Belege werden geladen …</p> : visibleTransactions.length === 0 ? (
              <p className="rounded-lg border border-dashed border-gray-300 bg-gray-50 px-4 py-8 text-center text-sm text-gray-600">{filter === 'open' ? 'Alle Umsätze sind erledigt. Weiter zum Abschluss.' : 'Keine Umsätze in dieser Ansicht.'}</p>
            ) : (
              <ul className="max-h-[max(14rem,calc(100dvh-33rem))] divide-y divide-gray-200 overflow-y-auto rounded-xl border border-gray-200">
                {visibleTransactions.map((transaction, index) => {
                  const decision = state.decisions[transaction.id];
                  const suggestion = suggestions.get(transaction.id);
                  const label = suggestionLabel(suggestion);
                  const value = choiceOf(transaction);
                  const rowBusy = busyKey === transaction.id;
                  const manualChoice = manualOf(transaction);
                  const duplicates = possibleDuplicates(transaction, entries);
                  const categories = transaction.amount > 0 ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
                  const alreadyInEuer = suggestion?.kind === 'booked' && choices[transaction.id] === undefined;
                  const canBook = canWrite && busyKey === null && !bulkBusy && (value !== '' || alreadyInEuer);
                  const shortDate = formatDate(transaction.date, locale, 'DD.MM.YYYY');
                  const groupKey = sortMode === 'group' ? similarityKey(transaction) : '';
                  const group = groupKey && (index === 0 || similarityKey(visibleTransactions[index - 1]) !== groupKey) ? groupTotals.get(groupKey) : undefined;
                  return (
                    <Fragment key={transaction.id}>
                    {group && (
                      <li className="flex items-center justify-between gap-3 bg-gray-50 px-3 py-1.5 text-xs font-semibold text-gray-600 sm:px-4">
                        <span className="min-w-0 truncate">{group.name}</span>
                        <span className="shrink-0 tabular-nums">{group.count} {group.count === 1 ? 'Umsatz' : 'Umsätze'} · {money(group.sum)}</span>
                      </li>
                    )}
                    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-3 py-2.5 sm:grid-cols-[5.5rem_minmax(0,1fr)_auto] sm:px-4 2xl:grid-cols-[6rem_minmax(0,1fr)_7.5rem_minmax(0,26rem)]">
                      <span className="hidden text-sm tabular-nums text-gray-600 sm:block">{shortDate}</span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-gray-900" title={transaction.counterparty || transaction.purpose}>{transaction.counterparty || transaction.purpose || 'Ohne Angabe'}</p>
                        <p className={`truncate text-xs tabular-nums text-gray-500 ${transaction.counterparty ? '' : 'sm:hidden'}`} title={transaction.purpose}>
                          <span className="sm:hidden">{shortDate}{transaction.counterparty ? ' · ' : ''}</span>{transaction.counterparty ? (transaction.purpose || '—') : ''}
                        </p>
                      </div>
                      <span className={`text-right text-sm font-medium tabular-nums ${transaction.amount > 0 ? 'text-emerald-700' : 'text-gray-900'}`}>{money(transaction.amount)}</span>
                      {decision ? (
                        <div className="col-span-2 flex items-center justify-between gap-2 text-sm text-gray-700 sm:col-span-3 2xl:col-span-1">
                          <span className="flex min-w-0 items-center gap-2"><CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" /><span className="truncate">
                            {decision.kind === 'ignored' ? 'Nicht gebucht (privat)' : decision.kind === 'booked' ? 'Schon in der EÜR' : decision.kind === 'manual' ? `Gebucht: ${decision.label}` : `Verknüpft: ${decision.label}`}
                          </span></span>
                          {(decision.kind === 'ignored' || decision.kind === 'booked') && canWrite && <button type="button" onClick={() => undoDecision(transaction)} className="shrink-0 text-xs text-primary-custom underline">Zurück</button>}
                        </div>
                      ) : (
                        <div className="col-span-2 min-w-0 max-w-xl space-y-1 sm:col-span-3 2xl:col-span-1 2xl:max-w-none">
                          <div className="flex items-center gap-2">
                            {alreadyInEuer ? (
                              <>
                                <span className="flex min-w-0 flex-1 items-center gap-2 text-sm text-emerald-700"><CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" /><span className="truncate" title="Schon in der EÜR gebucht">Schon gebucht</span></span>
                                {canWrite && <button type="button" onClick={() => setChoices(current => ({ ...current, [transaction.id]: '' }))} disabled={rowBusy || bulkBusy} className="shrink-0 text-xs text-primary-custom underline" title="Einer Rechnung oder einem Beleg zuordnen">Ändern</button>}
                              </>
                            ) : rowSelect(transaction)}
                            <button type="button" onClick={() => void bookOne(transaction)} disabled={!canBook} className="action-icon-button shrink-0 text-primary-custom disabled:cursor-not-allowed disabled:opacity-40" title={alreadyInEuer ? 'Als erledigt markieren' : 'Buchen'} aria-label={`${transaction.counterparty || transaction.purpose || 'Umsatz'} ${alreadyInEuer ? 'als erledigt markieren' : 'buchen'}`}>
                              {rowBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                            </button>
                          </div>
                          {value === 'manual' && (
                            <div className="flex flex-wrap items-center gap-2">
                              <select aria-label="Kategorie" value={manualChoice.category} onChange={event => setManual(current => ({ ...current, [transaction.id]: { ...manualChoice, category: event.target.value as EuerEntryCategory } }))} className="form-input form-input-compact w-auto min-w-0 max-w-full [field-sizing:content]">
                                {categories.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                              </select>
                              {!smallBusiness && (
                                <select aria-label="Steuersatz" value={manualChoice.taxRate} onChange={event => setManual(current => ({ ...current, [transaction.id]: { ...manualChoice, taxRate: Number(event.target.value) } }))} className="form-input form-input-compact w-24">
                                  {[0, 7, 19].map(rate => <option key={rate} value={rate}>{rate} %</option>)}
                                </select>
                              )}
                            </div>
                          )}
                          {duplicates.length > 0 && <p className="text-xs text-amber-700">Möglicherweise bereits gebucht: {duplicates.slice(0, 3).map(entry => entry.description).join(', ')}{duplicates.length > 3 ? ` und ${duplicates.length - 3} weitere` : ''}. Bitte prüfen.</p>}
                          {label && value !== 'manual' && suggestion?.kind !== 'booked' && <p className={`truncate text-xs ${label.tone}`} title={label.text}>{label.text}</p>}
                        </div>
                      )}
                    </li>
                    </Fragment>
                  );
                })}
              </ul>
            )}
          </div>
        )}

        {step === 3 && state && (
          <div className="space-y-5">
            <div>
              <h2 className="text-lg font-semibold text-gray-900">Abschluss für {state.year}</h2>
              <p className="mt-1 text-sm text-gray-600">{progress.open === 0 ? 'Alle Umsätze des Kontoauszugs sind erledigt.' : `${progress.open} ${progress.open === 1 ? 'Umsatz ist' : 'Umsätze sind'} noch offen. Sie können später hier weitermachen.`}</p>
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-4">
              <div><dt className="text-gray-500">Mit Rechnung verknüpft</dt><dd className="text-xl font-semibold tabular-nums text-gray-900">{doneByKind('invoice')}</dd></div>
              <div><dt className="text-gray-500">Mit Beleg verknüpft</dt><dd className="text-xl font-semibold tabular-nums text-gray-900">{doneByKind('receipt')}</dd></div>
              <div><dt className="text-gray-500">Ohne Beleg gebucht</dt><dd className="text-xl font-semibold tabular-nums text-gray-900">{doneByKind('manual')}</dd></div>
              <div><dt className="text-gray-500">Schon vorhanden / privat</dt><dd className="text-xl font-semibold tabular-nums text-gray-900">{doneByKind('booked') + doneByKind('ignored')}</dd></div>
            </dl>
            <div className="space-y-2 border-t border-gray-200 pt-4 text-sm text-gray-700">
              <p className="font-medium text-gray-900">Das kann noch offen sein</p>
              <p>{openReceiptCount === 0 ? 'Alle erkannten Belege sind einer Zahlung zugeordnet.' : `${openReceiptCount} ${openReceiptCount === 1 ? 'Beleg ist' : 'Belege sind'} noch keiner Zahlung zugeordnet (Bar- oder Privatzahlungen stehen nicht auf dem Konto).`}</p>
              <p>{openInvoices.length === 0 ? 'Es gibt keine offenen Rechnungen.' : `${openInvoices.length} ${openInvoices.length === 1 ? 'Rechnung ist' : 'Rechnungen sind'} noch nicht bezahlt.`}</p>
              <div className="flex flex-wrap gap-2 pt-1">
                {openReceiptCount > 0 && <button type="button" onClick={() => onNavigate('documents')} className="action-button text-xs">Belege öffnen</button>}
                {openInvoices.length > 0 && <button type="button" onClick={() => onNavigate('invoices')} className="action-button text-xs">Rechnungen öffnen</button>}
              </div>
            </div>
          </div>
        )}

        <footer className="mt-4 flex items-center justify-between gap-2 border-t border-gray-200 pt-3 sm:mt-6 sm:pt-4">
          <div className="flex items-center gap-2">
            {step > 1 && <button type="button" onClick={() => goToStep((step - 1) as 1 | 2 | 3)} aria-label="Zurück" className="btn-secondary inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium sm:px-4 sm:py-2.5 sm:text-sm"><ArrowLeft className="h-4 w-4" /><span className="max-[340px]:sr-only">Zurück</span></button>}
            {step === 1 && state && <button type="button" onClick={() => void restart()} className="inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-medium text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-800 sm:px-3 sm:py-2.5 sm:text-sm"><Undo2 className="h-4 w-4" aria-hidden="true" />Neu beginnen</button>}
          </div>
          <div className="flex items-center gap-2">
            {step < 3 && <button type="button" onClick={() => goToStep((step + 1) as 2 | 3)} disabled={step === 1 && !state} aria-label="Weiter" className="btn-primary inline-flex items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50 sm:px-5 sm:py-2.5 sm:text-sm"><span className="max-[340px]:sr-only">Weiter</span><ArrowRight className="h-4 w-4" /></button>}
            {step === 3 && <button type="button" onClick={finish} className="btn-primary inline-flex items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold text-white sm:px-5 sm:py-2.5 sm:text-sm"><Check className="h-4 w-4" /><span>Abschließen<span className="max-sm:hidden"> · EÜR {state?.year}</span></span></button>}
          </div>
        </footer>
      </section>
    </div>
  );
}
