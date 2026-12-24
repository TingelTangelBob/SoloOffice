import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowLeft, ArrowLeftRight, ArrowRight, Check, CheckCheck, CheckCircle2, FileSpreadsheet, Landmark, Link2, Loader2, Undo2, Upload } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useCompany } from '../context/CompanyContext';
import { useFeedback } from '../context/FeedbackContext';
import { apiService } from '../services/api';
import type { EuerEntry, EuerEntryCategory, Invoice, Receipt } from '../types';
import { type CategorySuggestion, suggestBankCategory } from '../utils/euerCategorySuggestion';
import { buildManualBankPayload, buildReceiptPaymentPayload, bankPaymentNote } from '../utils/bankBooking';
import { type BankTransaction, PAYMENT_PROVIDER_LABELS, type PaymentProvider, isPaymentProviderTransfer, parseBankStatement, suggestBankMatches, type BankSuggestion } from '../utils/bankStatement';
import { EUER_START_STEPS, type EuerStartDecision, type EuerStartState, euerStartProgress, isUnbookedDecision, readEuerStart, readEuerStartView, reconcileDecisions, writeEuerStart, writeEuerStartView } from '../utils/euerStart';
import { formatCurrency, formatDate } from '../utils/formatters';
import { parseImportFile } from '../utils/importParser';
import { receiptOptionLabels, sortReceiptsForPicker } from '../utils/receiptLabel';
import { isReceiptPartiallyPaid, receiptGrossAmount, receiptRemainingAmount } from '../utils/receiptPayments';
import { FileDropZone } from './FileDropZone';
import { ImportStepIllustration, type ImportIllustrationStep } from './ImportStepIllustration';
import { PageHeader } from './PageHeader';

interface EuerStartWizardProps {
  onNavigate: (page: string, filter?: string, searchTerm?: string, invoiceId?: string) => void;
  /** `year:2025` startet bei Schritt 1 für dieses Jahr (zum Beispiel aus der EÜR-Übersicht). */
  initialAction?: string;
}

type Filter = 'open' | 'done' | 'manual' | 'all';
/** Umsätze, die von Hand gebucht wurden: ohne Beleg gebucht oder schon als Buchung vorhanden. */
const isManualDecision = (decision: EuerStartDecision | undefined) => decision?.kind === 'manual' || decision?.kind === 'booked';
type SortMode = 'date' | 'name' | 'group' | 'amount';

/**
 * Schritt 2 füllt die Fensterhöhe: Die Umsatztabelle nimmt den Platz unter den Filtern und scrollt in sich.
 * Abgezogen werden Kopfleiste (3,5 rem) und der Seitenrand von `main` (je nach Breite 0,75 bis 1,5 rem oben und unten);
 * bei sehr niedrigen Fenstern behält die Seite eine Mindesthöhe und scrollt. Auf dem Handy (untereinander stehende
 * Schritte) fließt die Seite normal und die Liste hat eine feste Höchsthöhe.
 */
const FILL_PAGE = 'sm:flex sm:min-h-[36rem] sm:flex-col sm:h-[calc(100dvh-5.5rem)] lg:h-[calc(100dvh-6.5rem)]';

const SORT_LABELS: Array<[SortMode, string]> = [['date', 'Nach Datum'], ['name', 'Nach Name'], ['group', 'Nach Name gruppiert'], ['amount', 'Nach Betrag']];

/**
 * Schlüssel, unter dem ähnliche Abbuchungen zusammenfallen: Gegenstelle ohne Kennungen und Satzzeichen, sonst Anfang des Verwendungszwecks.
 * Kennungen wie „8GX47w“ oder „ADS9413689596“ werden ab der ersten Ziffer abgeschnitten, sodass „Google CLOUD 8GX47w“ und
 * „Google CLOUD 6Qz45v“ zu „google cloud“ werden.
 */
function similarityKey(transaction: BankTransaction): string {
  const source = transaction.counterparty.trim() || transaction.purpose.trim().split(/\s+/).slice(0, 2).join(' ');
  return source.toLowerCase().split(/\s+/)
    .map(word => word.replace(/\d.*$/, '').replace(/[.,;:/\\*#_()-]+/g, ' '))
    .join(' ').replace(/\s+/g, ' ').trim() || 'ohne angabe';
}

const EXPENSE_CATEGORIES: Array<[EuerEntryCategory, string]> = [
  ['materials', 'Material und Waren'], ['office', 'Bürobedarf'], ['software', 'Software, Hosting und Lizenzen'], ['telecommunications', 'Telefon und Internet'],
  ['travel', 'Reisekosten'], ['vehicle', 'Fahrzeugkosten'], ['marketing', 'Werbung und Marketing'], ['professional_services', 'Fremdleistungen'],
  ['insurance', 'Versicherungen'], ['bank_fees', 'Bankgebühren'], ['rent', 'Miete und Raumkosten'], ['memberships', 'Kammern und Verbände'], ['other_expense', 'Sonstige Betriebsausgaben'],
];
const INCOME_CATEGORIES: Array<[EuerEntryCategory, string]> = [['operating_income', 'Betriebseinnahmen'], ['other_income', 'Sonstige Einnahmen']];
const EXPENSE_IDS = EXPENSE_CATEGORIES.map(([id]) => id);
const INCOME_IDS = INCOME_CATEGORIES.map(([id]) => id);

interface ManualChoice { category: EuerEntryCategory; taxRate: number }

const remainingOf = (invoice: Invoice, paid: Map<string, number>) => Math.max(0, Math.round(Number(invoice.total || 0) * 100) - Math.round((paid.get(invoice.id) || 0) * 100)) / 100;

// Datum und Betrag beweisen keine Identität, helfen aber beim Erkennen möglicher Dubletten.
const possibleDuplicates = (transaction: BankTransaction, existingEntries: EuerEntry[]) => existingEntries.filter(entry =>
    (entry.status || 'active') === 'active'
      && entry.entryType === (transaction.amount > 0 ? 'income' : 'expense')
      && String(entry.entryDate).slice(0, 10) === transaction.date
      && Math.round(Math.abs(Number(entry.amount)) * 100) === Math.round(Math.abs(transaction.amount) * 100));

export function EuerStartWizard({ onNavigate, initialAction }: EuerStartWizardProps) {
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
  /** Erst wenn Buchungen und Belege vollständig geladen sind, darf der Abgleich Zuordnungen wieder öffnen. */
  const [dataReady, setDataReady] = useState(false);
  const [reading, setReading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [readInfo, setReadInfo] = useState('');
  const [storageFailed, setStorageFailed] = useState(false);
  const [filter, setFilter] = useState<Filter>(() => readEuerStartView(workspaceId).filter);
  const [sortMode, setSortMode] = useState<SortMode>(() => readEuerStartView(workspaceId).sortMode);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [manual, setManual] = useState<Record<string, ManualChoice>>({});
  /** Markierte Umsätze für Sammelaktionen (SO-79, SO-83). */
  const [selected, setSelected] = useState<string[]>([]);
  const [bulkTarget, setBulkTarget] = useState('');
  const [bulkCategory, setBulkCategory] = useState<EuerEntryCategory | ''>('');
  /** `null`: Steuersatz aus dem gemeinsamen Vorschlag der Auswahl übernehmen. */
  const [bulkTaxRate, setBulkTaxRate] = useState<number | null>(null);
  useEffect(() => { if (selected.length === 0) { setBulkCategory(''); setBulkTaxRate(null); } }, [selected.length]);
  useEffect(() => { writeEuerStartView(workspaceId, { filter, sortMode }); }, [filter, sortMode, workspaceId]);
  const operationRef = useRef(false);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const receiptsRef = useRef(receipts);
  receiptsRef.current = receipts;
  const stateRef = useRef(state);
  stateRef.current = state;

  const setState = useCallback((next: EuerStartState | null) => {
    stateRef.current = next;
    setStateRaw(next);
    setStorageFailed(!writeEuerStart(workspaceId, next));
  }, [workspaceId]);

  // Der Entwurf wird bei jeder Änderung automatisch gespeichert (setState). Beim Verlassen gibt es deshalb keine Speicherabfrage mehr;
  // verworfen wird nur ausdrücklich über „Assistent zurücksetzen“.

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [invoiceList, receiptList, entryList] = await Promise.all([apiService.getInvoices(), apiService.getReceipts(), apiService.getEuerEntries()]);
      setInvoices(invoiceList);
      setReceipts(receiptList);
      entriesRef.current = entryList;
      setEntries(entryList);
      setDataReady(true);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Rechnungen, Belege und Buchungen konnten nicht geladen werden.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void loadData(); }, [loadData]);

  // Wurde eine Buchung nach dem Zuordnen gelöscht oder storniert, ist der Kontoumsatz wieder offen und der Beleg wieder frei.
  useEffect(() => {
    const current = stateRef.current;
    if (!current || !dataReady || loading || bulkBusy || busyKey !== null || operationRef.current) return;
    const { decisions, reopened } = reconcileDecisions(current, { entries, receipts });
    if (reopened.length === 0) return;
    const inYear = reopened.filter(id => current.transactions.some(transaction => transaction.id === id && transaction.date.startsWith(String(current.year)))).length;
    setState({ ...current, decisions, completedAt: undefined, step: current.step === 3 ? 2 : current.step });
    setFilter('open');
    if (inYear > 0) {
      setNotice(`${inYear} ${inYear === 1 ? 'Umsatz ist' : 'Umsätze sind'} wieder offen, weil die zugehörige Buchung gelöscht oder storniert wurde. Die Belege stehen wieder zur Auswahl.`);
    }
  }, [bulkBusy, busyKey, dataReady, entries, loading, receipts, setState]);

  const paidByInvoice = useMemo(() => {
    const totals = new Map<string, number>();
    entries.filter(entry => entry.sourceType === 'invoice_payment' && entry.sourceId && (entry.status || 'active') === 'active')
      .forEach(entry => totals.set(String(entry.sourceId), (totals.get(String(entry.sourceId)) || 0) + Number(entry.amount || 0)));
    return totals;
  }, [entries]);
  const openInvoices = useMemo(() => invoices
    .filter(invoice => invoice.status !== 'draft' && remainingOf(invoice, paidByInvoice) > 0.005)
    .map(invoice => ({ invoice, remaining: remainingOf(invoice, paidByInvoice) })), [invoices, paidByInvoice]);
  /**
   * Belege, denen noch ein Umsatz zugeordnet werden kann: mit offenem Restbetrag (auch angezahlte, für Raten)
   * oder bezahlt, aber noch keinem Umsatz zugeordnet (Buchung stammt nicht aus dem Assistenten).
   */
  const openReceipts = useMemo(() => {
    const assigned = new Set(Object.values(state?.decisions ?? {}).filter(decision => decision.kind === 'receipt').map(decision => decision.ref));
    return sortReceiptsForPicker(receipts.filter(receipt => {
      if (receipt.ocrStatus !== 'completed' || receiptGrossAmount(receipt) === null) return false;
      return (receiptRemainingAmount(receipt) ?? 0) > 0.005 || !assigned.has(receipt.id);
    }));
  }, [receipts, state]);
  /** Beleg mit Datum, Nummer und Betrag, damit gleichnamige Belege unterscheidbar sind. */
  const receiptLabels = useMemo(() => receiptOptionLabels(openReceipts, {
    money, date: isoDate => formatDate(isoDate, locale, 'DD.MM.YYYY'),
  }), [locale, money, openReceipts]);
  /** Auswahltext eines Belegs; angezahlte Belege nennen den offenen Rest. */
  const receiptPickLabel = useCallback((receipt: Receipt) => {
    const base = receiptLabels.get(receipt.id) || receipt.name;
    return isReceiptPartiallyPaid(receipt) ? `${base} · offen ${money(receiptRemainingAmount(receipt) ?? 0)}` : base;
  }, [money, receiptLabels]);

  const yearTransactions = useMemo(() => (state?.transactions ?? []).filter(transaction => transaction.date.startsWith(String(state?.year))), [state]);
  const suggestions = useMemo(() => {
    const pending = yearTransactions.filter(transaction => !state?.decisions[transaction.id]);
    return suggestBankMatches(pending, {
      invoices: openInvoices.map(({ invoice, remaining }) => ({ id: invoice.id, invoiceNumber: invoice.invoiceNumber, customerName: invoice.customerName, remaining })),
      receipts: openReceipts.map(receipt => ({ id: receipt.id, name: receipt.name, vendor: receipt.extractedData?.vendorName, gross: isReceiptPartiallyPaid(receipt) ? receiptRemainingAmount(receipt) ?? undefined : receipt.extractedData?.grossAmount, documentDate: receipt.extractedData?.documentDate, documentNumber: receipt.extractedData?.documentNumber })),
      entries: entries.filter(entry => (entry.status || 'active') === 'active' && !openReceipts.some(receipt => receipt.linkedEuerEntryId === entry.id)).map(entry => ({ entryType: entry.entryType, entryDate: String(entry.entryDate).slice(0, 10), amount: Number(entry.amount) })),
    });
  }, [entries, openInvoices, openReceipts, state, yearTransactions]);

  const previewRows = useMemo(() => [...yearTransactions].sort((left, right) => left.date.localeCompare(right.date)).slice(0, 300), [yearTransactions]);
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

  // Aus der EÜR-Übersicht eines Jahres ohne Kontoauszug: bei Schritt 1 für dieses Jahr beginnen.
  const startYearRef = useRef(/^year:(\d{4})$/.exec(initialAction ?? '')?.[1]);
  useEffect(() => {
    const requested = Number(startYearRef.current);
    startYearRef.current = undefined;
    if (!Number.isInteger(requested) || requested < 2000 || requested > 2200) return;
    setYear(requested);
    const current = stateRef.current;
    if (current && (current.year !== requested || current.step !== 1)) setState({ ...current, year: requested, step: 1, completedAt: undefined });
  }, [setState]);

  /* ---------------- Schritt 2: Buchen ---------------- */
  const choiceOf = (transaction: BankTransaction): string => {
    if (choices[transaction.id] !== undefined) return choices[transaction.id];
    const suggestion = suggestions.get(transaction.id);
    if (suggestion?.kind === 'invoice') return `inv:${suggestion.invoiceId}`;
    if (suggestion?.kind === 'receipt') return `rec:${suggestion.receiptId}`;
    if (suggestion?.kind === 'transit') return 'transit';
    return '';
  };
  /** Vorschlag aus früheren Buchungen derselben Gegenstelle oder aus Stichwörtern (SO-70). */
  const categorySuggestionOf = (transaction: BankTransaction): CategorySuggestion => suggestBankCategory(transaction, entries, {
    smallBusiness, allowed: transaction.amount > 0 ? INCOME_IDS : EXPENSE_IDS,
  });
  const manualOf = (transaction: BankTransaction): ManualChoice => {
    if (manual[transaction.id]) return manual[transaction.id];
    const { category, taxRate } = categorySuggestionOf(transaction);
    return { category, taxRate };
  };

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

  const rememberReceipt = (receipt: Receipt) => {
    const next = receiptsRef.current.map(item => item.id === receipt.id ? receipt : item);
    receiptsRef.current = next;
    setReceipts(next);
  };

  // Eine bestehende Buchung darf nicht mehrere voneinander unabhängige Umsätze abdecken.
  const entryAssignedElsewhere = (entry: EuerEntry, transactionId: string): boolean => {
    const current = stateRef.current;
    if (!current) return false;
    return Object.entries(current.decisions).some(([id, decision]) => {
      if (id === transactionId || !decision.ref) return false;
      if ((decision.kind === 'booked' || decision.kind === 'manual') && decision.ref === entry.id) return true;
      if (decision.kind === 'receipt') return decision.entryId ? decision.entryId === entry.id : receipts.some(receipt => receipt.id === decision.ref && receipt.linkedEuerEntryId === entry.id);
      if (decision.kind === 'invoice' && entry.sourceType === 'invoice_payment' && entry.sourceId === decision.ref) {
        const assignedTransaction = current.transactions.find(item => item.id === id);
        return !!assignedTransaction && String(entry.entryDate).slice(0, 10) === assignedTransaction.date
          && Math.round(Math.abs(Number(entry.amount)) * 100) === Math.round(Math.abs(assignedTransaction.amount) * 100);
      }
      return false;
    });
  };

  /** Bucht einen Umsatz; gibt true zurück, wenn er erledigt ist. */
  const book = async (transaction: BankTransaction, choice: string, manualOverride?: ManualChoice): Promise<boolean> => {
    if (choice === 'ignore') { record(transaction, { kind: 'ignored' }); return true; }
    if (choice === 'transit') {
      // Geldtransit: Die Umsätze kommen über den Import des Zahlungsdienstleisters, hier entsteht keine Buchung.
      const suggested = suggestions.get(transaction.id);
      const provider = suggested?.kind === 'transit' ? suggested.provider : isPaymentProviderTransfer(transaction)?.provider;
      record(transaction, provider ? { kind: 'transit', provider } : { kind: 'transit' });
      return true;
    }
    if (choice.startsWith('dup:')) {
      // Die Buchung steht bereits in der EÜR: nur bestätigen, nichts neu anlegen.
      const existing = entriesRef.current.find(entry => entry.id === choice.slice(4));
      if (!existing || !possibleDuplicates(transaction, [existing]).length) throw new Error('Die passende aktive Buchung wurde nicht gefunden.');
      if (entryAssignedElsewhere(existing, transaction.id)) throw new Error('Diese EÜR-Buchung ist bereits einem anderen Umsatz zugeordnet.');
      record(transaction, { kind: 'booked', ref: existing.id, label: existing.description });
      return true;
    }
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
      let paymentEntryId: string | undefined;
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
        paymentEntryId = payment.id;
      } else {
        const result = await apiService.recordInvoicePayment(target.invoice.id, { amount, entryDate: transaction.date, notes: bankPaymentNote(transaction) });
        rememberEntry(result.payment);
        paymentEntryId = result.payment.id;
      }
      record(transaction, { kind: 'invoice', ref: target.invoice.id, entryId: paymentEntryId, label: `Rechnung ${target.invoice.invoiceNumber}` });
      return true;
    }
    if (choice.startsWith('rec:')) {
      const receipt = receiptsRef.current.find(item => item.id === choice.slice(4));
      if (!receipt || receipt.ocrStatus !== 'completed') throw new Error('Der Beleg ist nicht mehr offen.');
      const paidCents = Math.round(Math.abs(transaction.amount) * 100);
      // Eine bestehende, noch keinem Umsatz zugeordnete Ausgabe zu diesem Beleg mit gleichem Betrag wird übernommen und auf das
      // Zahlungsdatum gesetzt. Verknüpfungen mit gelöschten oder stornierten Buchungen zählen nicht.
      const decisions = Object.values(stateRef.current?.decisions ?? {});
      const claimed = (entry: EuerEntry) => decisions.some(decision => decision.kind === 'receipt' && (decision.entryId
        ? decision.entryId === entry.id
        : decision.ref === receipt.id && receipt.linkedEuerEntryId === entry.id));
      const adoptable = entriesRef.current.find(entry => (entry.status || 'active') === 'active' && entry.entryType === 'expense'
        && ((entry.sourceType === 'receipt' && entry.sourceId === receipt.id) || entry.id === receipt.linkedEuerEntryId)
        && !claimed(entry) && Math.abs(Math.round(Number(entry.amount) * 100) - paidCents) <= 1);
      if (adoptable) {
        const updated = await apiService.updateEuerEntry(adoptable.id, { entryDate: transaction.date });
        rememberEntry(updated);
        record(transaction, { kind: 'receipt', ref: receipt.id, entryId: adoptable.id, label: adoptable.description });
        return true;
      }
      const remaining = receiptRemainingAmount(receipt);
      if (remaining !== null && paidCents > Math.round(remaining * 100) + 1) {
        throw new Error(`Der Umsatz (${money(paidCents / 100)}) ist höher als der offene Belegbetrag (${money(remaining)}). Bitte die vorhandenen Zahlungen zum Beleg prüfen.`);
      }
      const { payload, error: payloadError } = buildReceiptPaymentPayload(receipt, transaction, { smallBusiness });
      if (!payload) throw new Error(payloadError || 'Die Buchung konnte nicht vorbereitet werden.');
      const result = await apiService.createEuerEntryFromReceipt(receipt.id, payload);
      rememberEntry(result.entry);
      rememberReceipt(result.receipt);
      record(transaction, { kind: 'receipt', ref: receipt.id, entryId: result.entry.id, label: payload.description });
      return true;
    }
    if (choice === 'manual') {
      const { category, taxRate } = manualOverride ?? manualOf(transaction);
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
    const transitCount = strongSuggestions.filter(transaction => suggestions.get(transaction.id)?.kind === 'transit').length;
    const accepted = await confirm({
      title: `${strongSuggestions.length} ${strongSuggestions.length === 1 ? 'Vorschlag' : 'Vorschläge'} buchen`,
      message: `Gebucht werden nur Umsätze, bei denen Rechnungsnummer oder Betrag, Aussteller und Datum eindeutig passen. Rechnungen gelten danach als bezahlt, Belege als bestätigt.${transitCount ? ` ${transitCount} ${transitCount === 1 ? 'Stripe-Auszahlung wird' : 'Stripe-Auszahlungen werden'} als Geldtransit markiert und nicht gebucht.` : ''} Alles Unklare bleibt offen.`,
      confirmText: 'Buchen',
    });
    if (!accepted) { operationRef.current = false; return; }
    setBulkBusy(true); setError(''); setNotice('');
    let done = 0;
    let transitDone = 0;
    const problems: string[] = [];
    for (const transaction of strongSuggestions) {
      try {
        const choice = choiceOf(transaction);
        if (await book(transaction, choice)) {
          if (choice === 'transit') transitDone += 1; else done += 1;
        }
      } catch (bookError) {
        problems.push(`${transaction.counterparty || transaction.purpose}: ${bookError instanceof Error ? bookError.message : 'fehlgeschlagen'}`);
      }
    }
    operationRef.current = false;
    setBulkBusy(false);
    const parts = [
      done ? `${done} ${done === 1 ? 'Umsatz' : 'Umsätze'} gebucht` : '',
      transitDone ? `${transitDone} als Geldtransit markiert` : '',
    ].filter(Boolean);
    if (parts.length) setNotice(`${parts.join(', ')}.`);
    if (problems.length) setError(problems.join(' '));
  };

  /** Offene Umsätze, die als Geldtransit eines Zahlungsdienstleisters erkannt wurden (für den Hinweis über der Liste). */
  const openTransit = useMemo(() => {
    const providers = new Set<PaymentProvider>();
    let count = 0;
    yearTransactions.forEach(transaction => {
      const suggestion = suggestions.get(transaction.id);
      if (state?.decisions[transaction.id] || suggestion?.kind !== 'transit') return;
      providers.add(suggestion.provider);
      count += 1;
    });
    return { count, names: Array.from(providers, provider => PAYMENT_PROVIDER_LABELS[provider]).join(' und ') };
  }, [state, suggestions, yearTransactions]);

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
      const decision = state?.decisions[transaction.id];
      if (filter === 'manual') return isManualDecision(decision);
      return filter === 'all' || (filter === 'done' ? !!decision : !decision);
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

  /* ---------------- Mehrfachauswahl: Sammelzuordnung und Sammelkategorie (SO-79, SO-83) ---------------- */
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const selectedTransactions = useMemo(() => yearTransactions
    .filter(transaction => selectedSet.has(transaction.id) && !state?.decisions[transaction.id])
    .sort((left, right) => left.date.localeCompare(right.date) || left.id.localeCompare(right.id)), [selectedSet, state, yearTransactions]);
  const selectedCents = selectedTransactions.reduce((sum, transaction) => sum + Math.round(transaction.amount * 100), 0);
  const selectedIsIncome = selectedTransactions.length > 0 && selectedTransactions[0].amount > 0;
  const mixedSelection = selectedTransactions.some(transaction => (transaction.amount > 0) !== selectedIsIncome);
  /** Gemeinsamer Vorschlag aller markierten Umsätze; bei unterschiedlichen Vorschlägen die Sammelkategorie. */
  const bulkSuggestion = useMemo(() => {
    const fallback = { category: (selectedIsIncome ? 'other_income' : 'other_expense') as EuerEntryCategory, taxRate: smallBusiness ? 0 : 19, shared: false };
    if (selectedTransactions.length === 0) return fallback;
    const found = selectedTransactions.map(transaction => suggestBankCategory(transaction, entries, {
      smallBusiness, allowed: transaction.amount > 0 ? INCOME_IDS : EXPENSE_IDS,
    }));
    const first = found[0];
    const shared = first.source !== 'default' && found.every(item => item.category === first.category && item.taxRate === first.taxRate);
    return shared ? { category: first.category, taxRate: first.taxRate, shared } : fallback;
  }, [entries, selectedIsIncome, selectedTransactions, smallBusiness]);
  const defaultBulkCategory: EuerEntryCategory = bulkSuggestion.category;
  const effectiveBulkTaxRate = bulkTaxRate ?? bulkSuggestion.taxRate;
  const bulkTargetInvoice = bulkTarget.startsWith('inv:') ? openInvoices.find(item => item.invoice.id === bulkTarget.slice(4)) : undefined;
  const bulkTargetReceipt = bulkTarget.startsWith('rec:') ? openReceipts.find(item => item.id === bulkTarget.slice(4)) : undefined;
  /** Offener Betrag des gewählten Ziels (Rechnung oder Beleg) in Cent; null ohne Ziel oder ohne bekannten Betrag. */
  const bulkTargetOpenCents = bulkTargetInvoice
    ? Math.round(bulkTargetInvoice.remaining * 100)
    : bulkTargetReceipt && receiptRemainingAmount(bulkTargetReceipt) !== null ? Math.round((receiptRemainingAmount(bulkTargetReceipt) ?? 0) * 100) : null;
  /**
   * Prüft, ob die markierten Umsätze zusammen noch in das Ziel passen; null bedeutet passend. Jeder Umsatz wird als
   * eigene Zahlung mit seinem Datum gebucht, deshalb dürfen Zahlungsdaten und Summe von Rechnung oder Beleg abweichen,
   * solange der offene Betrag nicht überschritten wird.
   */
  const togetherError = ((): string | null => {
    if (bulkTargetOpenCents === null) return null;
    const total = Math.abs(selectedCents);
    return total > bulkTargetOpenCents + 1
      ? `Die Summe ${money(total / 100)} ist höher als der offene Betrag ${money(bulkTargetOpenCents / 100)}.`
      : null;
  })();
  /** Was nach dem Zuordnen noch offen bleibt, als Hinweis neben der Auswahl. */
  const togetherRest = bulkTargetOpenCents !== null && !togetherError ? Math.max(0, bulkTargetOpenCents - Math.abs(selectedCents)) / 100 : null;

  const toggleSelected = (ids: string[], on: boolean) => setSelected(current => on
    ? Array.from(new Set([...current, ...ids]))
    : current.filter(id => !ids.includes(id)));

  /** Jeden markierten Umsatz einzeln ohne Beleg buchen, mit der gewählten Kategorie und dem Steuersatz. */
  const bookSeparately = async () => {
    if (operationRef.current || mixedSelection || selectedTransactions.length === 0) return;
    operationRef.current = true;
    setBulkBusy(true); setError(''); setNotice('');
    const override: ManualChoice = { category: bulkCategory || defaultBulkCategory, taxRate: effectiveBulkTaxRate };
    let done = 0;
    const problems: string[] = [];
    for (const transaction of selectedTransactions) {
      try {
        if (await book(transaction, 'manual', override)) done += 1;
      } catch (bookError) {
        problems.push(`${transaction.counterparty || transaction.purpose || transaction.date}: ${bookError instanceof Error ? bookError.message : 'fehlgeschlagen'}`);
      }
    }
    operationRef.current = false;
    setBulkBusy(false);
    setSelected(current => current.filter(id => !stateRef.current?.decisions[id]));
    if (done) setNotice(`${done} ${done === 1 ? 'Umsatz' : 'Umsätze'} ohne Beleg gebucht.`);
    if (problems.length) setError(problems.join(' '));
  };

  /**
   * Mehrere markierte Umsätze auf eine Rechnung oder einen Beleg verteilen. Jeder Umsatz wird als eigene Zahlung mit seinem
   * Datum gebucht (Zuflussprinzip); was vom Betrag übrig bleibt, bleibt als Rest am Beleg bzw. an der Rechnung offen.
   */
  const bookTogether = async () => {
    if (operationRef.current || mixedSelection || togetherError || selectedTransactions.length === 0 || !bulkTarget) return;
    operationRef.current = true;
    setBulkBusy(true); setError(''); setNotice('');
    let done = 0;
    const problems: string[] = [];
    try {
      for (const member of selectedTransactions) {
        try {
          if (await book(member, bulkTarget)) done += 1;
          else break;
        } catch (bookError) {
          problems.push(`${member.counterparty || member.purpose || member.date}: ${bookError instanceof Error ? bookError.message : 'fehlgeschlagen'}`);
          break;
        }
      }
    } finally {
      operationRef.current = false;
      setBulkBusy(false);
    }
    setSelected(current => current.filter(id => !stateRef.current?.decisions[id]));
    if (done) {
      if (done === selectedTransactions.length) setBulkTarget('');
      setNotice(`${done} ${done === 1 ? 'Umsatz' : 'Umsätze'} als ${done === 1 ? 'Zahlung' : 'Zahlungen'} zugeordnet.`);
    }
    if (problems.length) setError(problems.join(' '));
  };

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
    if (suggestion.kind === 'transit') return { text: suggestion.reason, tone: 'text-gray-600' };
    const target = suggestion.kind === 'invoice'
      ? openInvoices.find(item => item.invoice.id === suggestion.invoiceId)?.invoice
      : undefined;
    const receipt = suggestion.kind === 'receipt' ? openReceipts.find(item => item.id === suggestion.receiptId) : undefined;
    const name = target ? `Rechnung ${target.invoiceNumber}` : receipt ? receiptPickLabel(receipt) : '';
    const level = suggestion.confidence === 'high' ? 'Passt' : suggestion.confidence === 'medium' ? 'Wahrscheinlich' : 'Möglich';
    return { text: `${level}: ${name} · ${suggestion.reason}`, tone: suggestion.confidence === 'low' ? 'text-amber-700' : 'text-gray-600' };
  };

  /** Hinweis „Teilzahlung, offen X“ für Umsätze, die einem noch nicht vollständig bezahlten Beleg oder einer solchen Rechnung zugeordnet sind. */
  const restNoteOf = (decision: EuerStartDecision): string => {
    if (decision.kind === 'receipt') {
      const receipt = receipts.find(item => item.id === decision.ref);
      return receipt && isReceiptPartiallyPaid(receipt) ? ` · Teilzahlung, offen ${money(receiptRemainingAmount(receipt) ?? 0)}` : '';
    }
    if (decision.kind === 'invoice') {
      const invoice = invoices.find(item => item.id === decision.ref);
      const rest = invoice ? remainingOf(invoice, paidByInvoice) : 0;
      return invoice && rest > 0.005 && (paidByInvoice.get(invoice.id) || 0) > 0 ? ` · Teilzahlung, offen ${money(rest)}` : '';
    }
    return '';
  };

  /** Die EÜR-Buchung zu einem erledigten Umsatz, damit sie sich direkt öffnen und bearbeiten lässt. */
  const entryIdOf = (transaction: BankTransaction, decision: EuerStartDecision): string | undefined => {
    if (decision.kind === 'manual' || decision.kind === 'booked') return decision.ref;
    if (decision.entryId) return decision.entryId;
    if (decision.kind === 'receipt') return receipts.find(item => item.id === decision.ref)?.linkedEuerEntryId ?? undefined;
    if (decision.kind === 'invoice') {
      // Ältere Zuordnungen kennen die Buchung nicht: die Zahlung mit gleichem Datum und Betrag suchen.
      return entries.find(entry => entry.sourceType === 'invoice_payment' && entry.sourceId === decision.ref && (entry.status || 'active') === 'active'
        && String(entry.entryDate).slice(0, 10) === transaction.date && Math.round(Number(entry.amount) * 100) === Math.round(Math.abs(transaction.amount) * 100))?.id;
    }
    return undefined;
  };

  const rowSelect = (transaction: BankTransaction) => {
    const income = transaction.amount > 0;
    const duplicateEntries = possibleDuplicates(transaction, entries).filter(entry => !entryAssignedElsewhere(entry, transaction.id));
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
        {duplicateEntries.length > 0 && <optgroup label="Schon in der EÜR erfasst">{duplicateEntries.map(entry => <option key={entry.id} value={`dup:${entry.id}`}>{entry.description} · {money(Math.abs(Number(entry.amount)))}</option>)}</optgroup>}
        {income
          ? <optgroup label="Offene Rechnungen">{openInvoices.map(({ invoice, remaining }) => <option key={invoice.id} value={`inv:${invoice.id}`}>{invoice.invoiceNumber} · {invoice.customerName} · {money(remaining)}</option>)}</optgroup>
          : <optgroup label="Belege">{openReceipts.map(receipt => <option key={receipt.id} value={`rec:${receipt.id}`}>{receiptPickLabel(receipt)}</option>)}</optgroup>}
        <option value="manual">Ohne Beleg buchen …</option>
        <option value="transit">Geldtransit (nicht buchen)</option>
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
  const openReceiptCount = receipts.filter(receipt => receipt.ocrStatus === 'completed' && receiptGrossAmount(receipt) !== null && (receiptRemainingAmount(receipt) ?? 0) > 0.005).length;
  const manualCount = yearTransactions.filter(transaction => isManualDecision(state?.decisions[transaction.id])).length;
  const doneByKind = (kind: EuerStartDecision['kind']) => yearTransactions.filter(transaction => state?.decisions[transaction.id]?.kind === kind).length;
  const unbookedCount = yearTransactions.filter(transaction => isUnbookedDecision(state?.decisions[transaction.id])).length;

  return (
    <div className={`page-root space-y-4 sm:space-y-6 ${step === 2 ? FILL_PAGE : ''}`}>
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
      <section className={`rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6 ${step === 2 ? 'sm:flex sm:min-h-0 sm:flex-1 sm:flex-col' : ''}`}>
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
          <div className="flex min-h-0 flex-1 flex-col gap-4">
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

            <div className="flex min-h-0 flex-1 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Umsätze filtern">
              {([['open', 'Offen', progress.open], ['done', 'Erledigt', progress.done], ['manual', 'Manuell gebucht', manualCount], ['all', 'Alle', progress.total]] as const).map(([key, label, count]) => (
                <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)} className="filter-chip">{label}<span className="filter-chip-count">{count}</span></button>
              ))}
              <select value={sortMode} onChange={event => setSortMode(event.target.value as SortMode)} aria-label="Sortierung" title="Ähnliche Abbuchungen untereinander anzeigen" className="form-input form-input-compact ml-auto w-auto min-w-0 max-w-full [field-sizing:content]">
                {SORT_LABELS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </div>

            {openTransit.count > 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700">
                <ArrowLeftRight className="h-4 w-4 shrink-0 text-primary-custom" aria-hidden="true" />
                <p className="min-w-0 flex-1 basis-60">
                  <span className="font-medium text-gray-900">{openTransit.count} {openTransit.count === 1 ? 'Umsatz' : 'Umsätze'} von {openTransit.names} erkannt.</span>{' '}
                  Die Umsätze kommen über den Import in der EÜR (Buchung erfassen → Zahlungsdienstleister importieren). Auszahlungen hier nur als Geldtransit markieren, sonst zählen die Einnahmen doppelt.
                </p>
                <button type="button" onClick={() => onNavigate('euer', 'payment-import')} className="shrink-0 text-xs text-primary-custom underline">Zum {openTransit.names}-Import</button>
              </div>
            )}

            {selectedTransactions.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-primary-custom bg-primary-light-custom p-3 text-sm">
                <span className="font-medium text-gray-900">{selectedTransactions.length} {selectedTransactions.length === 1 ? 'Umsatz' : 'Umsätze'} markiert · {money(selectedCents / 100)}</span>
                {mixedSelection ? <span className="text-amber-800">Eingänge und Abgänge bitte getrennt markieren.</span> : (
                  <>
                    <select aria-label="Zuordnung für Auswahl" value={bulkTarget} onChange={event => setBulkTarget(event.target.value)} disabled={!canWrite || bulkBusy} className="form-input form-input-compact w-auto min-w-0 max-w-full [field-sizing:content]">
                      <option value="">Zuordnen …</option>
                      {selectedIsIncome
                        ? <optgroup label="Offene Rechnungen">{openInvoices.map(({ invoice, remaining }) => <option key={invoice.id} value={`inv:${invoice.id}`}>{invoice.invoiceNumber} · {invoice.customerName} · {money(remaining)}</option>)}</optgroup>
                        : <optgroup label="Belege">{openReceipts.map(receipt => <option key={receipt.id} value={`rec:${receipt.id}`}>{receiptPickLabel(receipt)}</option>)}</optgroup>}
                      <option value="manual">Ohne Beleg buchen …</option>
                    </select>
                    {bulkTarget === 'manual' && (
                      <>
                        <select aria-label="Kategorie für Auswahl" value={bulkCategory || defaultBulkCategory} onChange={event => setBulkCategory(event.target.value as EuerEntryCategory)} className="form-input form-input-compact w-auto min-w-0 max-w-full [field-sizing:content]">
                          {(selectedIsIncome ? INCOME_CATEGORIES : EXPENSE_CATEGORIES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                        </select>
                        {!smallBusiness && (
                          <select aria-label="Steuersatz für Auswahl" value={effectiveBulkTaxRate} onChange={event => setBulkTaxRate(Number(event.target.value))} className="form-input form-input-compact w-24">
                            {[0, 7, 19].map(rate => <option key={rate} value={rate}>{rate} %</option>)}
                          </select>
                        )}
                        {bulkSuggestion.shared && !bulkCategory && bulkTaxRate === null && <span className="text-xs text-gray-600">Vorschlag</span>}
                        <button type="button" onClick={() => void bookSeparately()} disabled={!canWrite || busyKey !== null || bulkBusy} className="btn-primary inline-flex min-h-8 items-center rounded-lg px-3 py-1 text-xs font-medium text-white hover:brightness-90">{selectedTransactions.length} einzeln buchen</button>
                      </>
                    )}
                    {(bulkTargetInvoice || bulkTargetReceipt) && (
                      <>
                        {togetherError
                          ? <span className="text-xs text-amber-800">{togetherError}</span>
                          : togetherRest !== null && <span className="text-xs text-gray-600">{togetherRest > 0.005 ? `Danach noch offen: ${money(togetherRest)}` : 'Danach vollständig bezahlt'}</span>}
                        <button type="button" onClick={() => void bookTogether()} disabled={!canWrite || busyKey !== null || bulkBusy || !!togetherError} className="btn-primary inline-flex min-h-8 items-center rounded-lg px-3 py-1 text-xs font-medium text-white hover:brightness-90" title="Jeder markierte Umsatz wird als eigene Zahlung mit seinem Datum gebucht">Als Zahlungen zuordnen</button>
                      </>
                    )}
                  </>
                )}
                <button type="button" onClick={() => { setSelected([]); setBulkTarget(''); }} className="ml-auto text-xs text-primary-custom underline">Auswahl aufheben</button>
              </div>
            )}
            {loading ? <p className="flex items-center gap-2 text-sm text-gray-600"><Loader2 className="h-4 w-4 animate-spin" />Rechnungen und Belege werden geladen …</p> : visibleTransactions.length === 0 ? (
              <p className="rounded-lg border border-dashed border-gray-300 bg-gray-50 px-4 py-8 text-center text-sm text-gray-600">{filter === 'open' ? 'Alle Umsätze sind erledigt. Weiter zum Abschluss.' : filter === 'manual' ? 'Noch kein Umsatz wurde von Hand gebucht.' : 'Keine Umsätze in dieser Ansicht.'}</p>
            ) : (
              <ul className="max-h-[32rem] min-h-[14rem] flex-1 divide-y sm:max-h-none divide-gray-200 overflow-y-auto rounded-xl border border-gray-200">
                {visibleTransactions.map((transaction, index) => {
                  const decision = state.decisions[transaction.id];
                  const suggestion = suggestions.get(transaction.id);
                  const label = suggestionLabel(suggestion);
                  const value = choiceOf(transaction);
                  const rowBusy = busyKey === transaction.id;
                  const manualChoice = manualOf(transaction);
                  const categoryHint = value === 'manual' && !manual[transaction.id] ? categorySuggestionOf(transaction) : null;
                  const duplicates = possibleDuplicates(transaction, entries);
                  const categories = transaction.amount > 0 ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
                  const alreadyInEuer = suggestion?.kind === 'booked' && choices[transaction.id] === undefined;
                  const transitSuggested = suggestion?.kind === 'transit' && choices[transaction.id] === undefined;
                  const rowName = transaction.counterparty || transaction.purpose || 'Umsatz';
                  const canBook = canWrite && busyKey === null && !bulkBusy && (value !== '' || alreadyInEuer);
                  const shortDate = formatDate(transaction.date, locale, 'DD.MM.YYYY');
                  const groupKey = sortMode === 'group' ? similarityKey(transaction) : '';
                  const group = groupKey && (index === 0 || similarityKey(visibleTransactions[index - 1]) !== groupKey) ? groupTotals.get(groupKey) : undefined;
                  return (
                    <Fragment key={transaction.id}>
                    {group && (
                      <li className="flex items-center justify-between gap-3 bg-gray-50 px-3 py-1.5 text-xs font-semibold text-gray-600 sm:px-4">
                        <span className="flex min-w-0 items-center gap-2">
                          {canWrite && (() => {
                            const members = visibleTransactions.filter(item => similarityKey(item) === groupKey && !state.decisions[item.id]);
                            const allSelected = members.length > 0 && members.every(item => selectedSet.has(item.id));
                            return members.length ? <input type="checkbox" checked={allSelected} onChange={() => toggleSelected(members.map(item => item.id), !allSelected)} aria-label={`Gruppe ${group.name} auswählen`} className="h-4 w-4 shrink-0 rounded border-gray-300 text-primary-custom focus:ring-primary-custom" /> : null;
                          })()}
                          <span className="min-w-0 truncate">{group.name}</span>
                        </span>
                        <span className="shrink-0 tabular-nums">{group.count} {group.count === 1 ? 'Umsatz' : 'Umsätze'} · {money(group.sum)}</span>
                      </li>
                    )}
                    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-3 py-2.5 sm:grid-cols-[5.5rem_minmax(0,1fr)_auto] sm:px-4 2xl:grid-cols-[6rem_minmax(0,1fr)_7.5rem_minmax(0,26rem)]">
                      <span className="hidden text-sm tabular-nums text-gray-600 sm:block">{shortDate}</span>
                      <div className="flex min-w-0 items-center gap-2.5">
                        {canWrite && !decision && <input type="checkbox" checked={selectedSet.has(transaction.id)} onChange={() => toggleSelected([transaction.id], !selectedSet.has(transaction.id))} aria-label={`${transaction.counterparty || transaction.purpose || 'Umsatz'} auswählen`} className="h-4 w-4 shrink-0 rounded border-gray-300 text-primary-custom focus:ring-primary-custom" />}
                        <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-gray-900" title={transaction.counterparty || transaction.purpose}>{transaction.counterparty || transaction.purpose || 'Ohne Angabe'}</p>
                        <p className={`truncate text-xs tabular-nums text-gray-500 ${transaction.counterparty ? '' : 'sm:hidden'}`} title={transaction.purpose}>
                          <span className="sm:hidden">{shortDate}{transaction.counterparty ? ' · ' : ''}</span>{transaction.counterparty ? (transaction.purpose || '—') : ''}
                        </p>
                        </div>
                      </div>
                      <span className={`text-right text-sm font-medium tabular-nums ${transaction.amount > 0 ? 'text-emerald-700' : 'text-gray-900'}`}>{money(transaction.amount)}</span>
                      {decision ? (
                        <div className="col-span-2 flex items-center justify-between gap-2 text-sm text-gray-700 sm:col-span-3 2xl:col-span-1">
                          <span className="flex min-w-0 items-center gap-2"><CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" /><span className="truncate">
                            {decision.kind === 'ignored' ? 'Nicht gebucht (privat)' : decision.kind === 'transit' ? `Geldtransit${decision.provider ? ` (${PAYMENT_PROVIDER_LABELS[decision.provider]})` : ''}, nicht gebucht` : decision.kind === 'booked' ? 'Schon in der EÜR' : decision.kind === 'manual' ? `Gebucht: ${decision.label}` : `Verknüpft: ${decision.label}${restNoteOf(decision)}`}
                          </span></span>
                          <span className="flex shrink-0 items-center gap-3">
                          {(() => {
                            const entryId = entryIdOf(transaction, decision);
                            return entryId ? <button type="button" onClick={() => onNavigate('euer', `edit:${entryId}`)} className="shrink-0 text-xs text-primary-custom underline" title="Die zugehörige EÜR-Buchung öffnen, zum Beispiel zum Prüfen oder Löschen">Buchung öffnen</button> : null;
                          })()}
                          {(isUnbookedDecision(decision) || decision.kind === 'booked') && canWrite && <button type="button" onClick={() => undoDecision(transaction)} className="shrink-0 text-xs text-primary-custom underline">Zurück</button>}
                          </span>
                        </div>
                      ) : (
                        <div className="col-span-2 min-w-0 max-w-xl space-y-1 sm:col-span-3 2xl:col-span-1 2xl:max-w-none">
                          <div className={`flex items-center gap-2 ${transitSuggested ? 'flex-wrap sm:flex-nowrap' : ''}`}>
                            {alreadyInEuer ? (
                              <>
                                <span className="flex min-w-0 flex-1 items-center gap-2 text-sm text-emerald-700"><CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" /><span className="truncate" title="Schon in der EÜR gebucht">Schon gebucht</span></span>
                                {canWrite && <button type="button" onClick={() => setChoices(current => ({ ...current, [transaction.id]: '' }))} disabled={rowBusy || bulkBusy} className="shrink-0 text-xs text-primary-custom underline" title="Einer Rechnung oder einem Beleg zuordnen">Ändern</button>}
                              </>
                            ) : transitSuggested && suggestion?.kind === 'transit' ? (
                              <>
                                <span className="flex min-w-0 flex-1 basis-[60%] items-center gap-2 text-sm text-gray-700 sm:basis-0"><ArrowLeftRight className="h-4 w-4 shrink-0 text-primary-custom" aria-hidden="true" /><span className="truncate" title={`Geldtransit (${PAYMENT_PROVIDER_LABELS[suggestion.provider]})`}>Geldtransit ({PAYMENT_PROVIDER_LABELS[suggestion.provider]})</span></span>
                                {canWrite && <button type="button" onClick={() => setChoices(current => ({ ...current, [transaction.id]: '' }))} disabled={rowBusy || bulkBusy} className="shrink-0 text-xs text-primary-custom underline disabled:cursor-not-allowed disabled:opacity-40" title="Einer Rechnung oder einem Beleg zuordnen oder anders buchen">Ändern</button>}
                              </>
                            ) : rowSelect(transaction)}
                            {transitSuggested ? (
                              <button type="button" onClick={() => void bookOne(transaction)} disabled={!canBook} className="action-button !min-h-8 w-full shrink-0 justify-center !px-2.5 !py-1 text-xs disabled:cursor-not-allowed disabled:opacity-40 sm:w-auto" aria-label={`${rowName} als Geldtransit markieren`}>
                                {rowBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}Als Geldtransit markieren
                              </button>
                            ) : (
                            <button type="button" onClick={() => void bookOne(transaction)} disabled={!canBook} className="action-icon-button shrink-0 text-primary-custom disabled:cursor-not-allowed disabled:opacity-40" title={alreadyInEuer ? 'Als erledigt markieren' : value === 'transit' ? 'Als Geldtransit markieren' : 'Buchen'} aria-label={`${rowName} ${alreadyInEuer ? 'als erledigt markieren' : value === 'transit' ? 'als Geldtransit markieren' : 'buchen'}`}>
                              {rowBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                            </button>
                            )}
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
                              {categoryHint && categoryHint.source !== 'default' && (
                                <span className="min-w-0 truncate text-xs text-gray-600" title={`Vorschlag ${categoryHint.reason}`}>Vorschlag {categoryHint.reason}</span>
                              )}
                            </div>
                          )}
                          {duplicates.length > 0 && <p className="text-xs text-amber-700">Möglicherweise bereits gebucht: {duplicates.slice(0, 3).map(entry => entry.description).join(', ')}{duplicates.length > 3 ? ` und ${duplicates.length - 3} weitere` : ''}. Bitte prüfen.</p>}
                          {label && suggestion?.kind === 'transit' && value !== 'transit' && <p className="text-xs text-amber-700">{label.text}</p>}
                          {label && value !== 'manual' && suggestion?.kind !== 'booked' && !(suggestion?.kind === 'transit' && value !== 'transit') && <p className={`text-xs ${suggestion?.kind === 'transit' ? 'sm:truncate' : 'truncate'} ${label.tone}`} title={label.text}>{label.text}</p>}
                        </div>
                      )}
                    </li>
                    </Fragment>
                  );
                })}
              </ul>
            )}
            </div>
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
              <div><dt className="text-gray-500" title="Schon in der EÜR, privat oder Geldtransit">Schon vorhanden / nicht gebucht</dt><dd className="text-xl font-semibold tabular-nums text-gray-900">{doneByKind('booked') + unbookedCount}</dd></div>
            </dl>
            <div className="space-y-2 border-t border-gray-200 pt-4 text-sm text-gray-700">
              <p className="font-medium text-gray-900">Das kann noch offen sein</p>
              <p>{openReceiptCount === 0 ? 'Alle erkannten Belege sind einer Zahlung zugeordnet.' : `${openReceiptCount} ${openReceiptCount === 1 ? 'Beleg ist' : 'Belege sind'} noch nicht vollständig einer Zahlung zugeordnet (Bar- oder Privatzahlungen stehen nicht auf dem Konto).`}</p>
              <p>{openInvoices.length === 0 ? 'Es gibt keine offenen Rechnungen.' : `${openInvoices.length} ${openInvoices.length === 1 ? 'Rechnung ist' : 'Rechnungen sind'} noch nicht bezahlt.`}</p>
              <div className="flex flex-wrap gap-2 pt-1">
                {progress.open > 0 && <button type="button" onClick={() => { setFilter('open'); goToStep(2); }} className="btn-primary inline-flex min-h-8 items-center rounded-lg px-3 py-1 text-xs font-medium text-white hover:brightness-90">{progress.open} offene {progress.open === 1 ? 'Umsatz' : 'Umsätze'} zuordnen</button>}
                <button type="button" onClick={() => { setFilter('all'); goToStep(2); }} className="action-button text-xs">Alle Umsätze ansehen</button>
                {openReceiptCount > 0 && <button type="button" onClick={() => onNavigate('euer')} className="action-button text-xs">Belege in der EÜR prüfen</button>}
                {openInvoices.length > 0 && <button type="button" onClick={() => onNavigate('invoices')} className="action-button text-xs">Rechnungen öffnen</button>}
              </div>
            </div>
          </div>
        )}

        <footer className="mt-4 flex shrink-0 items-center justify-between gap-2 sm:mt-5">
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
