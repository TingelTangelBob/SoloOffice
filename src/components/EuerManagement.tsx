import { FormEvent, Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { jsPDF } from 'jspdf';
import {
  AlertTriangle,
  ArrowRight,
  Calculator,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Eye,
  FileJson,
  FileOutput,
  FileScan,
  FileText,
  History,
  Info,
  Landmark,
  EyeOff,
  Loader2,
  Pencil,
  Plus,
  ReceiptText,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import { useCompany } from '../context/CompanyContext';
import { useCustomers } from '../context/CustomerContext';
import { useInvoices } from '../context/InvoiceContext';
import { apiService } from '../services/api';
import type {
  CreditNote,
  EuerEntry,
  EuerEntryCategory,
  EuerEntryHistory,
  EuerEntryPayload,
  EuerEntrySourceType,
  EuerEntryType,
  EuerVatFields,
  FixedAsset,
  IncomeSource,
  Receipt,
} from '../types';
import { formatCurrency, formatDate, parseLocalizedNumber } from '../utils/formatters';
import { LocalizedNumberInput } from './LocalizedNumberInput';
import { VatFieldsEditor } from './VatFieldsEditor';
import { resolveTaxParams } from '../../backend/shared/taxParams/index.js';
import { suggestVatFromLegacy, validateVatAmounts } from '../utils/vatEntryForm';
import { PageHeader } from './PageHeader';
import { euerCategoryLabels } from '../utils/euerCategories';
import { incomeSourceTotals } from '../utils/incomeSourceTotals';
import { Notice } from './Notice';
import { HintPanel } from './HintPanel';
import { ActionMenu, ActionMenuItem } from './ActionMenu';
import { SortableTableHeader } from './SortableTableHeader';
import { sortByTableState, type SortState } from '../utils/tableSort';
import { DialogShell } from './DialogShell';
import { EuerForecastDialog } from './EuerForecastDialog';
import { useElementWidth } from '../hooks/useElementWidth';
import { ACTION_MENU_COLUMN_WIDTH, listTableLayout } from '../utils/tableLayout';
import { useFeedback } from '../context/FeedbackContext';
import { SkeletonBlock, TableSkeleton } from './TableSkeleton';
import { EmptyState } from './EmptyState';
import { ImportWizard } from './ImportWizard';
import { PaymentProviderImportDialog } from './PaymentProviderImportDialog';
import { getTerminology } from '../utils/terminology';
import { DueRecurringExpensesNotice } from './DueRecurringExpensesNotice';
import { RecurringExpenseDialog } from './RecurringExpenseDialog';
import { EuerAllowanceDialog } from './EuerAllowanceDialog';
import { financeApi } from '../services/financeApi';
import type { EuerForecastPlan } from '../services/financeApi';
import type { EuerAllowanceSeries, EuerAllowanceSeriesPayload, IncomeTaxItem, IncomeTaxItemPayload, RecurringExpense, RecurringExpensePayload, RecurringExpenseRun } from '../types/finance';
import { projectEuerYear } from '../../backend/shared/forecast/euerProjection.js';
import { detectAllowanceIssues, formatMonthSet, getAllowanceDefinition } from '../../backend/shared/allowances.js';
import { localDateKey } from '../utils/workLocationDays';
import { useAuth } from '../context/AuthContext';
import { DocumentPreview } from './DocumentPreview';
import { createInvoiceAttachmentPreviewDocuments } from '../utils/previewDocuments';
import type { PreviewDocument } from '../utils/previewDocuments';
import { loadImportedInvoiceOriginal } from '../utils/pdfLazy';
import { blobToBase64 } from '../utils/blobUtils';
import { RECEIPT_UPLOAD_ACCEPT, uploadReceiptFiles } from '../utils/receiptUpload';
import { sessionWriteBoundary } from '../utils/sessionWriteBoundary';
import { FloatingInfoTooltip } from './InfoTooltip';
import { getEuerHistoryChanges, isActiveEuerEntry } from '../utils/euerHistory';
import { depreciationTotalForYear } from '../../backend/shared/depreciation.js';
import { findAssetPurchaseCandidates } from '../../backend/shared/assetPurchaseMatch.js';
import { EUER_START_EVENT, euerStartStatus, readEuerStart, readEuerStartView, writeEuerStart, writeEuerStartView } from '../utils/euerStart';
import { receiptOptionLabels, receiptReferenceDate, sortReceiptsForPicker } from '../utils/receiptLabel';
import { isReceiptPartiallyPaid, receiptGrossAmount, receiptPaidAmount, receiptPaymentSummary, receiptRemainingAmount } from '../utils/receiptPayments';
import { hasIncompleteEuerVat, splitEuerEntryVat, summarizeEuer, type EuerSummaryEntry } from '../utils/euerSummary';
import { legalFormLabel, taxBusinessTypeLabel } from '../utils/companyLabels';
/** Feste Spaltenbreiten inklusive Innenabstand; die Beschreibung nimmt den Rest ein. */
const EUER_COLUMN_WIDTHS = { date: 120, category: 240, categoryCompact: 170, source: 112, amount: 128 } as const;
const EUER_WIDE_TABLE_MIN_WIDTH = 960;
const EUER_TABLE_LAYOUT = listTableLayout({
  baseColumnsWidth: EUER_COLUMN_WIDTHS.date + EUER_COLUMN_WIDTHS.category + EUER_COLUMN_WIDTHS.source + EUER_COLUMN_WIDTHS.amount,
  flexibleColumnMinWidth: 200,
  maxActions: 5,
});
const INCOME_PROJECTION_HELP = 'Optional: Für künftige Monate wird der Durchschnitt der Ist-Einnahmen der letzten abgeschlossenen Monate angesetzt. Im laufenden Monat zählt nur der Rest bis zu diesem Durchschnitt. Standard ist aus.';
const incomeProjectionKey = (workspaceId: string | null) => `solooffice:euer-income-projection:${workspaceId ?? 'none'}`;
function readIncomeProjection(workspaceId: string | null): { enabled: boolean; months: number } {
  try {
    const parsed = JSON.parse(localStorage.getItem(incomeProjectionKey(workspaceId)) || 'null') as { enabled?: unknown; months?: unknown } | null;
    const months = Number(parsed?.months);
    return { enabled: parsed?.enabled === true, months: [3, 6, 12].includes(months) ? months : 3 };
  } catch { return { enabled: false, months: 3 }; }
}
const MONTHLY_AVERAGE_HELP = 'Der feste Jahresdurchschnitt teilt die Jahressumme durch 12. Der zweite Wert teilt im laufenden Jahr durch die bisher erreichten Monate und in anderen Jahren durch Monate mit Buchungen.';

type EntryDraft = {
  entryType: EuerEntryType;
  entryDate: string;
  description: string;
  category: EuerEntryCategory;
  amount: string;
  taxRate: string;
  notes: string;
  sourceType: EuerEntrySourceType;
  sourceId: string;
  correctionReason: string;
  /** Kundenbezug einer Einnahme ohne Rechnung. */
  customerId: string;
  /** Einkommensquelle einer manuellen Einnahme (SO-82). */
  incomeSourceId: string;
  vatFields: EuerVatFields;
};

interface EuerRow {
  id: string;
  entryType: EuerEntryType;
  entryDate: string;
  description: string;
  category: EuerEntryCategory;
  amount: number;
  taxRate: number;
  notes?: string;
  automatic: boolean;
  sourceLabel?: string;
  sourceId?: string;
  invoiceId?: string;
  status?: 'active' | 'voided';}

const categoryLabels = euerCategoryLabels;

const expenseCategories: EuerEntryCategory[] = [
  'materials', 'office', 'software', 'telecommunications', 'travel', 'vehicle',
  'marketing', 'professional_services', 'insurance', 'bank_fees', 'rent', 'memberships', 'allowance', 'other_expense',
];

const categorySuggestions: Array<{ category: EuerEntryCategory; words: string[] }> = [
  { category: 'allowance', words: ['pauschale', 'pauschalen', 'homeoffice'] },
  { category: 'software', words: ['software', 'cloud', 'hosting', 'lizenz', 'saas'] },
  { category: 'telecommunications', words: ['telefon', 'internet', 'mobilfunk', 'telekommunikation'] },
  { category: 'office', words: ['büro', 'papier', 'drucker', 'schreibwaren', 'toner'] },
  { category: 'materials', words: ['material', 'ware', 'rohstoff', 'ersatzteil'] },
  { category: 'travel', words: ['bahn', 'hotel', 'reise', 'flug', 'taxi', 'übernacht'] },
  { category: 'vehicle', words: ['tank', 'diesel', 'benzin', 'park', 'fahrzeug', 'kfz'] },
  { category: 'marketing', words: ['werbung', 'anzeige', 'marketing', 'druck'] },
  { category: 'professional_services', words: ['beratung', 'steuerberater', 'anwalt', 'fremdleistung'] },
  { category: 'insurance', words: ['versicherung', 'beitrag'] },
  { category: 'bank_fees', words: ['bank', 'gebühr', 'konto', 'transaktion'] },
];

const suggestCategory = (description: string): EuerEntryCategory => {
  const normalized = description.toLocaleLowerCase('de-DE');
  return categorySuggestions.find(item => item.words.some(word => normalized.includes(word)))?.category || 'other_expense';
};

const todayLocal = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
const monthLabel = (locale: string, year: number, month: number) => new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month, 15)));

const emptyDraft = (sourceType: EuerEntrySourceType = 'manual'): EntryDraft => ({
  entryType: sourceType === 'invoice_payment' ? 'income' : 'expense',
  entryDate: todayLocal(),
  description: '',
  category: sourceType === 'invoice_payment' ? 'operating_income' : 'office',
  amount: '',
  taxRate: String(sourceType === 'invoice_payment'
    ? resolveTaxParams(new Date().getFullYear()).params.vat.zeroRate
    : resolveTaxParams(new Date().getFullYear()).params.vat.standardRate),
  notes: '',
  sourceType,
  sourceId: '',
  correctionReason: '',
  customerId: '',
  incomeSourceId: '',
  vatFields: { vatTreatment: null, netAmount: null, vatAmount: null, inputTaxDeductible: null, documentDate: null },
});

const dateKey = (value: Date | string) => String(value).slice(0, 10);
const dismissedPurchaseMatchesKey = (workspaceId: string | null | undefined) => `solooffice:euer-asset-purchase-dismissed:${workspaceId ?? 'none'}`;
function readDismissedPurchaseMatches(workspaceId: string | null | undefined): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(dismissedPurchaseMatchesKey(workspaceId)) || '[]');
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch { return []; }
}

const dismissedHintsKey = (workspaceId: string | null | undefined) => `solooffice:euer-hints-dismissed:${workspaceId ?? 'none'}`;
function readDismissedHints(workspaceId: string | null | undefined): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(dismissedHintsKey(workspaceId)) || '[]');
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch { return []; }
}

/** Warum ein Beleg noch nicht direkt gebucht werden kann; leer, wenn die Erkennung einen Betrag geliefert hat. */
const receiptReviewNote = (receipt: Receipt) => {
  if (receipt.ocrStatus === 'failed') return 'Erkennung fehlgeschlagen';
  if (receipt.ocrStatus !== 'completed') return 'wird noch erkannt';
  return receipt.extractedData?.grossAmount == null ? 'Betrag nicht erkannt' : '';
};

/** Übernimmt die erkannten Belegdaten in einen Buchungsentwurf; der Nutzer prüft und bestätigt im Dialog. */
/** `openAmount`: Restbetrag eines angezahlten Belegs; ohne Angabe gilt der Bruttobetrag des Belegs. */
const applyReceiptToDraft = (current: EntryDraft, receipt: Receipt, openAmount?: number | null): EntryDraft => ({
  ...current,
  sourceType: 'receipt',
  sourceId: receipt.id,
  description: receipt.extractedData.vendorName || receipt.name,
  amount: openAmount != null ? String(openAmount) : receipt.extractedData.grossAmount != null ? String(receipt.extractedData.grossAmount) : current.amount,
  taxRate: receipt.extractedData.taxRate != null ? String(receipt.extractedData.taxRate) : current.taxRate,
  category: receipt.extractedData.suggestedCategory || current.category,
  vatFields: { ...current.vatFields, documentDate: receipt.extractedData.documentDate || current.vatFields.documentDate },
});
const sourceLabels: Record<EuerEntrySourceType, string> = {
  manual: 'Manuell',
  invoice_payment: 'Rechnungszahlung',
  receipt: 'Beleg',
  correction: 'Korrektur',
  recurring_expense: 'Fixkosten',
  vat_payment: 'Umsatzsteuer',
};

interface EuerManagementProps {
  onNavigate?: (page: string, filter?: string) => void;
  /** `new` öffnet direkt eine neue Ausgabe (Schnellzugriff der Übersicht). */
  initialAction?: string;
}

export function EuerManagement({ onNavigate, initialAction }: EuerManagementProps) {
  const { confirm, notify } = useFeedback();
  const { can, workspace } = useAuth();
  const workspaceId = workspace?.id ?? null;
  const { invoices, refreshInvoices } = useInvoices();
  const { company } = useCompany();
  const currentYear = new Date().getFullYear();
  const locale = company?.locale || 'de-DE';
  const { ref: tableRef, width: tableWidth } = useElementWidth<HTMLDivElement>();
  const showInlineActions = tableWidth >= EUER_TABLE_LAYOUT.inlineActionsMinWidth;
  // Ab dieser Breite passen Kategorie und Quelle nebeneinander; darunter bleibt die Beschreibung lesbar.
  const wideBookingTable = tableWidth >= EUER_WIDE_TABLE_MIN_WIDTH;
  const [year, setYear] = useState(currentYear);
  const [selectedMonth, setSelectedMonth] = useState<number | null>(null);
  const [allMobileMonths, setAllMobileMonths] = useState(false);
  const [vatIncompleteOnly, setVatIncompleteOnly] = useState(initialAction === 'vat-incomplete');
  const [showVoided, setShowVoided] = useState(false);
  const [bookingSort, setBookingSort] = useState<SortState>({ key: 'date', direction: 'desc' });
  const [allEntries, setEntries] = useState<EuerEntry[]>([]);
  const [forecastPlans, setForecastPlans] = useState<EuerForecastPlan[]>([]);
  const [forecastDraft, setForecastDraft] = useState<Omit<EuerForecastPlan, 'id'>>({ entryType: 'expense', date: `${currentYear}-${String(new Date().getMonth() + 1).padStart(2, '0')}-01`, description: '', category: null, amount: 0 });
  const [editingForecastId, setEditingForecastId] = useState<string | null>(null);
  const [forecastFormOpen, setForecastFormOpen] = useState(false);
  const [forecastDialogOpen, setForecastDialogOpen] = useState(false);
  const [allowanceSeries, setAllowanceSeries] = useState<EuerAllowanceSeries[]>([]);
  const [recurringExpenses, setRecurringExpenses] = useState<RecurringExpense[]>([]);
  const [recurringRuns, setRecurringRuns] = useState<RecurringExpenseRun[]>([]);
  const [incomeTaxItems, setIncomeTaxItems] = useState<IncomeTaxItem[]>([]);
  const [incomeProjection, setIncomeProjection] = useState(() => readIncomeProjection(workspaceId));
  const [monthsWithForecast, setMonthsWithForecast] = useState(false);
  const [bookingSeriesId, setBookingSeriesId] = useState<string | null>(null);
  const entries = useMemo(() => allEntries.filter(entry => Number(entry.euerYear ?? dateKey(entry.entryDate).slice(0, 4)) === year), [allEntries, year]);
  const activeEntries = useMemo(() => entries.filter(isActiveEuerEntry), [entries]);
  const paymentEntries = useMemo(() => allEntries.filter(entry => isActiveEuerEntry(entry)
    && entry.sourceType === 'invoice_payment' && entry.entryType === 'income'
    && entry.sourceId && Number(entry.amount) > 0 && /^\d{4}-\d{2}-\d{2}$/.test(dateKey(entry.entryDate))), [allEntries]);
  const [creditNotes, setCreditNotes] = useState<CreditNote[]>([]);
  const [loading, setLoading] = useState(true);
  const [entriesLoadedScope, setEntriesLoadedScope] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isPaymentImportOpen, setIsPaymentImportOpen] = useState(false);
  const { customers } = useCustomers();
  const terminology = getTerminology(company?.terminologyProfile);
  const customerNames = useMemo(() => new Map(customers.map(customer => [customer.id, customer.name])), [customers]);
  const [dialogEntry, setDialogEntry] = useState<EuerEntry | null | undefined>(undefined);
  const [quickExpenseMonth, setQuickExpenseMonth] = useState<number | null>(null);
  const isQuickExpense = quickExpenseMonth !== null && !dialogEntry;
  const quickExpenseDates = quickExpenseMonth === null ? null : {
    label: `${monthLabel(locale, year, quickExpenseMonth)} ${year}`,
    firstDay: new Date(Date.UTC(year, quickExpenseMonth, 1)).toISOString().slice(0, 10),
    lastDay: new Date(Date.UTC(year, quickExpenseMonth + 1, 0)).toISOString().slice(0, 10),
  };
  const [draft, setDraft] = useState<EntryDraft>(emptyDraft());
  const [incomeSources, setIncomeSources] = useState<IncomeSource[]>([]);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const receiptFileInput = useRef<HTMLInputElement>(null);
  const [uploadingReceipt, setUploadingReceipt] = useState(false);
  const [receiptRevision, setReceiptRevision] = useState(0);
  useEffect(() => { setUploadingReceipt(false); }, [workspaceId]);
  const [fixedAssets, setFixedAssets] = useState<FixedAsset[]>([]);
  const [fixedAssetsFailed, setFixedAssetsFailed] = useState(false);
  const [receiptsLoaded, setReceiptsLoaded] = useState(false);
  const isEntryDialogOpen = dialogEntry !== undefined;
  // Belege werden auch ohne geöffneten Dialog gebraucht: Hinweise zu Belegen ohne Buchung und zum Kontoauszug.
  useEffect(() => {
    let active = true;
    apiService.getReceipts()
      .then(list => { if (active) { setReceipts(list); setReceiptsLoaded(true); } })
      .catch(() => { if (active) { setReceipts([]); setReceiptsLoaded(false); } });
    return () => { active = false; };
  }, [isEntryDialogOpen, entriesLoadedScope, receiptRevision]);
  // Eine Verknüpfung zählt nur, wenn die Buchung aktiv ist; gelöschte oder stornierte Buchungen geben den Beleg wieder frei.
  const activeEntryIds = useMemo(() => new Set(allEntries.filter(isActiveEuerEntry).map(entry => entry.id)), [allEntries]);
  const isReceiptFree = useCallback((receipt: Receipt) => !receipt.linkedEuerEntryId || !activeEntryIds.has(receipt.linkedEuerEntryId), [activeEntryIds]);
  // Offene Belege: noch nicht mit einer aktiven EÜR-Buchung verknüpft; der Beleg dieser Buchung bleibt wählbar.
  // Angezahlte Belege (Ratenzahlung) bleiben wählbar, solange ein Rest offen ist.
  const receiptOptions = useMemo(() => sortReceiptsForPicker(receipts.filter(receipt => isReceiptFree(receipt) || isReceiptPartiallyPaid(receipt) || receipt.linkedEuerEntryId === dialogEntry?.id || receipt.id === draft.sourceId)), [receipts, dialogEntry, draft.sourceId, isReceiptFree]);
  /** Betrag, den die bearbeitete Buchung selbst schon zum Beleg beiträgt (zählt nicht als „von anderen bezahlt“). */
  const ownReceiptPayment = useCallback((receipt: Receipt) => dialogEntry && dialogEntry.sourceType === 'receipt' && dialogEntry.sourceId === receipt.id && isActiveEuerEntry(dialogEntry) ? Number(dialogEntry.amount || 0) : 0, [dialogEntry]);
  /** Offener Rest eines Belegs für eine neue oder bearbeitete Buchung; null ohne Bruttobetrag. */
  const receiptOpenAmount = useCallback((receipt: Receipt): number | null => {
    const gross = receiptGrossAmount(receipt);
    if (gross === null) return null;
    const paidByOthers = Math.max(0, Math.round(receiptPaidAmount(receipt) * 100) - Math.round(ownReceiptPayment(receipt) * 100));
    return Math.max(0, Math.round(gross * 100) - paidByOthers) / 100;
  }, [ownReceiptPayment]);
  const [historyEntry, setHistoryEntry] = useState<EuerEntry | null>(null);
  const [history, setHistory] = useState<EuerEntryHistory[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [expenseTemplateEntry, setExpenseTemplateEntry] = useState<EuerEntry | null>(null);
  const [allowanceDialogOpen, setAllowanceDialogOpen] = useState(false);
  const [allowanceDialogKind, setAllowanceDialogKind] = useState<'home_office_day' | 'other_income_tax'>('home_office_day');
  const [documentPreview, setDocumentPreview] = useState<{ isOpen: boolean; documents: PreviewDocument[] }>({ isOpen: false, documents: [] });
  const [previewLoadingInvoiceId, setPreviewLoadingInvoiceId] = useState<string | null>(null);
  const templateWorkspace = useRef(workspace?.id ?? null);
  const entryRequestVersion = useRef(0);
  const historyRequestVersion = useRef(0);
  const handledLinkedEntry = useRef<string | null>(null);
  templateWorkspace.current = workspace?.id ?? null;
  const currentEntriesScope = `${workspaceId ?? ''}:${year}`;
  const entriesReady = !loading && entriesLoadedScope === currentEntriesScope;
  // Die Seite baut beim ersten Laden einmal vollständig auf: Bis Buchungen und
  // fällige Fixkosten da sind, steht ein Skelett, danach blendet alles zusammen
  // ein. Spätere Jahreswechsel laden in der fertigen Seite nach.
  const [dueNoticeSettled, setDueNoticeSettled] = useState(false);
  const [dueNoticeActive, setDueNoticeActive] = useState(false);
  const [initialReady, setInitialReady] = useState(false);
  useEffect(() => {
    if (entriesReady && dueNoticeSettled) setInitialReady(true);
  }, [entriesReady, dueNoticeSettled]);


  const formatAmount = useCallback((amount: number) => formatCurrency(amount, locale, company?.numberFormat, company?.currency), [locale, company?.numberFormat, company?.currency]);
  const receiptLabelFormat = useMemo(() => ({ money: formatAmount, date: (isoDate: string) => formatDate(isoDate, locale, 'DD.MM.YYYY') }), [formatAmount, locale]);
  const receiptLabels = useMemo(() => receiptOptionLabels(receiptOptions, receiptLabelFormat), [receiptOptions, receiptLabelFormat]);

  // Belege des Jahres, die in keiner aktiven Buchung vorkommen (zum Beispiel nach dem Löschen von Buchungen).
  const unbookedReceipts = useMemo(() => sortReceiptsForPicker(receipts.filter(receipt => isReceiptFree(receipt) && receiptReferenceDate(receipt).startsWith(String(year))))
    .sort((left, right) => receiptReferenceDate(left).localeCompare(receiptReferenceDate(right))), [receipts, isReceiptFree, year]);
  const unbookedReceiptLabels = useMemo(() => receiptOptionLabels(unbookedReceipts, receiptLabelFormat), [unbookedReceipts, receiptLabelFormat]);
  // Angezahlte Belege des Jahres: ein Teil ist gebucht, der Rest steht noch aus.
  const partialReceipts = useMemo(() => sortReceiptsForPicker(receipts.filter(receipt => !isReceiptFree(receipt) && isReceiptPartiallyPaid(receipt) && receiptReferenceDate(receipt).startsWith(String(year))))
    .sort((left, right) => receiptReferenceDate(left).localeCompare(receiptReferenceDate(right))), [receipts, isReceiptFree, year]);
  const partialReceiptLabels = useMemo(() => receiptOptionLabels(partialReceipts, receiptLabelFormat), [partialReceipts, receiptLabelFormat]);

  // Der eingelesene Kontoauszug bleibt gespeichert; hier wird gezeigt, was davon noch keiner Buchung zugeordnet ist.
  const [bankStatement, setBankStatement] = useState(() => readEuerStart(workspaceId));
  useEffect(() => {
    const reload = () => setBankStatement(readEuerStart(workspaceId));
    reload();
    window.addEventListener(EUER_START_EVENT, reload);
    return () => window.removeEventListener(EUER_START_EVENT, reload);
  }, [workspaceId]);
  const bankStatus = useMemo(() => bankStatement && entriesReady && receiptsLoaded
    ? euerStartStatus({ ...bankStatement, year }, { entries: allEntries, receipts })
    : null, [allEntries, bankStatement, entriesReady, receipts, receiptsLoaded, year]);
  const hasBankStatementForYear = bankStatement?.transactions.some(transaction => transaction.date.startsWith(String(year)));
  /** Öffnet den Assistenten direkt bei den Umsätzen, offene zuerst. */
  const openBankStatement = (filter: 'open' | 'all') => {
    if (bankStatement && hasBankStatementForYear) {
      writeEuerStart(workspaceId, { ...bankStatement, year, step: 2 });
      writeEuerStartView(workspaceId, { ...readEuerStartView(workspaceId), filter });
    }
    onNavigate?.('euer-start', hasBankStatementForYear ? undefined : `year:${year}`);
  };
  // Vorhandene Buchungsjahre bleiben auch außerhalb des üblichen Zeitraums erreichbar.
  const years = [...new Set([currentYear + 1, ...Array.from({ length: 10 }, (_, index) => currentYear - index), year,
    ...allEntries.map(entry => Number(entry.euerYear ?? dateKey(entry.entryDate).slice(0, 4)))
      .filter(value => Number.isInteger(value) && value >= 1900 && value <= 9999),
  ])].sort((a, b) => b - a);
  const invoiceOptions = useMemo(() => invoices.filter(invoice => invoice.documentType !== 'credit_note'), [invoices]);
  const paymentTotals = useMemo(() => {
    const totals = new Map<string, number>();
    paymentEntries.forEach(entry => {
      if (!entry.sourceId) return;
      totals.set(entry.sourceId, (totals.get(entry.sourceId) || 0) + Number(entry.amount || 0));
    });
    return totals;
  }, [paymentEntries]);
  const getRemainingAmount = useCallback((invoice: { id: string; total: number }, excludingEntryId?: string) => {
    const excluded = excludingEntryId ? paymentEntries.find(entry => entry.id === excludingEntryId && entry.sourceId === invoice.id) : undefined;
    return Math.max(0, Math.round(Number(invoice.total || 0) * 100) - Math.round((paymentTotals.get(invoice.id) || 0) * 100) + Math.round(Number(excluded?.amount || 0) * 100)) / 100;
  }, [paymentEntries, paymentTotals]);
  const entriesById = useMemo(() => new Map(entries.map(entry => [entry.id, entry])), [entries]);

  const loadEntries = useCallback(async () => {
    const request = ++entryRequestVersion.current;
    const targetWorkspace = workspaceId;
    setLoading(true);
    setEntriesLoadedScope(null);
    setError('');
    try {
      // Fixkosten und private Steuerposten sind für die Prognose bzw. den getrennten
      // ESt-Bereich ergänzend; fehlende Rechte dürfen die EÜR nicht blockieren.
      const [entryData, creditNoteData, forecasts, seriesData, expenseData, runData, taxItemData, sourceData, assetData] = await Promise.all([
        apiService.getEuerEntries(undefined, true),
        apiService.getCreditNotes(),
        financeApi.getEuerForecasts(year),
        financeApi.getAllowanceSeries(year),
        financeApi.getExpenses().catch(() => [] as RecurringExpense[]),
        financeApi.getRuns(year).catch(() => [] as RecurringExpenseRun[]),
        can('workspace.settings') ? financeApi.getIncomeTaxItems(year).catch(() => [] as IncomeTaxItem[]) : Promise.resolve([] as IncomeTaxItem[]),
        apiService.getIncomeSources().catch(() => [] as IncomeSource[]),
        // Anlagenverzeichnis nur ergänzend: ohne Daten wird die AfA mit 0 angesetzt und ein Hinweis gezeigt.
        apiService.getFixedAssets().then(list => ({ list, failed: false })).catch(() => ({ list: [] as FixedAsset[], failed: true })),
      ]);
      if (entryRequestVersion.current !== request || templateWorkspace.current !== targetWorkspace) return;
      setEntries(entryData);
      setFixedAssets(assetData.list);
      setFixedAssetsFailed(assetData.failed);
      setCreditNotes(creditNoteData);
      setForecastPlans(forecasts);
      setAllowanceSeries(seriesData);
      setRecurringExpenses(expenseData);
      setRecurringRuns(runData);
      setIncomeTaxItems(taxItemData);
      setIncomeSources(sourceData);
      setEntriesLoadedScope(`${targetWorkspace ?? ''}:${year}`);
    } catch (loadError) {
      if (entryRequestVersion.current === request && templateWorkspace.current === targetWorkspace) setError(loadError instanceof Error ? loadError.message : 'EÜR-Buchungen konnten nicht geladen werden.');
    } finally {
      if (entryRequestVersion.current === request && templateWorkspace.current === targetWorkspace) setLoading(false);
    }
  }, [year, workspaceId, can]);

  useEffect(() => { setIncomeProjection(readIncomeProjection(workspaceId)); }, [workspaceId]);
  useEffect(() => {
    historyRequestVersion.current += 1;
    entryRequestVersion.current += 1; setSelectedMonth(null); setEntries([]); setCreditNotes([]); setForecastPlans([]); setAllowanceSeries([]); setRecurringExpenses([]); setRecurringRuns([]); setIncomeTaxItems([]); setForecastFormOpen(false); setEditingForecastId(null); setError(''); setNotice(''); setHistoryEntry(null); setHistory([]); setExpenseTemplateEntry(null); setAllowanceDialogOpen(false); setBusy(false); setDialogEntry(undefined); setQuickExpenseMonth(null); setDraft(emptyDraft()); setIsImportOpen(false); setLoading(true);
    void loadEntries(); return () => { entryRequestVersion.current += 1; };
  }, [loadEntries]);
  useEffect(() => {
    if (initialAction === 'vat-incomplete') { setVatIncompleteOnly(true); return; }
    if (initialAction !== 'new') return;
    setDraft(emptyDraft());
    setDialogEntry(null);
    setError('');
  }, [initialAction]);

  const legacyPaidInvoices = invoiceOptions.filter(invoice => invoice.status === 'paid' && getRemainingAmount(invoice) > 0.005);
  const legacyPaidCreditNotes = creditNotes.filter(note => note.status === 'paid');

  const allRows = useMemo<EuerRow[]>(() => {
    const manualRows = entries.map(entry => {
      const sourceInvoice = entry.sourceType === 'invoice_payment' ? invoiceOptions.find(invoice => invoice.id === entry.sourceId) : undefined;
      return {
        id: entry.id,
        entryType: entry.entryType,
        entryDate: dateKey(entry.entryDate),
        description: entry.description,
        category: entry.category,
        amount: Number(entry.amount || 0),
        taxRate: Number(entry.taxRate || 0),
        notes: entry.notes,
        automatic: false,
        sourceLabel: entry.category === 'allowance'
          ? 'Pauschale'
          : sourceInvoice
          ? `${sourceLabels.invoice_payment} · ${sourceInvoice.invoiceNumber}`
          : entry.customerId && customerNames.get(entry.customerId)
            ? `${sourceLabels[entry.sourceType || 'manual']} · ${customerNames.get(entry.customerId)}`
            : sourceLabels[entry.sourceType || 'manual'],
        sourceId: entry.sourceId,
        invoiceId: sourceInvoice?.id,
        status: entry.status,
      };
    });
    return manualRows.sort((a, b) => b.entryDate.localeCompare(a.entryDate)
      || b.id.localeCompare(a.id, 'de-DE', { numeric: true, sensitivity: 'base' }));
  }, [customerNames, entries, invoiceOptions]);

  // Der Filter erweitert ausschließlich die Nachweisliste, niemals Summen oder Exporte.
  const rows = useMemo(() => allRows.filter(isActiveEuerEntry), [allRows]);
  const listedRows = showVoided ? allRows : rows;

  const monthFilteredRows = selectedMonth === null
    ? listedRows
    : listedRows.filter(row => Number(row.entryDate.slice(5, 7)) - 1 === selectedMonth);
  const incompleteRows = monthFilteredRows.filter(row => {
    const entry = entriesById.get(row.id);
    return entry && isActiveEuerEntry(entry) ? (!company?.isSmallBusiness && hasIncompleteEuerVat(entry)) : false;
  });
  const incompleteCount = incompleteRows.length;
  const visibleRows = vatIncompleteOnly ? incompleteRows : monthFilteredRows;
  // Sortierung nur für die Anzeige; Summen und Exporte bleiben in der Reihenfolge des Jahres.
  const sortedVisibleRows = useMemo(() => sortByTableState(visibleRows, bookingSort, (row, key) => {
    if (key === 'description') return row.description;
    if (key === 'category') return categoryLabels[row.category];
    if (key === 'source') return row.sourceLabel || 'Manuell';
    if (key === 'amount') return row.entryType === 'expense' ? -Math.abs(row.amount) : row.amount;
    return row.entryDate;
  }), [bookingSort, visibleRows]);
  const handleBookingSort = (key: string) => setBookingSort(current => ({
    key,
    direction: current.key === key ? (current.direction === 'asc' ? 'desc' : 'asc') : (key === 'date' || key === 'amount' ? 'desc' : 'asc'),
  }));
  const monthPrefix = selectedMonth === null ? null : `Im ${monthLabel(locale, year, selectedMonth)}`;
  const hasEuerYearShift = activeEntries.some(entry => entry.euerYear && entry.euerYear !== Number(dateKey(entry.entryDate).slice(0, 4)));
  const emptyBookingsMessage = vatIncompleteOnly
    ? monthPrefix ? `${monthPrefix} sind keine Buchungen mit unvollständigen USt-Angaben vorhanden.` : 'Keine Buchungen mit unvollständigen USt-Angaben.'
    : monthPrefix ? `${monthPrefix} sind keine Buchungen vorhanden.` : 'Keine Buchungen in diesem Zeitraum.';

  const isSmallBusiness = Boolean(company?.isSmallBusiness);
  const incompleteSummaryCount = isSmallBusiness ? 0 : activeEntries.filter(entry => hasIncompleteEuerVat(entry)).length;
  const incompleteSummaryNotice = `${incompleteSummaryCount} ${incompleteSummaryCount === 1 ? 'Buchung hat' : 'Buchungen haben'} ungeklärte USt-Angaben. Ihre Beträge stehen vorläufig brutto in Einnahmen bzw. Ausgaben; Aufstellung und Prognose sind daher nur vorläufig.`;
  // Gespeichert ist immer der Bruttobetrag. Die Aufstellung zerlegt ihn nur für die Anzeige (Regelbesteuerung: netto, USt und Vorsteuer getrennt).
  // AfA des Jahres aus dem Anlagenverzeichnis (inkl. GWG, Sammelposten, Restbuchwert bei Abgang). Sie steckt nur in der
  // Jahresaufstellung und den Jahressummen, nicht in den Monatswerten: AfA ist keine Zahlung eines bestimmten Monats.
  const depreciationYear = useMemo(() => depreciationTotalForYear(fixedAssets, year), [fixedAssets, year]);
  // Mit einer Anlage verknüpfte Kaufbuchungen zählen nur über die AfA (die abziehbare Vorsteuer bleibt Ausgabe).
  const linkedPurchaseIds = useMemo(() => new Set(fixedAssets.map(asset => asset.purchaseEuerEntryId).filter((id): id is string => Boolean(id))), [fixedAssets]);
  /** Einnahmequelle einer Rechnungszahlung vorschlagen: wie die letzte zugeordnete Zahlung desselben Kunden. */
  const incomeSourceForInvoice = (invoice: { id: string; customerId?: string | null }): string => {
    const customerInvoiceIds = new Set(invoiceOptions.filter(item => item.id === invoice.id || (invoice.customerId && item.customerId === invoice.customerId)).map(item => item.id));
    const previous = entries
      .filter(entry => entry.entryType === 'income' && entry.status !== 'voided' && entry.incomeSourceId && entry.sourceType === 'invoice_payment' && entry.sourceId && customerInvoiceIds.has(entry.sourceId))
      .sort((left, right) => String(right.entryDate).localeCompare(String(left.entryDate)))[0];
    return previous?.incomeSourceId || '';
  };
  const summarizeRows = useCallback((subset: EuerRow[], depreciation = 0) => summarizeEuer(subset.map((row): EuerSummaryEntry => {
    const entry = entriesById.get(row.id);
    return {
      entryType: row.entryType, category: row.category, amount: row.amount, taxRate: row.taxRate, status: row.status,
      vatTreatment: entry?.vatTreatment ?? null, netAmount: entry?.netAmount ?? null, vatAmount: entry?.vatAmount ?? null,
      inputTaxDeductible: entry?.inputTaxDeductible ?? null, assetPurchase: linkedPurchaseIds.has(row.id),
    };
  }), { smallBusiness: isSmallBusiness, depreciation }), [entriesById, isSmallBusiness, linkedPurchaseIds]);
  // Ausgaben, die wie der Kauf einer Anlage aus dem Anlagenverzeichnis aussehen, aber nicht verknüpft sind (sonst doppelt: Ausgabe und AfA).
  const [dismissedPurchaseMatches, setDismissedPurchaseMatches] = useState<string[]>(() => readDismissedPurchaseMatches(workspaceId));
  const [dismissedHints, setDismissedHints] = useState<string[]>(() => readDismissedHints(workspaceId));
  const [showDismissedHints, setShowDismissedHints] = useState(false);
  const setHintDismissed = (keys: string[], dismissed: boolean) => {
    const next = dismissed ? Array.from(new Set([...dismissedHints, ...keys])) : dismissedHints.filter(key => !keys.includes(key));
    setDismissedHints(next);
    if (!next.length) setShowDismissedHints(false);
    try { localStorage.setItem(dismissedHintsKey(workspaceId), JSON.stringify(next)); } catch { /* Ausblenden gilt dann nur bis zum Neuladen. */ }
  };
  useEffect(() => { setDismissedPurchaseMatches(readDismissedPurchaseMatches(workspaceId)); }, [workspaceId]);
  const purchaseCandidates = useMemo(() => {
    const assetsById = new Map(fixedAssets.map(asset => [asset.id, asset]));
    return findAssetPurchaseCandidates(fixedAssets, activeEntries.map(entry => ({ ...entry, entryDate: dateKey(entry.entryDate) })), { smallBusiness: isSmallBusiness })
      .filter(match => !dismissedPurchaseMatches.includes(`${match.assetId}:${match.entryId}`))
      .flatMap(match => {
        const asset = assetsById.get(match.assetId);
        const entry = entriesById.get(match.entryId);
        return asset && entry ? [{ ...match, asset, entry }] : [];
      })
      .filter(match => Number(dateKey(match.entry.entryDate).slice(0, 4)) === year || match.asset.acquisitionDate.slice(0, 4) === String(year));
  }, [fixedAssets, activeEntries, entriesById, isSmallBusiness, dismissedPurchaseMatches, year]);
  const linkPurchase = async (assetId: string, entryId: string) => {
    setBusy(true); setError('');
    try { await apiService.updateFixedAsset(assetId, { purchaseEuerEntryId: entryId }); await loadEntries(); setNotice('Anlagenkauf verknüpft: Er zählt jetzt nur über die AfA, die Vorsteuer bleibt abziehbar.'); }
    catch (linkError) { setError(linkError instanceof Error ? linkError.message : 'Anlagenkauf konnte nicht verknüpft werden.'); }
    finally { setBusy(false); }
  };
  const dismissPurchaseMatch = (assetId: string, entryId: string) => {
    const next = [...dismissedPurchaseMatches, `${assetId}:${entryId}`];
    setDismissedPurchaseMatches(next);
    try { localStorage.setItem(dismissedPurchaseMatchesKey(workspaceId), JSON.stringify(next)); } catch { /* Ausblenden gilt dann nur bis zum Neuladen. */ }
  };
  const summary = useMemo(() => summarizeRows(rows, depreciationYear), [rows, summarizeRows, depreciationYear]);
  /** Einnahmen je Einnahmequelle (SO-82), gerechnet wie „Betriebseinnahmen“ in der Aufstellung. */
  const sourceTotals = useMemo(() => incomeSourceTotals(rows, {
    isIncome: row => row.entryType === 'income' && row.status !== 'voided' && row.category !== 'vat_refund',
    sourceOf: row => entriesById.get(row.id)?.incomeSourceId,
    sources: incomeSources,
    sum: subset => summarizeRows(subset).income,
  }), [entriesById, incomeSources, rows, summarizeRows]);
  // Die Prognose künftiger Monate rechnet bei Regelbesteuerung netto ohne USt-Zahlungen: künftig vereinnahmte
  // USt und ihre Abführung gleichen sich näherungsweise aus. Das Ist im Überschuss enthält dagegen alle Zahlungsflüsse.
  const projectionEntries = useMemo(() => allEntries
    .filter(entry => isSmallBusiness || (entry.category !== 'vat_payment' && entry.category !== 'vat_refund'))
    .map(entry => {
      if (isSmallBusiness) return { ...entry, entryDate: dateKey(entry.entryDate) };
      const { net, vat } = splitEuerEntryVat(entry as unknown as EuerSummaryEntry);
      const amount = entry.entryType === 'expense' && entry.inputTaxDeductible === false ? net + vat : net;
      return { ...entry, amount, entryDate: dateKey(entry.entryDate) };
    }), [allEntries, isSmallBusiness]);
  const todayKey = localDateKey(new Date(), company?.timeZone);
  // Ist, automatische und manuelle Prognose bleiben getrennt; Exporte, USt und Steuerschätzung nutzen nur das Ist.
  const projection = useMemo(() => projectEuerYear({
    year, today: todayKey, entries: projectionEntries,
    recurringExpenses: recurringExpenses as unknown as Record<string, unknown>[], runs: recurringRuns, plans: forecastPlans,
    allowanceSeries, smallBusiness: Boolean(company?.isSmallBusiness), incomeProjection,
  }), [projectionEntries, allowanceSeries, company?.isSmallBusiness, forecastPlans, incomeProjection, recurringExpenses, recurringRuns, todayKey, year]);
  const allowanceIssues = useMemo(() => detectAllowanceIssues({
    year, entries: entries.map(entry => ({ ...entry, entryDate: dateKey(entry.entryDate) })), series: allowanceSeries,
    recurringExpenses, runs: recurringRuns, plans: forecastPlans, formatAmount,
  }), [allowanceSeries, entries, forecastPlans, formatAmount, recurringExpenses, recurringRuns, year]);
  const dueAllowanceGroups = useMemo(() => {
    const groups = new Map<string, { seriesId: string; description: string; months: number[]; amount: number }>();
    projection.autoItems.filter(item => item.source === 'allowance' && item.due && item.sourceId).forEach(item => {
      const group = groups.get(item.sourceId!) || { seriesId: item.sourceId!, description: item.description, months: [], amount: 0 };
      group.months.push(item.month + 1);
      group.amount = Math.round((group.amount + item.amount) * 100) / 100;
      groups.set(item.sourceId!, group);
    });
    return [...groups.values()];
  }, [projection.autoItems]);
  const autoSourceLabel = (source: string) => source === 'recurring_expense' ? 'Fixkosten' : source === 'allowance' ? 'Pauschale' : 'Hochrechnung';
  const saveForecastPlan = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!can('data.write')) return;
    const amount = Number(forecastDraft.amount);
    if (!forecastDraft.description.trim() || !forecastDraft.date.startsWith(`${year}-`) || !Number.isFinite(amount) || amount < 0) {
      setError('Bitte Datum im ausgewählten EÜR-Jahr, Bezeichnung und Betrag prüfen.'); return;
    }
    setBusy(true); setError('');
    try {
      await financeApi.saveEuerForecast({ ...forecastDraft, description: forecastDraft.description.trim(), amount }, editingForecastId || undefined);
      setForecastFormOpen(false); setEditingForecastId(null);
      setForecastDraft({ entryType: 'expense', date: `${year}-${String(new Date().getMonth() + 1).padStart(2, '0')}-01`, description: '', category: null, amount: 0 });
      await loadEntries(); setNotice('Prognose wurde gespeichert.');
    } catch (saveError) { setError(saveError instanceof Error ? saveError.message : 'Prognose konnte nicht gespeichert werden.'); }
    finally { setBusy(false); }
  };
  const removeForecastPlan = async (plan: EuerForecastPlan) => {
    const accepted = await confirm({ title: 'Prognose löschen', message: `„${plan.description}“ wirklich löschen?`, confirmText: 'Löschen', isDestructive: true });
    if (!accepted) return;
    setBusy(true);
    try { await financeApi.deleteEuerForecast(plan.id); await loadEntries(); setNotice('Prognose wurde gelöscht.'); }
    catch (deleteError) { setError(deleteError instanceof Error ? deleteError.message : 'Prognose konnte nicht gelöscht werden.'); }
    finally { setBusy(false); }
  };

  const monthly = useMemo(() => Array.from({ length: 12 }, (_, month) => {
    const monthRows = rows.filter(row => Number(row.entryDate.slice(5, 7)) - 1 === month);
    const monthSummary = summarizeRows(monthRows);
    const vatBalance = monthSummary.vatCollected + monthSummary.vatRefunded - monthSummary.inputTax - monthSummary.vatPaid;
    return { month, income: monthSummary.income, expenses: monthSummary.expenses, vatBalance: Math.round(vatBalance * 100) / 100, profit: monthSummary.profit, bookingCount: monthRows.length };
  }), [rows, summarizeRows]);
  // Monatsansicht und Jahressumme: Ist wie in der Aufstellung, Prognoseanteil (automatisch + geplant) kommt aus der Projektion.
  const monthlyView = useMemo(() => monthly.map(item => {
    if (!monthsWithForecast) return { ...item, forecastIncome: 0, forecastExpenses: 0 };
    const projected = projection.months[item.month];
    const forecastIncome = Math.round((projected.auto.income + projected.manual.income) * 100) / 100;
    const forecastExpenses = Math.round((projected.auto.expense + projected.manual.expense) * 100) / 100;
    return { ...item, income: Math.round((item.income + forecastIncome) * 100) / 100, expenses: Math.round((item.expenses + forecastExpenses) * 100) / 100, profit: Math.round((item.profit + forecastIncome - forecastExpenses) * 100) / 100, forecastIncome, forecastExpenses };
  }), [monthly, monthsWithForecast, projection.months]);
  const forecastTotalsView = useMemo(() => {
    const round = (value: number) => Math.round(value * 100) / 100;
    const part = (key: 'auto' | 'manual') => projection.totals[key];
    const actual = { income: summary.income, expense: round(summary.expenses + summary.depreciation), profit: summary.profit };
    return {
      actual, auto: part('auto'), manual: part('manual'),
      total: {
        income: round(actual.income + part('auto').income + part('manual').income),
        expense: round(actual.expense + part('auto').expense + part('manual').expense),
        profit: round(actual.profit + part('auto').profit + part('manual').profit),
      },
    };
  }, [projection.totals, summary.depreciation, summary.expenses, summary.income, summary.profit]);
  const yearTotalView = monthsWithForecast
    ? { income: forecastTotalsView.total.income, expenses: forecastTotalsView.total.expense, profit: forecastTotalsView.total.profit }
    : { income: summary.income, expenses: Math.round((summary.expenses + summary.depreciation) * 100) / 100, profit: summary.profit };
  const forecastExtras = (<>
      {incompleteSummaryCount > 0 && <p className="mt-3 text-sm text-amber-800">{incompleteSummaryNotice}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-gray-700">
        <label className="inline-flex items-center gap-2"><input type="checkbox" checked={incomeProjection.enabled} onChange={event => updateIncomeProjection({ ...incomeProjection, enabled: event.target.checked })} className="h-4 w-4 accent-primary-custom" />Einnahmen hochrechnen</label>
        <select aria-label="Grundlage der Hochrechnung" value={incomeProjection.months} disabled={!incomeProjection.enabled} onChange={event => updateIncomeProjection({ ...incomeProjection, months: Number(event.target.value) })} className="form-input form-input-compact w-auto disabled:opacity-50"><option value={3}>Ø letzte 3 Monate</option><option value={6}>Ø letzte 6 Monate</option><option value={12}>Ø letzte 12 Monate</option></select>
        <FloatingInfoTooltip label="Wie wird hochgerechnet?" text={INCOME_PROJECTION_HELP} />
        {incomeProjection.enabled && projection.incomeBasis && <span className="text-xs text-gray-500">Ø {formatAmount(projection.incomeBasis.average)} je Monat aus {formatMonthSet(projection.incomeBasis.months.map(month => month + 1))}{projection.incomeBasis.months.length < projection.incomeBasis.requestedMonths ? ` (nur ${projection.incomeBasis.months.length} abgeschlossene Monate)` : ''}</span>}
        {incomeProjection.enabled && projection.notes.map(note => <span key={note} className="text-xs text-gray-500">{note}</span>)}
      </div>
      {projection.overlaps.length > 0 && <ul className="mt-3 space-y-1 text-sm text-amber-800">{projection.overlaps.map(item => <li key={item.planId}>{item.message}</li>)}</ul>}
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer py-1 font-medium text-gray-700">Automatisch berücksichtigt ({projection.autoItems.length})</summary>
        {projection.autoItems.length === 0 ? <p className="py-2 text-gray-500">Keine künftigen Fixkosten, offenen Pauschalen oder Hochrechnungen für {year}.</p> : <ul className="mt-1 divide-y divide-gray-200/80">{projection.autoItems.map(item => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-gray-500">
          <span className="min-w-0"><span className="font-medium text-gray-600">{item.description}</span><span className="block text-xs">{formatDate(new Date(`${item.date}T00:00:00`), locale, company?.dateFormat)} · {autoSourceLabel(item.source)}{item.due ? ' · abgelaufen, noch nicht gebucht' : ''}</span></span>
          <span className="font-medium">{item.entryType === 'expense' ? '−' : '+'}{formatAmount(item.amount)}</span>
        </li>)}</ul>}
      </details>
  </>);
  const activeAverageMonthCount = year === currentYear
    ? new Date().getMonth() + 1
    : monthly.filter(item => item.bookingCount > 0).length;
  const yearlyMonthlyAverage = {
    income: summary.income / 12,
    expenses: summary.expenses / 12,
    profit: summary.profit / 12,
  };
  const activeMonthlyAverage = activeAverageMonthCount > 0 ? {
    income: summary.income / activeAverageMonthCount,
    expenses: summary.expenses / activeAverageMonthCount,
    profit: summary.profit / activeAverageMonthCount,
  } : null;
  const activeAverageLabel = activeAverageMonthCount === 0
    ? 'Noch keine Buchungsmonate'
    : `über ${activeAverageMonthCount} ${activeAverageMonthCount === 1 ? 'Monat' : 'Monate'}`;

  const openInvoicePreview = async (invoiceId: string) => {
    const invoice = invoices.find(item => item.id === invoiceId) || creditNotes.find(item => item.id === invoiceId);
    if (!invoice) {
      notify({ variant: 'warning', message: 'Die zugehörige Rechnung ist nicht mehr verfügbar.' });
      return;
    }
    if (invoice.origin === 'imported') {
      if (!invoice.hasOriginalDocument) {
        notify({ variant: 'warning', message: `Für die übernommene Rechnung ${invoice.invoiceNumber} ist kein Original-PDF hinterlegt.` });
        return;
      }
      setPreviewLoadingInvoiceId(invoice.id);
      try {
        const { blob, name } = await loadImportedInvoiceOriginal(invoice);
        setDocumentPreview({
          isOpen: true,
          documents: [{ id: `original-${invoice.id}`, name, type: 'attachment', content: await blobToBase64(blob), contentType: blob.type, size: blob.size }],
        });
      } catch (previewError) {
        notify({ variant: 'error', message: previewError instanceof Error ? previewError.message : 'Das Rechnungsoriginal konnte nicht geladen werden.' });
      } finally {
        setPreviewLoadingInvoiceId(null);
      }
      return;
    }
    setDocumentPreview({ isOpen: true, documents: createInvoiceAttachmentPreviewDocuments(invoice) });
  };

  // Hinweise zu Buchungen und zu überzahlten Rechnungen. Fehlende Zahlungseingänge bezahlter Rechnungen
  // stehen oben unter „Zahlung nachtragen“ (mit Schaltfläche) und tauchen deshalb in den Prüfhinweisen
  // auf der Seite nicht noch einmal auf; die Exporte enthalten sie weiterhin.
  const screenCheckHints = useMemo(() => {
    const hints: Array<{ key: string; text: string; entry?: EuerEntry; invoiceId?: string }> = [];
    // Ein Beleg zählt als verknüpft, wenn die Buchung aus ihm entstanden ist oder er auf die Buchung zeigt.
    const entryIdsWithReceipt = new Set(receipts.map(receipt => receipt.linkedEuerEntryId).filter((id): id is string => Boolean(id)));
    activeEntries.forEach(entry => {
      const hasReceipt = (entry.sourceType === 'receipt' && Boolean(entry.sourceId)) || entryIdsWithReceipt.has(entry.id);
      if (!entry.notes?.trim() && !hasReceipt && entry.sourceType !== 'invoice_payment') hints.push({ key: `${entry.id}-notes`, entry, text: `„${entry.description}“ hat weder eine Notiz noch einen verknüpften Beleg. Ergänzen Sie einen Hinweis, damit die Buchung nachvollziehbar bleibt.` });
      if (entry.entryType === 'expense' && entry.category === 'other_expense') hints.push({ key: `${entry.id}-category`, entry, text: `„${entry.description}“ steht noch in der allgemeinen Kategorie „Sonstige Betriebsausgaben“. Eine genauere Kategorie erleichtert die Auswertung und den Export.` });
      if (entry.sourceType === 'invoice_payment' && !entry.sourceId) hints.push({ key: `${entry.id}-unlinked`, entry, text: `„${entry.description}“ ist als Rechnungszahlung erfasst, aber keiner Rechnung zugeordnet.` });
    });
    invoiceOptions.forEach(invoice => {
      const paidAmount = paymentTotals.get(invoice.id) || 0;
      if (paidAmount > Number(invoice.total || 0) + 0.01) hints.push({ key: `${invoice.id}-overpaid`, invoiceId: invoice.id, text: `Rechnungszahlungen zu ${invoice.invoiceNumber} überschreiten den Rechnungsbetrag.` });
    });
    return hints;
  }, [activeEntries, invoiceOptions, paymentTotals, receipts]);
  // Ausgeblendete Hinweise bleiben in den Exporten (checkHints) und lassen sich wieder einblenden.
  const visibleScreenHints = useMemo(() => screenCheckHints.filter(hint => !dismissedHints.includes(hint.key)), [screenCheckHints, dismissedHints]);
  const hiddenScreenHints = useMemo(() => screenCheckHints.filter(hint => dismissedHints.includes(hint.key)), [screenCheckHints, dismissedHints]);
  const checkHints = useMemo(() => {
    const gapHints = invoiceOptions.flatMap(invoice => {
      const remaining = getRemainingAmount(invoice);
      return invoice.status === 'paid' && remaining > 0.005 ? [`Bei ${invoice.invoiceNumber} fehlen noch ${formatAmount(remaining)} an erfassten Zahlungseingängen.`] : [];
    });
    return [...screenCheckHints.map(hint => hint.text), ...gapHints];
  }, [screenCheckHints, invoiceOptions, formatAmount, getRemainingAmount]);
  // Pauschalenhinweise stehen zuerst; sie beziehen auch Fixkosten und Planwerte ein.
  const displayHints = useMemo(() => [...allowanceIssues.map((issue, index) => ({ key: `allowance-${index}-${issue.message}`, text: issue.message } as { key: string; text: string; entry?: EuerEntry; invoiceId?: string })), ...visibleScreenHints], [allowanceIssues, visibleScreenHints]);

  const uploadReceipt = async (file: File) => {
    const uploadScope = sessionWriteBoundary.capture();
    setUploadingReceipt(true);
    try {
      const result = await uploadReceiptFiles([file]);
      if (!sessionWriteBoundary.isCurrent(uploadScope)) return;
      if (result.errors.length) notify({ variant: 'error', message: result.errors.join(' ') });
      if (result.created.length) {
        setReceiptRevision(revision => revision + 1);
        setNotice('Beleg hochgeladen. Die erkannten Angaben können Sie unter „Belege“ prüfen.');
      }
    } finally {
      if (sessionWriteBoundary.matches(uploadScope)) setUploadingReceipt(false);
    }
  };

  const openNew = () => { setQuickExpenseMonth(null); setDraft(emptyDraft()); setDialogEntry(null); setError(''); };
  const openExpenseForMonth = (month: number) => {
    setSelectedMonth(month); setQuickExpenseMonth(month); setDraft({ ...emptyDraft(), entryDate: '' }); setDialogEntry(null); setError('');
  };
  /** Buchungsdialog mit den erkannten Belegdaten; das Belegdatum ist nur ein Vorschlag für den Zahlungstag. */
  const openFromReceipt = (receipt: Receipt) => {
    setQuickExpenseMonth(null);
    setDraft(applyReceiptToDraft({ ...emptyDraft(), entryDate: isReceiptPartiallyPaid(receipt) ? todayLocal() : receipt.extractedData.documentDate || todayLocal() }, receipt, isReceiptPartiallyPaid(receipt) ? receiptRemainingAmount(receipt) : null));
    setDialogEntry(null); setError('');
  };
  const openPayment = (invoiceId?: string) => {
    setQuickExpenseMonth(null);
    const invoice = invoiceOptions.find(item => item.id === invoiceId);
    const paymentDraft = emptyDraft('invoice_payment');
    setDraft(invoice ? { ...paymentDraft, sourceId: invoice.id, description: `Zahlung Rechnung ${invoice.invoiceNumber}`, amount: String(getRemainingAmount(invoice)), entryDate: '', taxRate: Number(invoice.subtotal) > 0 ? String(Number(((Number(invoice.taxAmount || 0) / Number(invoice.subtotal)) * 100).toFixed(2))) : paymentDraft.taxRate } : paymentDraft);
    setDialogEntry(null); setError('');
  };
  const addExpenseAction = (month: number, mobile = false) => can('data.write') && (
    <button type="button" aria-label={`Ausgabe für ${monthLabel(locale, year, month)} hinzufügen`} title={`Ausgabe für ${monthLabel(locale, year, month)} hinzufügen`} disabled={!entriesReady || busy} onClick={() => openExpenseForMonth(month)} className={mobile ? 'inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-gray-200 bg-white px-2 text-primary-custom transition hover:border-primary-custom hover:bg-primary-light-custom focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-custom disabled:cursor-not-allowed disabled:opacity-50 sm:px-2.5' : 'pointer-events-none absolute inset-y-0 right-0 inline-flex min-h-8 min-w-8 items-center justify-center gap-1.5 rounded-md border border-primary-custom bg-white px-2 text-sm font-medium text-primary-custom opacity-0 shadow-sm transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-custom disabled:cursor-not-allowed group-hover:disabled:opacity-50 2xl:whitespace-nowrap'}>
      <Plus className="h-4 w-4 shrink-0" aria-hidden="true" /><span className={mobile ? 'sr-only' : 'hidden 2xl:inline'}>Ausgaben</span>
    </button>
  );
  const saveAllowance = async (payload: EuerEntryPayload, existingEntryId?: string) => {
    if (existingEntryId) {
      const updated = await apiService.updateEuerEntry(existingEntryId, payload);
      setEntries(current => current.map(entry => entry.id === updated.id ? updated : entry));
      setNotice('Pauschalposten wurde aktualisiert.');
      return;
    }
    const created = await apiService.createEuerEntry(payload);
    setEntries(current => [created, ...current]);
    setNotice('Pauschale wurde für das ausgewählte EÜR-Jahr erfasst.');
  };
  const createAllowanceSeries = async (payload: EuerAllowanceSeriesPayload) => {
    const result = await financeApi.createAllowanceSeries(payload);
    await loadEntries();
    setNotice(result.bookedIds.length
      ? `Pauschale wurde erfasst; ${result.bookedIds.length} ${result.bookedIds.length === 1 ? 'Monatsanteil wurde' : 'Monatsanteile wurden'} gebucht.`
      : 'Pauschale wurde erfasst; die Monatsanteile erscheinen bis zum Monatsende als Prognose.');
  };
  const cancelAllowanceSeries = async (target: EuerAllowanceSeries) => {
    await financeApi.cancelAllowanceSeries(target.id);
    await loadEntries();
    setNotice('Pauschale wurde storniert. Gebuchte Monatsanteile bleiben im Änderungsverlauf erhalten.');
  };
  const removeAllowanceEntry = async (target: EuerEntry) => {
    await apiService.deleteEuerEntry(target.id, 'Pauschale storniert');
    setEntries(current => current.map(entry => entry.id === target.id ? { ...entry, status: 'voided' } : entry));
    setNotice('Pauschalposten wurde storniert und bleibt im Änderungsverlauf erhalten.');
  };
  const saveIncomeTaxItem = async (payload: IncomeTaxItemPayload) => {
    await financeApi.saveIncomeTaxItem(payload);
    setIncomeTaxItems(await financeApi.getIncomeTaxItems(year));
    setNotice('Posten wurde unter „Nur für die Einkommensteuererklärung“ gespeichert.');
  };
  const removeIncomeTaxItem = async (item: IncomeTaxItem) => {
    if (!await confirm({ title: 'Posten löschen', message: `„${item.description}“ löschen?`, confirmText: 'Löschen', isDestructive: true })) return;
    setBusy(true);
    try { await financeApi.deleteIncomeTaxItem(item.id); setIncomeTaxItems(current => current.filter(value => value.id !== item.id)); }
    catch (deleteError) { setError(deleteError instanceof Error ? deleteError.message : 'Posten konnte nicht gelöscht werden.'); }
    finally { setBusy(false); }
  };
  const bookAllowanceSeries = async (seriesId: string) => {
    setBookingSeriesId(seriesId); setError('');
    try {
      const result = await financeApi.bookAllowanceSeries(seriesId);
      await loadEntries();
      setNotice(`${result.bookedIds.length} ${result.bookedIds.length === 1 ? 'Monatsanteil wurde' : 'Monatsanteile wurden'} gebucht.`);
    } catch (bookError) { setError(bookError instanceof Error ? bookError.message : 'Monatsanteile konnten nicht gebucht werden.'); }
    finally { setBookingSeriesId(null); }
  };
  const updateIncomeProjection = (next: { enabled: boolean; months: number }) => {
    setIncomeProjection(next);
    try { localStorage.setItem(incomeProjectionKey(workspaceId), JSON.stringify(next)); } catch { /* Speicher nicht verfügbar: nur für diese Sitzung */ }
  };
  const openCorrection = (entry: EuerEntry) => {
    setQuickExpenseMonth(null);
    if (!isActiveEuerEntry(entry)) return;
    // Eine Gegenbuchung darf Vorsteuer nicht in vereinnahmte Umsatzsteuer umdeuten.
    if (!company?.isSmallBusiness && (entry.vatTreatment == null || ['taxable', 'reverse_charge_eu', 'reverse_charge_domestic'].includes(entry.vatTreatment))) {
      setError('Für diese Buchung ist eine steuerlich korrekte Gegenbuchung noch nicht verfügbar. Bitte die Buchung stornieren und bei Bedarf neu erfassen.');
      return;
    }
    const correctionType: EuerEntryType = entry.entryType === 'income' ? 'expense' : 'income';
    setDraft({
      entryType: correctionType,
      entryDate: dateKey(entry.entryDate),
      description: `Korrektur zu: ${entry.description}`,
      category: correctionType === 'income' ? 'other_income' : entry.category,
      amount: String(Math.abs(Number(entry.amount || 0))),
      taxRate: String(entry.taxRate ?? 0),
      notes: `Gegenbuchung zu EÜR-Buchung ${entry.id}`,
      sourceType: 'correction',
      sourceId: entry.id,
      correctionReason: '',
      customerId: '',
      incomeSourceId: '',
      vatFields: { vatTreatment: entry.vatTreatment ?? null, netAmount: entry.netAmount ?? null, vatAmount: entry.vatAmount ?? null, inputTaxDeductible: correctionType === 'expense' ? entry.inputTaxDeductible ?? null : null, documentDate: entry.documentDate ?? null },
    });
    setDialogEntry(null);
    setError('');
  };
  const openEdit = useCallback((entry: EuerEntry) => {
    if (entry.sourceType === 'vat_payment' || !isActiveEuerEntry(entry)) return;
    setQuickExpenseMonth(null);
    setDraft({
      entryType: entry.entryType,
      entryDate: dateKey(entry.entryDate),
      description: entry.description,
      category: entry.category,
      amount: String(entry.amount),
      taxRate: String(entry.taxRate ?? 0),
      notes: entry.notes || '',
      sourceType: entry.sourceType || 'manual',
      sourceId: entry.sourceId || '',
      correctionReason: entry.correctionReason || '',
      customerId: entry.customerId || '',
      incomeSourceId: entry.incomeSourceId || '',
      vatFields: { vatTreatment: entry.vatTreatment ?? null, netAmount: entry.netAmount ?? null, vatAmount: entry.vatAmount ?? null, inputTaxDeductible: entry.inputTaxDeductible ?? null, documentDate: entry.documentDate ?? null },
    });
    setDialogEntry(entry);
    setError('');
  }, []);

  // Aus der Belegprüfung direkt zu der vorhandenen Buchung wechseln, ohne sie zu lösen.
  useEffect(() => {
    if (!initialAction?.startsWith('edit:') || !entriesReady) return;
    const id = initialAction.slice(5);
    const requestKey = `${workspaceId ?? ''}:${id}`;
    if (handledLinkedEntry.current === requestKey) return;
    if (!can('data.write')) {
      handledLinkedEntry.current = requestKey;
      setError('Für das Bearbeiten der EÜR-Buchung sind Schreibrechte erforderlich.');
      return;
    }
    const entry = allEntries.find(item => item.id === id);
    if (!entry || !isActiveEuerEntry(entry) || entry.sourceType === 'vat_payment') {
      handledLinkedEntry.current = requestKey;
      setError('Die verknüpfte aktive EÜR-Buchung wurde nicht gefunden oder kann hier nicht bearbeitet werden.');
      return;
    }
    const entryYear = Number(entry.euerYear ?? dateKey(entry.entryDate).slice(0, 4));
    if (Number.isInteger(entryYear) && entryYear !== year) {
      setYear(entryYear);
      return;
    }
    handledLinkedEntry.current = requestKey;
    openEdit(entry);
  }, [initialAction, entriesReady, workspaceId, allEntries, year, can, openEdit]);

  const closeDialog = () => { setDialogEntry(undefined); setQuickExpenseMonth(null); };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const amount = parseLocalizedNumber(draft.amount, locale, company?.numberFormat);
    const taxRate = parseLocalizedNumber(draft.taxRate, locale, company?.numberFormat);
    if (!draft.entryDate || !draft.description.trim() || !Number.isFinite(amount) || amount < 0 || !Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
      setError('Bitte Datum, Beschreibung, Betrag und MwSt.-Satz prüfen.');
      return;
    }
    if (quickExpenseDates && (draft.entryDate < quickExpenseDates.firstDay || draft.entryDate > quickExpenseDates.lastDay)) {
      setError(`Das Zahlungsdatum muss im gewählten Monat liegen (${quickExpenseDates.label}).`);
      return;
    }
    if (!dialogEntry && draft.sourceType !== 'invoice_payment' && draft.sourceType !== 'vat_payment' && !company?.isSmallBusiness && !draft.vatFields.vatTreatment) { setError('Bitte die Umsatzsteuer-Behandlung auswählen.'); return; }
    if ((draft.sourceType !== 'invoice_payment' || dialogEntry?.sourceType === 'invoice_payment') && draft.sourceType !== 'vat_payment') {
      const vatError = validateVatAmounts({ entryType: draft.entryType, amount, ...draft.vatFields });
      if (vatError) { setError(vatError); return; }
      if (draft.entryType === 'expense' && ['taxable', 'reverse_charge_eu', 'reverse_charge_domestic'].includes(String(draft.vatFields.vatTreatment)) && draft.vatFields.inputTaxDeductible == null) { setError('Bitte angeben, ob Vorsteuer abziehbar ist.'); return; }
    }
    if (draft.sourceType === 'receipt' && !draft.sourceId) { setError('Bitte den Beleg auswählen oder Ohne Beleg wählen.'); return; }
    if (draft.sourceType === 'correction' && !draft.correctionReason.trim()) {
      setError('Für eine Korrektur ist ein Korrekturgrund erforderlich.');
      return;
    }
    if (draft.sourceType === 'invoice_payment') {
      if (amount <= 0) { setError('Der Zahlungsbetrag muss größer als 0 € sein.'); return; }
      if (!draft.sourceId) { setError('Bitte ordnen Sie die Zahlung einer Rechnung zu.'); return; }
      const invoice = invoiceOptions.find(item => item.id === draft.sourceId);
      const currentPaymentAmount = dialogEntry?.sourceType === 'invoice_payment' && dialogEntry.sourceId === invoice?.id ? Number(dialogEntry.amount || 0) : 0;
      const availableAmount = invoice ? getRemainingAmount(invoice) + currentPaymentAmount : 0;
      if (invoice && amount > availableAmount + 0.01) {
        setError(`Der Zahlungsbetrag darf den verfügbaren Rechnungsbetrag von ${formatAmount(availableAmount)} nicht überschreiten.`);        return;
      }
    }
    const payload: EuerEntryPayload = {
      entryType: draft.entryType,
      entryDate: draft.entryDate,
      description: draft.description.trim(),
      category: draft.category,
      amount,
      taxRate,
      notes: draft.notes.trim() || undefined,
      sourceType: draft.sourceType,
      sourceId: draft.sourceId || undefined,
      correctionReason: draft.correctionReason.trim() || undefined,
      customerId: draft.entryType === 'income' && draft.sourceType === 'manual' ? (draft.customerId || null) : null,
      incomeSourceId: draft.entryType === 'income' && (draft.sourceType === 'manual' || draft.sourceType === 'invoice_payment') ? (draft.incomeSourceId || null) : null,
      documentDate: draft.vatFields.documentDate || null,
      vatTreatment: draft.vatFields.vatTreatment || null,
      netAmount: draft.vatFields.netAmount ?? null,
      vatAmount: draft.vatFields.vatAmount ?? null,
      inputTaxDeductible: draft.vatFields.inputTaxDeductible ?? null,
    };
    setBusy(true);
    setError('');
    try {
      if (dialogEntry) {
        const updated = await apiService.updateEuerEntry(dialogEntry.id, payload);
        setEntries(current => current.map(entry => entry.id === updated.id ? updated : entry));
        setNotice('EÜR-Buchung wurde aktualisiert und protokolliert.');
      } else {
        const created = await apiService.createEuerEntry(payload);
        setEntries(current => [created, ...current.filter(item => item.id !== created.id)]);
        const paymentYear = Number(String(payload.entryDate).slice(0, 4));
        setNotice(payload.sourceType === 'invoice_payment' ? `Rechnungszahlung wurde für ${paymentYear} gespeichert.${paymentYear !== year ? ` Wählen Sie ${paymentYear}, um die Zahlung in der EÜR zu sehen.` : ''}` : 'EÜR-Buchung wurde gespeichert.');      }
      closeDialog();
      if (payload.sourceType === 'invoice_payment' || dialogEntry?.sourceType === 'invoice_payment') {
        await refreshInvoices().catch(() => setError('Die Buchung wurde gespeichert. Der Rechnungsstatus konnte noch nicht aktualisiert werden; lade die Seite neu.'));
      }
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'EÜR-Buchung konnte nicht gespeichert werden.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (entry: EuerRow) => {
    if (entry.automatic || entry.status === 'voided' || entriesById.get(entry.id)?.sourceType === 'vat_payment') return;
    const confirmed = await confirm({
      title: 'Buchung stornieren',
      message: `„${entry.description}“ stornieren? Die Buchung bleibt in der Historie erhalten.`,
      confirmText: 'Stornieren',
      isDestructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      await apiService.deleteEuerEntry(entry.id, 'Stornierung durch Benutzer');
      setEntries(current => current.map(item => item.id === entry.id ? { ...item, status: 'voided' } : item));
      setNotice('EÜR-Buchung wurde storniert. Über „Stornierte Buchungen anzeigen“ bleibt der Änderungsverlauf erreichbar.');
      if (entriesById.get(entry.id)?.sourceType === 'invoice_payment') {
        await refreshInvoices().catch(() => setError('Die Buchung wurde storniert. Der Rechnungsstatus konnte noch nicht aktualisiert werden; lade die Seite neu.'));
      }
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'EÜR-Buchung konnte nicht storniert werden.');
    } finally {
      setBusy(false);
    }
  };

  const openHistory = async (entry: EuerEntry) => {
    const request = ++historyRequestVersion.current;
    const targetWorkspace = workspaceId;
    setHistoryEntry(entry);
    setHistory([]);
    setHistoryError('');
    setHistoryLoading(true);
    try {
      const loadedHistory = await apiService.getEuerEntryHistory(entry.id);
      if (request === historyRequestVersion.current && templateWorkspace.current === targetWorkspace) setHistory(loadedHistory);
    } catch (historyError) {
      if (request === historyRequestVersion.current && templateWorkspace.current === targetWorkspace) setHistoryError(historyError instanceof Error ? historyError.message : 'Der Änderungsverlauf konnte nicht geladen werden.');
    } finally {
      if (request === historyRequestVersion.current && templateWorkspace.current === targetWorkspace) setHistoryLoading(false);
    }
  };

  const download = (content: string | Blob, filename: string, type?: string) => {
    const blob = content instanceof Blob ? content : new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const exportCsv = () => {
    const header = ['Datum', 'EÜR-Jahr', 'Belegdatum', 'Typ', 'Beschreibung', 'Kategorie', 'Betrag brutto', 'Netto', 'USt', 'USt-Behandlung', 'Vorsteuer abziehbar', 'MwSt.-Satz', 'Quelle', 'Quell-ID', 'Notiz', 'Einnahmequelle'];
    const csvRows = rows.map(row => {
      const entry = entriesById.get(row.id);
      return [
      row.entryDate,
      String(entry?.euerYear ?? row.entryDate.slice(0, 4)),
      entry?.documentDate ? dateKey(entry.documentDate) : '',
      row.entryType === 'income' ? 'Einnahme' : 'Ausgabe',
      row.description,
      categoryLabels[row.category],
      row.amount.toFixed(2).replace('.', ','),
      entry?.netAmount == null ? '' : entry.netAmount.toFixed(2).replace('.', ','),
      entry?.vatAmount == null ? '' : entry.vatAmount.toFixed(2).replace('.', ','),
      entry?.vatTreatment || '',
      entry?.inputTaxDeductible == null ? '' : entry.inputTaxDeductible ? 'Ja' : 'Nein',
      `${row.taxRate}`,
      row.sourceLabel || 'Manuell',
      row.sourceId || '',
      row.notes || '',
      entry?.incomeSourceId ? incomeSources.find(source => source.id === entry.incomeSourceId)?.name || '' : '',
    ]; });
    const escape = (value: string) => `"${value.replace(/"/g, '""')}"`;
    const content = '\uFEFF' + [header, ...csvRows].map(row => row.map(escape).join(';')).join('\r\n');
    download(content, `euer_${year}_steuerberater.csv`, 'text/csv;charset=utf-8');
    setNotice('CSV-Export für den Steuerberater wurde erstellt.');
  };

  const exportJson = () => {
    download(JSON.stringify({
      schemaVersion: '1.0',
      exportType: 'EÜR-Arbeitsstand',
      period: { year },
      createdAt: new Date().toISOString(),
      company: company ? { name: company.name, taxId: company.taxId, taxNumber: company.taxIdentificationNumber, taxBusinessType: company.taxBusinessType, legalForm: company.legalForm } : undefined,
      summary,
      monthly,
      checkHints,
      entries: rows.map(row => {
        const entry = entriesById.get(row.id);
        return { ...row, sourceType: entry?.sourceType ?? null, documentDate: entry?.documentDate ?? null, euerYear: entry?.euerYear ?? null,
          vatTreatment: entry?.vatTreatment ?? null, netAmount: entry?.netAmount ?? null, vatAmount: entry?.vatAmount ?? null,
          inputTaxDeductible: entry?.inputTaxDeductible ?? null };
      }),
      note: `Kein amtlicher ELSTER-Datensatz. Vor der Abgabe steuerlich prüfen.${incompleteSummaryCount ? ` ${incompleteSummaryNotice}` : ''}`,
    }, null, 2), `euer_${year}_steuerberater.json`, 'application/json;charset=utf-8');
    setNotice('JSON-Export für den Steuerberater wurde erstellt.');
  };

  const exportPdf = () => {
    const doc = new jsPDF({ orientation: 'landscape' });
    const pageWidth = doc.internal.pageSize.getWidth();
    let cursor = 16;
    doc.setFontSize(18);
    doc.text('Einnahmenüberschussrechnung', 14, cursor);
    cursor += 8;
    doc.setFontSize(10);
    doc.text(`${company?.name || 'Unternehmen'} · Geschäftsjahr ${year} · Erstellt am ${formatDate(new Date(), locale, company?.dateFormat)}`, 14, cursor);
    cursor += 6;
    doc.text(`Steuernummer: ${company?.taxIdentificationNumber || 'nicht hinterlegt'} · Betriebsart: ${taxBusinessTypeLabel(company?.taxBusinessType)} · Rechtsform: ${legalFormLabel(company?.legalForm)}`, 14, cursor);
    cursor += 10;
    doc.setFontSize(11);
    doc.text(isSmallBusiness
      ? `Einnahmen: ${formatAmount(summary.income)}   Ausgaben (brutto): ${formatAmount(summary.expenses)}   Abschreibungen (AfA): ${formatAmount(summary.depreciation)}   Überschuss: ${formatAmount(summary.profit)}`
      : `Einnahmen (${incompleteSummaryCount ? 'vorläufig' : 'netto'}): ${formatAmount(summary.income)}   Ausgaben (${incompleteSummaryCount ? 'vorläufig' : 'netto'}): ${formatAmount(summary.expenses)}   Abschreibungen (AfA): ${formatAmount(summary.depreciation)}   Überschuss: ${formatAmount(summary.profit)}`, 14, cursor);
    if (!isSmallBusiness) {
      cursor += 6;
      doc.text(`Umsatzsteuer vereinnahmt: ${formatAmount(summary.vatCollected)}   erstattet: ${formatAmount(summary.vatRefunded)}   Vorsteuer: ${formatAmount(summary.inputTax)}   an Finanzamt gezahlt: ${formatAmount(summary.vatPaid)}`, 14, cursor);
    }
    if (incompleteSummaryCount) {
      cursor += 6;
      doc.setFontSize(9);
      const lines = doc.splitTextToSize(incompleteSummaryNotice, pageWidth - 28);
      doc.text(lines, 14, cursor);
      cursor += (lines.length - 1) * 4;
    }
    cursor += 10;
    doc.setFontSize(9);
    doc.text('Datum', 14, cursor);
    doc.text('Beschreibung', 42, cursor);
    doc.text('Kategorie', 115, cursor);
    doc.text('Quelle', 175, cursor);
    doc.text('Netto / USt', pageWidth - 65, cursor, { align: 'right' });
    doc.text('Betrag', pageWidth - 14, cursor, { align: 'right' });
    cursor += 5;
    doc.line(14, cursor, pageWidth - 14, cursor);
    cursor += 6;
    rows.forEach(row => {
      if (cursor > 190) {
        doc.addPage();
        cursor = 16;
      }
      doc.text(row.entryDate, 14, cursor);
      doc.text(doc.splitTextToSize(row.description, 68)[0], 42, cursor);
      doc.text(doc.splitTextToSize(categoryLabels[row.category], 54)[0], 115, cursor);
      doc.text(doc.splitTextToSize(row.sourceLabel || 'Manuell', 45)[0], 175, cursor);
      const vatEntry = entriesById.get(row.id);
      doc.text(vatEntry?.netAmount != null || vatEntry?.vatAmount != null ? `${formatAmount(vatEntry.netAmount || 0)} / ${formatAmount(vatEntry.vatAmount || 0)}` : '—', pageWidth - 65, cursor, { align: 'right' });
      doc.text(`${row.entryType === 'expense' ? '-' : row.amount < 0 ? '-' : '+'}${formatAmount(Math.abs(row.amount))}`, pageWidth - 14, cursor, { align: 'right' });
      cursor += 5;
    });
    if (checkHints.length) {
      if (cursor > 175) { doc.addPage(); cursor = 16; }
      cursor += 4;
      doc.setFontSize(10);
      doc.text('Prüfhinweise', 14, cursor);
      cursor += 5;
      doc.setFontSize(8);
      checkHints.slice(0, 8).forEach(hint => { doc.text(`• ${doc.splitTextToSize(hint, pageWidth - 30)[0]}`, 16, cursor); cursor += 4; });
    }
    doc.save(`euer_${year}.pdf`);
    setNotice('PDF der Einnahmenüberschussrechnung wurde erstellt.');
  };

  // Monatsübersicht als eigener Export: nur die Tabelle mit Ist-Werten (ohne Prognose), ohne Buchungsliste.
  const monthlyTotals = {
    income: Math.round(monthly.reduce((sum, item) => sum + item.income, 0) * 100) / 100,
    // Jahres-AfA gehört in die Summe, steht aber in keinem Monat.
    expenses: Math.round((monthly.reduce((sum, item) => sum + item.expenses, 0) + summary.depreciation) * 100) / 100,
    vatBalance: Math.round(monthly.reduce((sum, item) => sum + item.vatBalance, 0) * 100) / 100,
    profit: Math.round((monthly.reduce((sum, item) => sum + item.profit, 0) - summary.depreciation) * 100) / 100,
  };
  const monthlyIncomeLabel = isSmallBusiness ? 'Einnahmen' : incompleteSummaryCount ? 'Einnahmen (vorläufig)' : 'Einnahmen (netto)';
  const monthlyExpenseLabel = isSmallBusiness ? 'Ausgaben' : incompleteSummaryCount ? 'Ausgaben (vorläufig)' : 'Ausgaben (netto)';

  const exportMonthlyCsv = () => {
    const header = isSmallBusiness
      ? ['Monat', 'Einnahmen', 'Ausgaben', 'Überschuss']
      : ['Monat', monthlyIncomeLabel, monthlyExpenseLabel, 'USt-Saldo', 'Überschuss'];
    const amount = (value: number) => value.toFixed(2).replace('.', ',');
    const bodyRows = monthly.map(item => [
      monthLabel(locale, year, item.month),
      amount(item.income),
      amount(item.expenses),
      ...(isSmallBusiness ? [] : [amount(item.vatBalance)]),
      amount(item.profit),
    ]);
    const totalRow = ['Summe',
      amount(monthlyTotals.income),
      amount(monthlyTotals.expenses),
      ...(isSmallBusiness ? [] : [amount(monthlyTotals.vatBalance)]),
      amount(monthlyTotals.profit),
    ];
    const escape = (value: string) => `"${value.replace(/"/g, '""')}"`;
    const content = '﻿' + [header, ...bodyRows, totalRow].map(row => row.map(escape).join(';')).join('\r\n');
    download(content, `euer_${year}_monatsuebersicht.csv`, 'text/csv;charset=utf-8');
    setNotice('CSV der Monatsübersicht wurde erstellt.');
  };

  const exportMonthlyPdf = () => {
    const doc = new jsPDF({ orientation: 'portrait' });
    const pageWidth = doc.internal.pageSize.getWidth();
    const right = pageWidth - 14;
    const columns = isSmallBusiness
      ? [{ label: monthlyIncomeLabel, x: 112 }, { label: monthlyExpenseLabel, x: 152 }, { label: 'Überschuss', x: right }]
      : [{ label: monthlyIncomeLabel, x: 96 }, { label: monthlyExpenseLabel, x: 134 }, { label: 'USt-Saldo', x: 165 }, { label: 'Überschuss', x: right }];
    let cursor = 16;
    doc.setFontSize(16);
    doc.text(`Monatsübersicht ${year}`, 14, cursor);
    cursor += 7;
    doc.setFontSize(10);
    doc.text(`${company?.name || 'Unternehmen'} · Einnahmenüberschussrechnung ${year}`, 14, cursor);
    cursor += 5;
    doc.setFontSize(9);
    doc.setTextColor(90);
    doc.text(`Werte nach Ist-Buchungen, ohne Prognose. Erstellt am ${formatDate(new Date(), locale, company?.dateFormat)}.`, 14, cursor);
    doc.setTextColor(0);
    cursor += 10;
    doc.setFontSize(9);
    doc.text('Monat', 14, cursor);
    columns.forEach(column => doc.text(column.label, column.x, cursor, { align: 'right' }));
    cursor += 3;
    doc.line(14, cursor, right, cursor);
    cursor += 6;
    const rowValues = (values: number[]) => values.map(value => formatAmount(value));
    const writeRow = (label: string, values: string[], bold = false) => {
      if (bold) doc.setFont('helvetica', 'bold');
      doc.text(label, 14, cursor);
      columns.forEach((column, index) => doc.text(values[index], column.x, cursor, { align: 'right' }));
      if (bold) doc.setFont('helvetica', 'normal');
      cursor += 6;
    };
    monthly.forEach(item => {
      const values = isSmallBusiness
        ? rowValues([item.income, item.expenses, item.profit])
        : rowValues([item.income, item.expenses, item.vatBalance, item.profit]);
      writeRow(monthLabel(locale, year, item.month), values);
    });
    cursor += 1;
    doc.line(14, cursor - 3, right, cursor - 3);
    writeRow('Summe', isSmallBusiness
      ? rowValues([monthlyTotals.income, monthlyTotals.expenses, monthlyTotals.profit])
      : rowValues([monthlyTotals.income, monthlyTotals.expenses, monthlyTotals.vatBalance, monthlyTotals.profit]), true);
    if (incompleteSummaryCount) {
      cursor += 2;
      doc.setFontSize(8);
      doc.text(doc.splitTextToSize(incompleteSummaryNotice, pageWidth - 28), 14, cursor);
    }
    doc.save(`euer_${year}_monatsuebersicht.pdf`);
    setNotice('PDF der Monatsübersicht wurde erstellt.');
  };

  const hintTopicCount = [
    entriesReady && legacyPaidInvoices.length > 0,
    entriesReady && legacyPaidCreditNotes.length > 0,
    Boolean(bankStatus?.total),
    entriesReady && receiptsLoaded && partialReceipts.length > 0,
    entriesReady && receiptsLoaded && unbookedReceipts.length > 0,
    dueNoticeActive,
    entriesReady && dueAllowanceGroups.length > 0,
    displayHints.length > 0 || hiddenScreenHints.length > 0,
    incompleteSummaryCount > 0,
    purchaseCandidates.length > 0,
    fixedAssetsFailed,
  ].filter(Boolean).length;
  const monthWindowStart = year < currentYear ? 9 : year > currentYear ? 0
    : Math.max(0, Math.min(9, Number(todayKey.slice(5, 7)) - 3));
  const mobileMonths = allMobileMonths ? monthlyView : monthlyView.slice(monthWindowStart, monthWindowStart + 3);

  return <div className="page-root space-y-6">
    <PageHeader icon={Calculator} title="Einnahmenüberschussrechnung" shortTitle="EÜR" subtitle="Einnahmen minus Betriebsausgaben – einfach online vorbereiten">
      <select value={year} onChange={event => setYear(Number(event.target.value))} className="form-input select-compact h-11 w-[5.25rem] shrink-0 pl-3 text-sm sm:w-auto" aria-label="Jahr auswählen" title="Jahr auswählen">
        {years.map(option => <option key={option} value={option}>{option}</option>)}
      </select>
    </PageHeader>
    {isPaymentImportOpen && <PaymentProviderImportDialog onClose={() => setIsPaymentImportOpen(false)} onImported={async () => { setNotice('Zahlungen wurden importiert.'); await loadEntries(); }} />}
    <ImportWizard
      resource="euerEntries"
      isOpen={isImportOpen}
      onClose={() => setIsImportOpen(false)}
      onImported={async () => {
        setNotice('Einnahmen und Ausgaben wurden importiert.');
        await loadEntries();
      }}
    />
    {allowanceDialogOpen && <EuerAllowanceDialog
      key={`${workspaceId ?? 'none'}:${year}`}
      year={year}
      locale={locale}
      timeZone={company?.timeZone}
      numberFormat={company?.numberFormat}
      canWrite={can('data.write')}
      entriesReady={entriesReady}
      canManagePrivate={can('workspace.settings')}
      entries={entries}
      series={allowanceSeries}
      recurringExpenses={recurringExpenses}
      runs={recurringRuns}
      plans={forecastPlans}
      initialKind={allowanceDialogKind}
      onClose={() => setAllowanceDialogOpen(false)}
      onSave={saveAllowance}
      onCreateSeries={createAllowanceSeries}
      onCancelSeries={cancelAllowanceSeries}
      onRemoveEntry={removeAllowanceEntry}
      onSaveIncomeTaxItem={saveIncomeTaxItem}
    />}

    {notice && <Notice variant="success" onDismiss={() => setNotice('')}>{notice}</Notice>}
    {error && <Notice variant="error" onDismiss={initialReady ? () => setError('') : undefined}>
      {error}
      {!initialReady && <button type="button" onClick={() => void loadEntries()} className="action-button ml-2">Erneut laden</button>}
    </Notice>}
    {!initialReady && !error && <div role="status" aria-live="polite" className="space-y-6">
      <span className="sr-only">EÜR wird geladen …</span>
      {can('data.write') && <div aria-hidden="true" className="flex gap-2">
        {[0, 1, 2].map(index => <SkeletonBlock key={index} className="h-11 max-w-36 flex-1 sm:h-9" />)}
      </div>}
      <div aria-hidden="true" className="rounded-xl border border-gray-100 bg-white shadow-sm"><div className="p-5"><SkeletonBlock className="h-4 w-40" /></div><TableSkeleton rows={8} columns={6} label="Monatsübersicht wird geladen …" className="border-t border-gray-100" /></div>
    </div>}

    <div className={initialReady ? 'content-reveal space-y-3 sm:space-y-4' : 'hidden'}>
    {can('data.write') && (
      <div role="group" aria-label="EÜR-Aktionen" className="grid grid-cols-3 gap-1.5 sm:flex sm:gap-2">
        <button type="button" onClick={() => openBankStatement(bankStatus?.open === 0 ? 'all' : 'open')} className="action-button !min-h-11 min-w-0 justify-center !px-1.5 !text-xs sm:!min-h-9 sm:!px-3 sm:!text-sm">
          <Landmark className="hidden h-4 w-4 shrink-0 sm:block" aria-hidden="true" />
          {hasBankStatementForYear ? 'Kontoauszug' : 'EÜR starten'}
        </button>
        <ActionMenu
          ariaLabel="Buchung erfassen"
          variant="primary"
          icon={<><Plus className="hidden h-4 w-4 shrink-0 sm:block" aria-hidden="true" /><span>Buchung erfassen</span><ChevronDown className="hidden h-4 w-4 shrink-0 sm:block" aria-hidden="true" /></>}
          triggerClassName="inline-flex h-full min-h-11 w-full min-w-0 items-center justify-center gap-1.5 rounded-lg px-1.5 text-xs font-medium sm:min-h-9 sm:px-3 sm:text-sm"
          menuClassName="min-w-60"
        >
          <ActionMenuItem role="menuitem" icon={<Plus className="h-4 w-4" />} tone="orange" onClick={openNew}>Manuelle Buchung</ActionMenuItem>
          <ActionMenuItem role="menuitem" icon={<ReceiptText className="h-4 w-4" />} tone="green" disabled={!entriesReady} onClick={() => openPayment()}>Rechnungszahlung</ActionMenuItem>
          <ActionMenuItem role="menuitem" icon={<Calculator className="h-4 w-4" />} tone="indigo" disabled={!entriesReady} onClick={() => { setAllowanceDialogKind('home_office_day'); setAllowanceDialogOpen(true); }}>Pauschale erfassen</ActionMenuItem>
          <ActionMenuItem role="menuitem" icon={<Upload className="h-4 w-4" />} tone="indigo" onClick={() => setIsImportOpen(true)}>Aus Datei importieren</ActionMenuItem>
          <ActionMenuItem role="menuitem" icon={<Upload className="h-4 w-4" />} tone="indigo" onClick={() => setIsPaymentImportOpen(true)}>Zahlungsdienstleister importieren</ActionMenuItem>
        </ActionMenu>
        <button type="button" onClick={() => receiptFileInput.current?.click()} disabled={uploadingReceipt} className="action-button !min-h-11 min-w-0 justify-center !px-1.5 !text-xs sm:!min-h-9 sm:!px-3 sm:!text-sm">
          {uploadingReceipt
            ? <Loader2 className="hidden h-4 w-4 shrink-0 animate-spin sm:block" aria-hidden="true" />
            : <FileScan className="hidden h-4 w-4 shrink-0 sm:block" aria-hidden="true" />}
          {uploadingReceipt ? 'Wird hochgeladen …' : 'Beleg hochladen'}
        </button>
        <input ref={receiptFileInput} type="file" accept={RECEIPT_UPLOAD_ACCEPT} className="hidden" onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void uploadReceipt(file);
        }} />
      </div>
    )}
    <div className={hintTopicCount > 0 ? "grid items-start gap-3 lg:grid-cols-2" : undefined}>
      <HintPanel key={year} icon={Info} title={`Ihre EÜR für ${year}`}>
        <p className="py-2 text-sm text-gray-700">Erfasste Zahlungen, Belege und Geschäftsvorfälle bilden Ihre EÜR. Ein Rechnungsstatus allein erzeugt keine Einnahme. Erfassen Sie Zahlungen mit dem tatsächlichen Zahlungsdatum.</p>
        <section aria-labelledby="euer-aufstellung" className="mt-1 border-t border-gray-200 pb-2 pt-3">
          <h3 id="euer-aufstellung" className="text-sm font-semibold text-gray-900">Aufstellung {year}</h3>
          <dl className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-1.5 text-sm tabular-nums">
            {isSmallBusiness ? <>
              <dt className="text-gray-600">Einnahmen</dt><dd className="text-right text-emerald-700">{formatAmount(summary.income)}</dd>
              <dt className="text-gray-600">Ausgaben (brutto, inkl. nicht abziehbarer Vorsteuer)</dt><dd className="text-right text-rose-700">{formatAmount(summary.expenses)}</dd>
            </> : <>
              <dt className="text-gray-600">Betriebseinnahmen {incompleteSummaryCount ? '(vorläufig)' : '(netto)'}</dt><dd className="text-right text-emerald-700">{formatAmount(summary.income)}</dd>
              <dt className="text-gray-600">Vereinnahmte Umsatzsteuer</dt><dd className="text-right text-emerald-700">{formatAmount(summary.vatCollected)}</dd>
              <dt className="text-gray-600">Erstattete Umsatzsteuer vom Finanzamt</dt><dd className="text-right text-emerald-700">{formatAmount(summary.vatRefunded)}</dd>
              <dt className="text-gray-600">Betriebsausgaben {incompleteSummaryCount ? '(vorläufig)' : '(netto)'}</dt><dd className="text-right text-rose-700">{formatAmount(summary.expenses)}</dd>
              <dt className="text-gray-600">Gezahlte Vorsteuer</dt><dd className="text-right text-rose-700">{formatAmount(summary.inputTax)}</dd>
              <dt className="text-gray-600">An das Finanzamt gezahlte Umsatzsteuer</dt><dd className="text-right text-rose-700">{formatAmount(summary.vatPaid)}</dd>
            </>}
            <dt className="text-gray-600">Abschreibungen (AfA, Anlagenverzeichnis)</dt><dd className="text-right text-rose-700">{formatAmount(summary.depreciation)}</dd>
            {summary.assetPurchases > 0 && <><dt className="text-gray-500">davon Anlagenkäufe (über AfA): nicht in den Ausgaben{isSmallBusiness ? '' : ', Vorsteuer bleibt abziehbar'}</dt><dd className="text-right text-gray-500">{formatAmount(summary.assetPurchases)}</dd></>}
            <dt className="border-t border-gray-200 pt-1.5 font-semibold text-gray-900">Gewinn (Überschuss)</dt><dd className={`border-t border-gray-200 pt-1.5 text-right font-semibold ${summary.profit >= 0 ? 'text-gray-900' : 'text-rose-700'}`}>{formatAmount(summary.profit)}</dd>
          </dl>
          {sourceTotals.length > 0 && <>
            <h4 className="mt-3 text-xs font-semibold uppercase tracking-wide text-gray-500">{isSmallBusiness ? 'Einnahmen' : 'Betriebseinnahmen'} je Einnahmequelle</h4>
            <dl className="mt-1 grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-1 text-sm tabular-nums">
              {sourceTotals.map(total => <Fragment key={total.id ?? 'ohne'}>
                <dt className={`truncate ${total.id === null ? 'text-gray-500' : 'text-gray-600'}`} title={total.name}>{total.name} <span className="text-xs text-gray-400">· {total.count}</span></dt>
                <dd className={`text-right ${total.id === null ? 'text-gray-500' : 'text-emerald-700'}`}>{formatAmount(total.amount)}</dd>
              </Fragment>)}
            </dl>
          </>}
          <p className="mb-1 mt-2 text-xs text-gray-500">{isSmallBusiness
            ? 'Als Kleinunternehmer (§ 19 UStG) weisen Sie keine Umsatzsteuer aus und können keine Vorsteuer abziehen; Ausgaben zählen mit dem Bruttobetrag.'
            : 'Umsatzsteuer und Vorsteuer werden getrennt ausgewiesen. Zahlungen an das Finanzamt und Erstattungen zählen im Jahr des Zahlungsflusses. Orientierung, keine Steuerberatung.'}</p>
        </section>
      </HintPanel>

      <div hidden={hintTopicCount === 0}>
        <HintPanel icon={AlertTriangle} title="Hinweise zur EÜR" count={hintTopicCount} tone="warning">
          <div className="space-y-2 py-2">
              {entriesReady && legacyPaidInvoices.length > 0 && <HintPanel icon={AlertTriangle} tone="warning" title="Zahlung nachtragen" count={legacyPaidInvoices.length}>
                <p className="py-2 text-sm text-gray-700">Als bezahlt markierte Rechnungen ohne vollständige Zahlungsbuchung. Nur erfasste Zahlungen zählen in der EÜR.</p>
                <ul className="divide-y divide-gray-200">{legacyPaidInvoices.map(invoice => (
                  <li key={invoice.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                    <span className="min-w-0 text-sm text-gray-700"><span className="font-medium text-gray-900">{invoice.invoiceNumber}</span> · {invoice.customerName} · fehlt {formatAmount(getRemainingAmount(invoice))}</span>
                    {can('data.write') && <button type="button" onClick={() => openPayment(invoice.id)} className="action-button">Zahlung nachtragen</button>}
                  </li>
                ))}</ul>
                <p className="pb-1 pt-2 text-xs text-gray-500">Tragen Sie den fehlenden Betrag mit dem tatsächlichen Zahlungsdatum nach.</p>
              </HintPanel>}
              {entriesReady && legacyPaidCreditNotes.length > 0 && <HintPanel icon={AlertTriangle} tone="warning" title="Gutschriften prüfen" count={legacyPaidCreditNotes.length}>
                <p className="py-2 text-sm text-gray-700">Der Status „Bezahlt“ allein belegt keine Rückzahlung oder Verrechnung.</p>
                <p className="py-2 text-sm text-gray-700">Diese Gutschriften erzeugen hier keine automatische Buchung. Prüfen Sie den tatsächlichen Vorgang.</p>
                <button type="button" onClick={() => onNavigate?.('credit-notes')} className="action-button mb-1">Gutschriften öffnen</button>
              </HintPanel>}

              {bankStatus && bankStatement && bankStatus.total > 0 && (
                <HintPanel
                  icon={Landmark}
                  tone={bankStatus.open > 0 ? 'warning' : 'info'}
                  title={`Kontoauszug ${year}`}
                  count={bankStatus.open > 0 ? bankStatus.open : undefined}
                >
                  <p className="py-2 text-sm text-gray-700">{bankStatus.open > 0
                    ? `${bankStatus.open} von ${bankStatus.total} Umsätzen ${bankStatus.open === 1 ? 'ist' : 'sind'} noch keiner Buchung zugeordnet${bankStatus.reopened > 0 ? `, ${bankStatus.reopened} davon wieder offen, weil die Buchung gelöscht wurde` : ''}.`
                    : `Alle ${bankStatus.total} Umsätze sind zugeordnet.`}</p>
                  {bankStatus.openTransactions.length > 0 && (
                    <ul className="divide-y divide-gray-200">{bankStatus.openTransactions.slice(0, 6).map(transaction => (
                      <li key={transaction.id} className="flex items-center justify-between gap-3 py-2 text-sm text-gray-700">
                        <span className="min-w-0 truncate"><span className="tabular-nums text-gray-500">{formatDate(transaction.date, locale, 'DD.MM.YYYY')}</span> · <span className="font-medium text-gray-900">{transaction.counterparty || transaction.purpose || 'Ohne Angabe'}</span></span>
                        <span className={`shrink-0 tabular-nums ${transaction.amount > 0 ? 'text-emerald-700' : 'text-gray-900'}`}>{formatAmount(transaction.amount)}</span>
                      </li>
                    ))}</ul>
                  )}
                  {bankStatus.openTransactions.length > 6 && <p className="pt-2 text-xs text-gray-500">und {bankStatus.openTransactions.length - 6} weitere</p>}
                  <div className="flex flex-wrap gap-2 pb-1 pt-2">
                    {bankStatus.open > 0 && can('data.write') && <button type="button" onClick={() => openBankStatement('open')} className="action-button">Offene Umsätze zuordnen</button>}
                    <button type="button" onClick={() => openBankStatement('all')} className="action-button">Alle Umsätze ansehen</button>
                  </div>
                </HintPanel>
              )}
              {entriesReady && receiptsLoaded && partialReceipts.length > 0 && (
                <HintPanel icon={FileScan} tone="warning" title="Belege mit offenem Rest" count={partialReceipts.length}>
                  <p className="py-2 text-sm text-gray-700">{`Diese Belege aus ${year} sind erst teilweise bezahlt. Gezählt wird nur, was Sie tatsächlich gezahlt haben.`}</p>
                  <ul className="divide-y divide-gray-200">{partialReceipts.slice(0, 8).map(receipt => (
                    <li key={receipt.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                      <span className="min-w-0 text-sm text-gray-700">{partialReceiptLabels.get(receipt.id)}<span className="text-amber-700"> · {receiptPaymentSummary(receipt, formatAmount)}</span></span>
                      {can('data.write') && <button type="button" onClick={() => openFromReceipt(receipt)} className="action-button">Rest buchen</button>}
                    </li>
                  ))}</ul>
                  {unbookedReceipts.length === 0 && <button type="button" onClick={() => onNavigate?.('receipts')} className="action-button my-2">Belege öffnen</button>}
                </HintPanel>
              )}
              {entriesReady && receiptsLoaded && unbookedReceipts.length > 0 && (
                <HintPanel icon={FileScan} tone="warning" title="Belege ohne EÜR-Buchung" count={unbookedReceipts.length}>
                  <p className="py-2 text-sm text-gray-700">{`Diese Belege aus ${year} stehen in keiner Buchung. Sie zählen erst, wenn sie gebucht sind.`}</p>
                  <ul className="divide-y divide-gray-200">{unbookedReceipts.slice(0, 8).map(receipt => (
                    <li key={receipt.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                      <span className="min-w-0 text-sm text-gray-700">{unbookedReceiptLabels.get(receipt.id)}{receiptReviewNote(receipt) && <span className="text-amber-700"> · {receiptReviewNote(receipt)}</span>}</span>
                      {can('data.write') && !receiptReviewNote(receipt) && <button type="button" onClick={() => openFromReceipt(receipt)} className="action-button">Buchen</button>}
                      {can('data.write') && receiptReviewNote(receipt) && <button type="button" onClick={() => onNavigate?.('receipts')} className="action-button">Prüfen</button>}
                    </li>
                  ))}</ul>
                  {unbookedReceipts.length > 8 && <p className="pt-2 text-xs text-gray-500">und {unbookedReceipts.length - 8} weitere in den Belegen</p>}
                  <button type="button" onClick={() => onNavigate?.('receipts')} className="action-button my-2">Belege öffnen</button>
                </HintPanel>
              )}

              <DueRecurringExpensesNotice onBooked={() => { void loadEntries(); }} onSettled={() => setDueNoticeSettled(true)} onActiveChange={setDueNoticeActive} />
              {entriesReady && dueAllowanceGroups.length > 0 && <HintPanel icon={Info} title="Monatsanteile von Pauschalen buchen" count={dueAllowanceGroups.length}>
                <p className="py-2 text-sm text-gray-700">Abgelaufene Monate zeitanteiliger Pauschalen, die noch nicht gebucht sind.</p>
                <ul className="divide-y divide-gray-200">{dueAllowanceGroups.map(group => <li key={group.seriesId} className="flex flex-wrap items-center justify-between gap-3 py-2">
                  <span className="min-w-0 text-sm text-gray-700"><span className="font-medium text-gray-900">{group.description}</span> · {formatMonthSet(group.months)} · {formatAmount(group.amount)}</span>
                  {can('data.write') && <button type="button" onClick={() => void bookAllowanceSeries(group.seriesId)} disabled={bookingSeriesId !== null} className="action-button">{bookingSeriesId === group.seriesId ? 'Wird gebucht …' : 'Jetzt buchen'}</button>}
                </li>)}</ul>
                <p className="pb-1 pt-2 text-xs text-gray-500">Bis zur Buchung zählen diese Pauschalen nur zur Prognose.</p>
              </HintPanel>}

              {(displayHints.length > 0 || hiddenScreenHints.length > 0) && <HintPanel icon={AlertTriangle} tone="warning" title="Prüfhinweise" count={displayHints.length || undefined}>
                <p className="py-2 text-sm text-gray-700">Diese Hinweise helfen bei der Vorbereitung und ersetzen keine steuerliche Prüfung.</p>
                {displayHints.length > 0 && <ul className="divide-y divide-gray-200 text-sm text-gray-700">{displayHints.slice(0, 6 + allowanceIssues.length).map(hint => (
                  <li key={hint.key} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2">
                    <span className="min-w-0 flex-1 basis-64">{hint.text}</span>
                    {hint.entry && can('data.write') && hint.entry.sourceType !== 'vat_payment' && <button type="button" onClick={() => openEdit(hint.entry!)} className="action-icon-button shrink-0" aria-label="Buchung bearbeiten" title="Buchung bearbeiten"><Pencil className="h-4 w-4" /></button>}
                    {hint.invoiceId && <button type="button" onClick={() => onNavigate?.('invoices')} className="action-icon-button shrink-0" aria-label="Rechnungen öffnen" title="Rechnungen öffnen"><ArrowRight className="h-4 w-4" /></button>}
                    {!hint.key.startsWith('allowance-') && <button type="button" onClick={() => setHintDismissed([hint.key], true)} className="action-icon-button shrink-0" aria-label="Hinweis ausblenden" title="Ausblenden (bleibt im Export)"><EyeOff className="h-4 w-4" /></button>}
                  </li>
                ))}</ul>}
                {visibleScreenHints.length > 6 && <p className="pb-1 text-xs text-gray-500">Weitere Hinweise sind im Steuerberater-Export enthalten.</p>}
                {hiddenScreenHints.length > 0 && <div className="pt-2 text-xs text-gray-500">
                  <button type="button" onClick={() => setShowDismissedHints(open => !open)} aria-expanded={showDismissedHints} className="font-medium text-primary-custom hover:underline">{showDismissedHints ? 'Ausgeblendete Hinweise verbergen' : (hiddenScreenHints.length === 1 ? '1 ausgeblendeten Hinweis anzeigen' : `${hiddenScreenHints.length} ausgeblendete Hinweise anzeigen`)}</button>
                  {showDismissedHints && <ul className="mt-2 divide-y divide-gray-200 text-sm text-gray-600">
                    {hiddenScreenHints.map(hint => <li key={hint.key} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2">
                      <span className="min-w-0 flex-1 basis-64">{hint.text}</span>
                      <button type="button" onClick={() => setHintDismissed([hint.key], false)} className="action-button shrink-0">Wieder einblenden</button>
                    </li>)}
                  </ul>}
                </div>}
              </HintPanel>}

              {incompleteSummaryCount > 0 && <HintPanel icon={AlertTriangle} tone="warning" title="USt-Angaben vervollständigen" count={incompleteSummaryCount}>
                <p className="py-2 text-sm text-gray-700">{incompleteSummaryNotice}</p>
              </HintPanel>}

              {fixedAssetsFailed && <p className="py-2 text-sm text-amber-800">Das Anlagenverzeichnis konnte nicht geladen werden; die Abschreibungen sind mit 0 angesetzt.</p>}
              {purchaseCandidates.length > 0 && <section role="status" aria-label="Mögliche Anlagenkäufe" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                <p>{purchaseCandidates.length} {purchaseCandidates.length === 1 ? 'Ausgabe sieht' : 'Ausgaben sehen'} aus wie der Kauf einer Anlage aus dem Anlagenverzeichnis. Ohne Verknüpfung werden sie doppelt abgezogen (Ausgabe und AfA).</p>
                <ul className="mt-2 divide-y divide-amber-200">
                  {purchaseCandidates.map(match => <li key={`${match.assetId}:${match.entryId}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div className="min-w-0"><p className="font-medium">{match.entry.description}</p><p className="text-xs text-amber-800">{formatDate(dateKey(match.entry.entryDate), locale, company?.dateFormat)} · {formatAmount(match.entry.amount)} · Anlage: {match.asset.name} ({formatAmount(match.asset.acquisitionCost)})</p></div>
                    {can('data.write') && <div className="flex flex-wrap gap-2">
                      <button type="button" disabled={busy} onClick={() => void linkPurchase(match.assetId, match.entryId)} className="rounded-md bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-60">Als Anlagenkauf verknüpfen</button>
                      <button type="button" disabled={busy} onClick={() => dismissPurchaseMatch(match.assetId, match.entryId)} className="rounded-md border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-60">Ist kein Anlagenkauf</button>
                    </div>}
                  </li>)}
                </ul>
              </section>}

          </div>
        </HintPanel>
      </div>
    </div>

    {forecastDialogOpen && <EuerForecastDialog
      year={year}
      plans={forecastPlans}
      draft={forecastDraft}
      setDraft={setForecastDraft}
      formOpen={forecastFormOpen}
      editingId={editingForecastId}
      canWrite={can('data.write')}
      busy={busy}
      ready={entriesReady}
      totals={forecastTotalsView}
      projectionExtras={forecastExtras}
      categoryLabels={categoryLabels}
      formatAmount={formatAmount}
      formatPlanDate={date => formatDate(new Date(`${date}T00:00:00`), locale, company?.dateFormat)}
      onAdd={() => { setForecastDraft({ entryType: 'expense', date: `${year}-${String(new Date().getMonth() + 1).padStart(2, '0')}-01`, description: '', category: null, amount: 0 }); setEditingForecastId(null); setForecastFormOpen(true); }}
      onEdit={plan => { setForecastDraft({ entryType: plan.entryType, date: plan.date, description: plan.description, category: plan.category, amount: plan.amount }); setEditingForecastId(plan.id); setForecastFormOpen(true); }}
      onRemove={plan => void removeForecastPlan(plan)}
      onCancelForm={() => { setForecastFormOpen(false); setEditingForecastId(null); }}
      onSubmit={event => void saveForecastPlan(event)}
      onClose={() => { setForecastDialogOpen(false); setForecastFormOpen(false); setEditingForecastId(null); }}
    />}

    <section className="rounded-xl border border-gray-100 bg-white shadow-sm">
      <div className="p-3.5 sm:p-4">
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
          <div className="min-w-0 flex-1 basis-64">
            <h2 className="text-lg font-semibold text-gray-900">Monatsübersicht</h2>
            {/* Beide Texte liegen übereinander in einer Rasterzelle: Die Höhe richtet sich nach dem längeren,
                der Wechsel von „Inkl. Prognose“ verschiebt deshalb nichts. */}
            <div className="mt-1 grid text-xs text-gray-500">
              <p className={`col-start-1 row-start-1 ${monthsWithForecast ? 'invisible' : ''}`} aria-hidden={monthsWithForecast}>Nur Ist-Buchungen.</p>
              <p className={`col-start-1 row-start-1 ${monthsWithForecast ? '' : 'invisible'}`} aria-hidden={!monthsWithForecast}>Mit Prognose. Exporte enthalten nur Ist-Buchungen.</p>
            </div>
            {incompleteSummaryCount > 0 && <p className="mt-1 text-xs text-amber-700">Vorläufig · {incompleteSummaryCount} {incompleteSummaryCount === 1 ? 'Buchung mit unklarer USt' : 'Buchungen mit unklarer USt'}</p>}
            {hasEuerYearShift && <p className="mt-1 text-xs text-gray-500">Monatswerte folgen dem Buchungsdatum. Einzelne Zahlungen können nach § 11 EStG einem anderen EÜR-Jahr zugeordnet sein.</p>}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button type="button" onClick={() => setForecastDialogOpen(true)} className="action-button h-9 justify-center">Prognose</button>
            <button type="button" aria-pressed={monthsWithForecast} onClick={() => setMonthsWithForecast(value => !value)} className={`action-button h-9 justify-center ${monthsWithForecast ? '!border-primary-custom !bg-primary-light-custom !text-gray-900' : ''}`}>Inkl. Prognose</button>
            <ActionMenu ariaLabel="Export öffnen" title="Export" icon={<FileOutput className="h-4 w-4" />} containerClassName="shrink-0" triggerClassName="action-menu-export-trigger !h-9 !min-h-0" menuClassName="min-w-56">
              <ActionMenuItem icon={<FileText className="h-4 w-4" />} tone="blue" onClick={exportCsv}>Steuerberater-Export (CSV)</ActionMenuItem>
              <ActionMenuItem icon={<FileJson className="h-4 w-4" />} tone="indigo" onClick={exportJson}>Steuerberater-Export (JSON)</ActionMenuItem>
              <ActionMenuItem icon={<FileOutput className="h-4 w-4" />} tone="green" onClick={exportPdf}>PDF</ActionMenuItem>
              <ActionMenuItem icon={<FileText className="h-4 w-4" />} tone="blue" onClick={exportMonthlyCsv}>Monatsübersicht (CSV)</ActionMenuItem>
              <ActionMenuItem icon={<FileOutput className="h-4 w-4" />} tone="green" onClick={exportMonthlyPdf}>Monatsübersicht (PDF)</ActionMenuItem>
            </ActionMenu>
          </div>
        </div>
        <div className="mt-3 hidden overflow-x-auto tablet:block">
          <table className="w-full min-w-[480px]">
            <thead className="bg-gray-50"><tr><th className="px-4 py-0.5 text-left table-head text-gray-500">Monat</th><th className="px-4 py-0.5 text-right table-head text-gray-500">{isSmallBusiness ? 'Einnahmen' : incompleteSummaryCount ? 'Einnahmen (vorläufig)' : 'Einnahmen (netto)'}</th><th className="px-4 py-0.5 text-right table-head text-gray-500">{isSmallBusiness ? 'Ausgaben (brutto)' : incompleteSummaryCount ? 'Ausgaben (vorläufig)' : 'Ausgaben (netto)'}</th>{!isSmallBusiness && <th className="px-4 py-0.5 text-right table-head text-gray-500">USt-Saldo</th>}<th className="px-4 py-0.5 text-right table-head text-gray-500">Überschuss</th></tr></thead>
            <tbody className="divide-y divide-gray-200 bg-white">
              {monthlyView.map(item => <tr key={item.month} className={selectedMonth === item.month ? 'bg-primary-light-custom' : 'hover:bg-gray-50'}>
                <td className="px-4 py-0.5 font-medium text-gray-900"><button type="button" aria-pressed={selectedMonth === item.month} onClick={() => setSelectedMonth(current => current === item.month ? null : item.month)} className="rounded text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-custom lg:!min-h-7">{monthLabel(locale, year, item.month)}</button></td>
                <td className="px-4 py-0.5 text-right text-emerald-700">{formatAmount(item.income)}{item.forecastIncome !== 0 && <span className="block text-xs font-normal text-gray-500">davon Prognose {formatAmount(item.forecastIncome)}</span>}</td>
                <td className="px-4 py-0.5 text-right text-rose-700">
                  <div className="group relative flex min-h-6 items-center justify-end">
                    <span className={can('data.write') ? 'transition-opacity group-hover:opacity-0 group-focus-within:opacity-0' : ''}>{formatAmount(item.expenses)}{item.forecastExpenses !== 0 && <span className="block text-xs font-normal text-gray-500">davon Prognose {formatAmount(item.forecastExpenses)}</span>}</span>
                    {addExpenseAction(item.month)}
                  </div>
                </td>
                {!isSmallBusiness && <td className="px-4 py-0.5 text-right text-gray-600">{formatAmount(item.vatBalance)}</td>}
                <td className={`px-4 py-0.5 text-right font-medium ${item.profit >= 0 ? 'text-gray-900' : 'text-rose-700'}`}>{formatAmount(item.profit)}</td>
              </tr>)}
            </tbody>
            <tfoot className="border-t-2 border-gray-200 bg-gray-50">
              <tr>
                <td className="px-4 py-0.5 font-semibold text-gray-900">{monthsWithForecast ? 'Summe inkl. Prognose' : 'Summe'}</td>
                <td className="px-4 py-0.5 text-right font-semibold text-emerald-700">{formatAmount(yearTotalView.income)}</td>
                <td className="px-4 py-0.5 text-right font-semibold text-rose-700">{formatAmount(yearTotalView.expenses)}</td>
                {!isSmallBusiness && <td className="px-4 py-0.5 text-right font-semibold text-gray-600">{formatAmount(monthlyTotals.vatBalance)}</td>}
                <td className={`px-4 py-0.5 text-right font-semibold ${yearTotalView.profit >= 0 ? 'text-gray-900' : 'text-rose-700'}`}>{formatAmount(yearTotalView.profit)}</td>
              </tr>
              <tr>
                <td className="px-4 py-0.5 font-semibold text-gray-900"><span className="inline-flex items-center gap-1">{monthsWithForecast ? 'Ø pro Monat (Ist)' : 'Ø pro Monat'}<FloatingInfoTooltip label="Berechnung des Monatsdurchschnitts" text={MONTHLY_AVERAGE_HELP} /></span></td>
                <td className="px-4 py-0.5 text-right font-semibold text-emerald-700">{formatAmount(yearlyMonthlyAverage.income)}</td>
                <td className="px-4 py-0.5 text-right font-semibold text-rose-700">{formatAmount(yearlyMonthlyAverage.expenses)}</td>
                {!isSmallBusiness && <td />}
                <td className={`px-4 py-0.5 text-right font-semibold ${yearlyMonthlyAverage.profit >= 0 ? 'text-gray-900' : 'text-rose-700'}`}>{formatAmount(yearlyMonthlyAverage.profit)}</td>
              </tr>
              <tr>
                <td className="px-4 pb-3 pl-4 text-xs font-normal text-gray-500">{activeAverageLabel}</td>
                <td className="px-4 pb-3 text-right text-xs font-medium text-gray-500">{activeMonthlyAverage ? formatAmount(activeMonthlyAverage.income) : '–'}</td>
                <td className="px-4 pb-3 text-right text-xs font-medium text-gray-500">{activeMonthlyAverage ? formatAmount(activeMonthlyAverage.expenses) : '–'}</td>
                {!isSmallBusiness && <td />}
                <td className="px-4 pb-3 text-right text-xs font-medium text-gray-500">{activeMonthlyAverage ? formatAmount(activeMonthlyAverage.profit) : '–'}</td>
              </tr>
            </tfoot>
          </table>
          {summary.depreciation > 0 && <p className="mt-2 text-xs text-gray-500">Die Summe enthält die Jahres-AfA von {formatAmount(summary.depreciation)} aus dem Anlagenverzeichnis; sie steht in keinem einzelnen Monat.</p>}
        </div>
        <div id="euer-monate-mobil" className="mt-2 divide-y divide-gray-100 tablet:hidden">{mobileMonths.map(item => (
          <article key={item.month} className="py-1 first:pt-0 last:pb-0">
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setSelectedMonth(current => current === item.month ? null : item.month)} aria-pressed={selectedMonth === item.month} className={`flex min-w-0 flex-1 items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-left ${selectedMonth === item.month ? 'bg-primary-light-custom' : ''}`}>
                <span className="font-medium text-gray-900">{monthLabel(locale, year, item.month)}</span>
                <span className={`font-semibold ${item.profit >= 0 ? 'text-gray-900' : 'text-rose-700'}`}>{formatAmount(item.profit)}</span>
              </button>
              {addExpenseAction(item.month, true)}
            </div>
            <p className="mt-0.5 px-2 text-xs text-gray-500">Einnahmen <span className="font-medium text-emerald-700">{formatAmount(item.income)}</span> · Ausgaben <span className="font-medium text-rose-700">{formatAmount(item.expenses)}</span>{(item.forecastIncome !== 0 || item.forecastExpenses !== 0) && <> · davon Prognose {formatAmount(item.forecastIncome - item.forecastExpenses)}</>}</p>
          </article>
        ))}</div>
        <div className="mt-2 border-t border-gray-200 pt-2 tablet:hidden">
          <div className="flex items-start justify-between gap-3"><span className="font-semibold text-gray-900">{monthsWithForecast ? 'Summe inkl. Prognose' : 'Summe'}<span className="mt-1 block text-xs font-normal text-gray-500">Einnahmen {formatAmount(yearTotalView.income)} · Ausgaben {formatAmount(yearTotalView.expenses)}</span></span><span className={`font-semibold ${yearTotalView.profit >= 0 ? 'text-gray-900' : 'text-rose-700'}`}>{formatAmount(yearTotalView.profit)}</span></div>
          {allMobileMonths && <div className="mt-3 flex items-start justify-between gap-3">
            <span><span className="inline-flex items-center gap-1 font-semibold text-gray-900">{monthsWithForecast ? 'Ø pro Monat (Ist)' : 'Ø pro Monat'}<FloatingInfoTooltip label="Berechnung des Monatsdurchschnitts" text={MONTHLY_AVERAGE_HELP} /></span><span className="mt-1 block text-xs font-normal text-gray-500">{activeAverageLabel}</span></span>
            <span className="text-right">
              <span className={`block font-semibold ${yearlyMonthlyAverage.profit >= 0 ? 'text-gray-900' : 'text-rose-700'}`}>{formatAmount(yearlyMonthlyAverage.profit)}</span>
              <span className="mt-1 block text-xs font-normal text-gray-500">{activeMonthlyAverage ? formatAmount(activeMonthlyAverage.profit) : '–'}</span>
            </span>
          </div>}
          {allMobileMonths && <div className="mt-3 grid grid-cols-2 gap-3 text-sm">
            <div><p className="text-xs text-gray-500">Einnahmen</p><p className="mt-1 font-semibold text-emerald-700">{formatAmount(yearlyMonthlyAverage.income)}</p><p className="mt-1 text-xs text-gray-500">{activeMonthlyAverage ? formatAmount(activeMonthlyAverage.income) : '–'}</p></div>
            <div><p className="text-xs text-gray-500">Ausgaben</p><p className="mt-1 font-semibold text-rose-700">{formatAmount(yearlyMonthlyAverage.expenses)}</p><p className="mt-1 text-xs text-gray-500">{activeMonthlyAverage ? formatAmount(activeMonthlyAverage.expenses) : '–'}</p></div>
          </div>}
          <button type="button" aria-expanded={allMobileMonths} aria-controls="euer-monate-mobil" onClick={() => setAllMobileMonths(value => !value)} className="action-button mt-2 min-h-10">
            {allMobileMonths ? 'Weniger Monate anzeigen' : 'Alle 12 Monate anzeigen'}
          </button>
        </div>
      </div>
    </section>


    <section className="rounded-xl border border-gray-100 bg-white shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2 p-3.5 sm:p-4"><div><h2 className="text-lg font-semibold text-gray-900">Buchungen</h2>{selectedMonth !== null && <p className="mt-2 text-sm text-gray-700">Nur <strong>{monthLabel(locale, year, selectedMonth)}</strong> · {monthFilteredRows.length} {monthFilteredRows.length === 1 ? 'Buchung' : 'Buchungen'} <button type="button" onClick={() => setSelectedMonth(null)} className="ml-2 font-medium text-primary-custom hover:underline">Alle Monate anzeigen</button></p>}</div>
        <div className="ml-auto flex flex-wrap justify-end gap-2">
          <button type="button" aria-pressed={showVoided} onClick={() => setShowVoided(value => !value)} className={`rounded-lg border px-3 py-2 text-sm ${showVoided ? 'border-primary-custom bg-primary-light-custom text-gray-900' : 'border-gray-300 bg-white text-gray-700'}`}>Stornierte Buchungen</button>
          <button type="button" aria-pressed={vatIncompleteOnly} onClick={() => setVatIncompleteOnly(value => !value)} className={`rounded-lg border px-3 py-2 text-sm ${vatIncompleteOnly ? 'border-primary-custom bg-primary-light-custom text-gray-900' : 'border-gray-300 bg-white text-gray-700'}`}>USt unvollständig ({incompleteCount})</button>
        </div>
      </div>
      {loading ? <TableSkeleton rows={6} columns={6} label="EÜR-Buchungen werden geladen …" className="border-t border-gray-100" /> : listedRows.length === 0 ? <EmptyState variant="bars" title={`Für ${year} sind noch keine Buchungen vorhanden.`} /> : <>
        <div ref={tableRef} className="hidden w-full min-w-0 max-w-full overflow-hidden tablet:block">
          <table className="euer-bookings-table w-full table-fixed">
            <colgroup>
              <col style={{ width: EUER_COLUMN_WIDTHS.date }} />
              <col />
              <col style={{ width: wideBookingTable ? EUER_COLUMN_WIDTHS.category : EUER_COLUMN_WIDTHS.categoryCompact }} />
              {wideBookingTable && <col style={{ width: EUER_COLUMN_WIDTHS.source }} />}
              <col style={{ width: EUER_COLUMN_WIDTHS.amount }} />
              <col style={{ width: showInlineActions ? EUER_TABLE_LAYOUT.actionsColumnWidth : ACTION_MENU_COLUMN_WIDTH }} />
            </colgroup>
            <thead className="bg-gray-50"><tr><SortableTableHeader label="Datum" sortKey="date" activeKey={bookingSort.key} direction={bookingSort.direction} onSort={handleBookingSort} className="whitespace-nowrap px-3 py-3" /><SortableTableHeader label="Beschreibung" sortKey="description" activeKey={bookingSort.key} direction={bookingSort.direction} onSort={handleBookingSort} className="whitespace-nowrap px-3 py-3" /><SortableTableHeader label="Kategorie" sortKey="category" activeKey={bookingSort.key} direction={bookingSort.direction} onSort={handleBookingSort} className="whitespace-nowrap px-3 py-3" />{wideBookingTable && <SortableTableHeader label="Quelle" sortKey="source" activeKey={bookingSort.key} direction={bookingSort.direction} onSort={handleBookingSort} className="whitespace-nowrap px-3 py-3" />}<SortableTableHeader label="Betrag" sortKey="amount" align="right" activeKey={bookingSort.key} direction={bookingSort.direction} onSort={handleBookingSort} className="whitespace-nowrap px-3 py-3" /><th style={{ width: showInlineActions ? EUER_TABLE_LAYOUT.actionsColumnWidth : ACTION_MENU_COLUMN_WIDTH }} className={`sticky right-0 z-20 whitespace-nowrap bg-gray-50 py-3 text-left table-head text-gray-500 ${showInlineActions ? 'px-3' : 'px-2'}`}><span className="sr-only">Aktionen</span></th></tr></thead>
            <tbody className="divide-y divide-gray-200 bg-white">{visibleRows.length === 0 && <tr><td colSpan={wideBookingTable ? 6 : 5} className="px-4 py-8 text-center text-sm text-gray-500">{emptyBookingsMessage}</td></tr>}{sortedVisibleRows.map(row => { const entry = entriesById.get(row.id); return <tr key={row.id} className={`group ${row.status === 'voided' ? 'bg-gray-50' : 'hover:bg-gray-50'}`}><td className="whitespace-nowrap px-3 py-2 text-sm text-gray-900">{formatDate(row.entryDate, locale, company?.dateFormat)}</td><td className="max-w-0 px-3 py-2 text-sm"><div className="flex min-w-0 items-center gap-1"><div className="min-w-0 truncate font-medium text-gray-900" title={row.description}>{row.description}</div>{row.invoiceId && <button type="button" onClick={() => void openInvoicePreview(row.invoiceId!)} disabled={previewLoadingInvoiceId === row.invoiceId} aria-label="PDF-Vorschau öffnen" title="PDF-Vorschau" className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-primary-custom hover:bg-primary-light-custom focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-custom disabled:opacity-60">{previewLoadingInvoiceId === row.invoiceId ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}</button>}</div>{row.status === 'voided' && <span className="mt-1 inline-block text-xs font-medium text-gray-500">Storniert · nicht in den Summen</span>}{entry && linkedPurchaseIds.has(entry.id) && <div className="mt-1 text-xs text-primary-custom">Anlagenkauf (zählt über die AfA)</div>}{row.notes && <div className="mt-1 truncate text-xs text-gray-500" title={row.notes}>{row.notes}</div>}{entry && isActiveEuerEntry(entry) && (!company?.isSmallBusiness && hasIncompleteEuerVat(entry)) && <div className="mt-1 text-xs text-amber-700">USt-Angaben unvollständig</div>}{entry?.euerYear && entry.euerYear !== Number(String(entry.entryDate).slice(0, 4)) && <div className="mt-1 text-xs text-gray-500">zählt zu {entry.euerYear} (§ 11 EStG)</div>}</td><td className="max-w-0 px-3 py-2 text-sm text-gray-600"><span className="block truncate" title={categoryLabels[row.category]}>{categoryLabels[row.category]}</span></td>{wideBookingTable && <td className="max-w-0 px-3 py-2 text-xs text-gray-500"><span className="block truncate" title={row.sourceLabel || 'Manuell'}>{row.sourceLabel || 'Manuell'}</span></td>}<td className={`whitespace-nowrap px-3 py-2 text-right text-sm font-medium ${row.status === 'voided' ? 'text-gray-500 line-through' : row.entryType === 'income' ? 'text-emerald-700' : 'text-rose-700'}`}>{row.entryType === 'expense' ? '-' : row.amount < 0 ? '-' : '+'}{formatAmount(Math.abs(row.amount))}</td><td style={{ width: showInlineActions ? EUER_TABLE_LAYOUT.actionsColumnWidth : ACTION_MENU_COLUMN_WIDTH }} className={`sticky right-0 z-10 bg-white py-2 text-sm transition-colors group-hover:bg-gray-50 ${showInlineActions ? 'px-3' : 'px-2'}`}>{entry && !isActiveEuerEntry(entry) ? <button type="button" onClick={() => void openHistory(entry)} className="action-icon-button action-icon-blue" aria-label="Änderungsverlauf der stornierten Buchung öffnen" title="Änderungsverlauf" disabled={busy}><History className="h-4 w-4" /></button> : entry && entry.sourceType === 'vat_payment' ? <button type="button" onClick={() => onNavigate?.('vat')} className="action-icon-button action-icon-blue" title="USt-Zahlung verwalten" aria-label="USt-Zahlung in der Umsatzsteuer-Übersicht verwalten"><Landmark className="h-4 w-4" /></button> : entry && (showInlineActions ? <div className="flex flex-nowrap items-center justify-end gap-1"><button type="button" onClick={() => openEdit(entry)} className="action-icon-button action-icon-indigo" title="Bearbeiten" disabled={busy}><Pencil className="h-4 w-4" /></button><button type="button" onClick={() => openCorrection(entry)} className="action-icon-button action-icon-blue" title="Korrektur" disabled={busy}><RotateCcw className="h-4 w-4" /></button><button type="button" onClick={() => void openHistory(entry)} className="action-icon-button action-icon-blue" title="Historie" disabled={busy}><History className="h-4 w-4" /></button>{entry.entryType === 'expense' && entry.category !== 'allowance' && can('data.write') && <button type="button" onClick={() => setExpenseTemplateEntry(entry)} className="action-icon-button action-icon-blue" title="Als Fixkosten speichern" disabled={busy}><CalendarClock className="h-4 w-4" /></button>}<button type="button" onClick={() => void remove(row)} className="action-icon-button action-icon-red" title="Stornieren" disabled={busy}><Trash2 className="h-4 w-4" /></button></div> : <ActionMenu triggerClassName="action-icon-button action-icon-blue"><ActionMenuItem icon={<Pencil className="h-4 w-4" />} tone="indigo" onClick={() => openEdit(entry)} disabled={busy}>Bearbeiten</ActionMenuItem><ActionMenuItem icon={<RotateCcw className="h-4 w-4" />} tone="blue" onClick={() => openCorrection(entry)} disabled={busy}>Korrektur</ActionMenuItem><ActionMenuItem icon={<History className="h-4 w-4" />} tone="blue" onClick={() => void openHistory(entry)} disabled={busy}>Historie</ActionMenuItem>{entry.entryType === 'expense' && entry.category !== 'allowance' && can('data.write') && <ActionMenuItem icon={<CalendarClock className="h-4 w-4" />} tone="blue" onClick={() => setExpenseTemplateEntry(entry)} disabled={busy}>Als Fixkosten speichern</ActionMenuItem>}<ActionMenuItem icon={<Trash2 className="h-4 w-4" />} tone="red" onClick={() => void remove(row)} disabled={busy}>Stornieren</ActionMenuItem></ActionMenu>)}</td></tr>; })}</tbody>
          </table>
        </div>
        <div className="divide-y divide-gray-100 tablet:hidden">{visibleRows.length === 0 && <p className="py-8 text-center text-sm text-gray-500">{emptyBookingsMessage}</p>}{sortedVisibleRows.map(row => { const entry = entriesById.get(row.id); return <article key={row.id} className={`px-3 py-2 ${row.status === 'voided' ? 'bg-gray-50' : ''}`}><div className="flex items-start justify-between gap-3"><div className="min-w-0"><div className="flex min-w-0 items-center gap-1"><p className="min-w-0 break-words text-sm font-medium text-gray-900" title={row.description}>{row.description}</p>{row.invoiceId && <button type="button" onClick={() => void openInvoicePreview(row.invoiceId!)} disabled={previewLoadingInvoiceId === row.invoiceId} aria-label="PDF-Vorschau öffnen" title="PDF-Vorschau" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded text-primary-custom hover:bg-primary-light-custom focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-custom disabled:opacity-60">{previewLoadingInvoiceId === row.invoiceId ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}</button>}</div>{row.status === 'voided' && <span className="mt-1 inline-block text-xs font-medium text-gray-500">Storniert · nicht in den Summen</span>}{entry && linkedPurchaseIds.has(entry.id) && <div className="mt-1 text-xs text-primary-custom">Anlagenkauf (zählt über die AfA)</div>}<p className="mt-0.5 break-words text-xs text-gray-500">{formatDate(row.entryDate, locale, company?.dateFormat)} · {categoryLabels[row.category]} · {row.sourceLabel || 'Manuell'}{row.automatic ? ' · Automatisch' : ''}</p></div><div className="flex shrink-0 items-start gap-2"><p className={`whitespace-nowrap text-sm font-semibold ${row.status === 'voided' ? 'text-gray-500 line-through' : row.entryType === 'income' ? 'text-emerald-700' : 'text-rose-700'}`}>{row.entryType === 'expense' ? '-' : row.amount < 0 ? '-' : '+'}{formatAmount(Math.abs(row.amount))}</p>{entry && !isActiveEuerEntry(entry) ? <button type="button" onClick={() => void openHistory(entry)} className="action-icon-button action-icon-blue" aria-label="Änderungsverlauf der stornierten Buchung öffnen" title="Änderungsverlauf" disabled={busy}><History className="h-4 w-4" /></button> : entry && entry.sourceType === 'vat_payment' ? <button type="button" onClick={() => onNavigate?.('vat')} className="action-icon-button action-icon-blue" title="USt-Zahlung verwalten" aria-label="USt-Zahlung in der Umsatzsteuer-Übersicht verwalten"><Landmark className="h-4 w-4" /></button> : entry && <ActionMenu containerClassName="self-center" triggerClassName="action-icon-button action-icon-blue"><ActionMenuItem icon={<Pencil className="h-4 w-4" />} tone="indigo" onClick={() => openEdit(entry)} disabled={busy}>Bearbeiten</ActionMenuItem><ActionMenuItem icon={<RotateCcw className="h-4 w-4" />} tone="blue" onClick={() => openCorrection(entry)} disabled={busy}>Korrektur</ActionMenuItem><ActionMenuItem icon={<History className="h-4 w-4" />} tone="blue" onClick={() => void openHistory(entry)} disabled={busy}>Historie</ActionMenuItem>{entry.entryType === 'expense' && entry.category !== 'allowance' && can('data.write') && <ActionMenuItem icon={<CalendarClock className="h-4 w-4" />} tone="blue" onClick={() => setExpenseTemplateEntry(entry)} disabled={busy}>Als Fixkosten speichern</ActionMenuItem>}<ActionMenuItem icon={<Trash2 className="h-4 w-4" />} tone="red" onClick={() => void remove(row)} disabled={busy}>Stornieren</ActionMenuItem></ActionMenu>}</div></div>{row.notes && <p className="mt-2 line-clamp-2 text-xs text-gray-500">{row.notes}</p>}{entry && isActiveEuerEntry(entry) && (!company?.isSmallBusiness && hasIncompleteEuerVat(entry)) && <p className="mt-2 text-xs text-amber-700">USt-Angaben unvollständig</p>}</article>; })}</div>
      </>}
    </section>

    {can('workspace.settings') && incomeTaxItems.length > 0 && <section className="rounded-xl border border-dashed border-gray-300 bg-white p-4 sm:p-5" aria-labelledby="income-tax-items-heading">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0"><h2 id="income-tax-items-heading" className="font-semibold text-gray-800">Nur für die Einkommensteuererklärung · {year}</h2><p className="mt-1 text-sm text-gray-500">Private Posten. Sie gehören nicht zur EÜR und fließen in keine EÜR-Summe, keinen Export und keine Umsatzsteuer.</p></div>
        {can('data.write') && <button type="button" disabled={!entriesReady || busy} onClick={() => { setAllowanceDialogKind('other_income_tax'); setAllowanceDialogOpen(true); }} className="min-h-10 rounded-lg border border-gray-300 bg-white px-3 text-sm font-medium text-gray-700 disabled:opacity-50"><Plus className="mr-1 inline h-4 w-4" />Posten hinzufügen</button>}
      </div>
      <ul className="mt-3 divide-y divide-gray-100">{incomeTaxItems.map(item => <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
        <span className="min-w-0 text-sm"><span className="font-medium text-gray-800">{item.description}</span><span className="block text-xs text-gray-500">{getAllowanceDefinition(item.kind)?.label}{item.paidOn ? ` · ${formatDate(new Date(`${item.paidOn}T00:00:00`), locale, company?.dateFormat)}` : ''}{item.notes ? ` · ${item.notes}` : ''}</span></span>
        <span className="flex items-center gap-3 text-sm"><span className="font-medium text-gray-700">{formatAmount(item.amount)}</span>{can('data.write') && <button type="button" onClick={() => void removeIncomeTaxItem(item)} disabled={busy} className="action-icon-button action-icon-red" title="Löschen" aria-label={`${item.description} löschen`}><Trash2 className="h-4 w-4" /></button>}</span>
      </li>)}</ul>
      <p className="mt-2 border-t border-gray-100 pt-2 text-right text-sm text-gray-600">Summe {formatAmount(incomeTaxItems.reduce((sum, item) => Math.round((sum + item.amount) * 100) / 100, 0))}</p>
    </section>}

    {dialogEntry !== undefined && (
      <DialogShell unsavedChangesGuard
        titleId="euer-entry-dialog-title"
        icon={dialogEntry ? Pencil : draft.sourceType === 'correction' ? RotateCcw : Plus}
        title={isQuickExpense ? 'Ausgabe erfassen' : dialogEntry ? 'EÜR-Buchung bearbeiten' : draft.sourceType === 'invoice_payment' ? 'Rechnungszahlung erfassen' : draft.sourceType === 'correction' ? 'Korrektur erfassen' : 'EÜR-Buchung erfassen'}
        simpleTitle
        onClose={closeDialog}
        onSubmit={submit}
        size="xl"
        footer={(
          <>
            <button type="button" onClick={closeDialog} className="min-h-12 rounded-lg border border-gray-300 bg-white px-8 py-2 text-base font-medium text-gray-700 transition hover:bg-gray-50">Abbrechen</button>
            <button type="submit" disabled={busy} className="btn-primary min-h-12 rounded-lg px-8 py-2 text-base font-semibold text-white transition hover:brightness-90">{busy ? 'Speichern …' : dialogEntry ? 'Änderungen speichern' : draft.sourceType === 'correction' ? 'Korrektur speichern' : 'Speichern'}</button>
          </>
        )}
      >
        {error && <div className="mb-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}
        <div className={`${isQuickExpense ? 'space-y-3' : 'space-y-5'} pb-2`}>
              <section aria-labelledby={isQuickExpense ? undefined : 'euer-entry-data-title'}>
                {!isQuickExpense && <h3 id="euer-entry-data-title" className="mb-3 text-base font-semibold text-gray-900">Buchungsdaten</h3>}
                <div className="grid gap-4 sm:grid-cols-2">
                  {!isQuickExpense && <label className="text-base font-medium text-gray-700">Art<select disabled={dialogEntry?.sourceType === 'invoice_payment'} value={draft.entryType} onChange={event => { const entryType = event.target.value as EuerEntryType; setDraft(current => ({ ...current, entryType, category: entryType === 'income' ? 'other_income' : current.category === 'other_income' ? 'office' : current.category })); }} className="form-input mt-1 w-full"><option value="expense">Ausgabe</option><option value="income">Einnahme</option></select></label>}
                  <label className="text-base font-medium text-gray-700">
                    {quickExpenseDates ? `Zahlungsdatum · ${quickExpenseDates.label}` : draft.sourceType === 'invoice_payment' ? 'Zahlungsdatum' : 'Datum'}
                    <input
                      required
                      type="date"
                      min={quickExpenseDates?.firstDay}
                      max={quickExpenseDates?.lastDay}
                      value={draft.entryDate}
                      onChange={event => setDraft(current => ({ ...current, entryDate: event.target.value }))}
                      className="form-input mt-1 w-full"
                    />
                  </label>
                  <label className="text-base font-medium text-gray-700 sm:col-span-2">Beschreibung<input required value={draft.description} onChange={event => setDraft(current => ({ ...current, description: event.target.value, category: current.entryType === 'expense' && (current.category === 'office' || current.category === 'other_expense') ? suggestCategory(event.target.value) : current.category }))} className="form-input mt-1 w-full" placeholder="z. B. Büromaterial" /></label>
                  <label className="text-base font-medium text-gray-700">Kategorie<select value={draft.category} onChange={event => setDraft(current => ({ ...current, category: event.target.value as EuerEntryCategory }))} className="form-input mt-1 w-full">{(draft.entryType === 'income' ? [draft.sourceType === 'invoice_payment' ? 'operating_income' : 'other_income'] : expenseCategories).map(category => <option key={category} value={category}>{categoryLabels[category as EuerEntryCategory]}</option>)}</select></label>
                  {draft.entryType === 'expense' && draft.sourceType !== 'invoice_payment' && draft.sourceType !== 'correction' && receiptOptions.length > 0 && (
                    <label className="text-base font-medium text-gray-700 md:col-span-2">Beleg (optional)<select value={draft.sourceType === 'receipt' ? draft.sourceId : ''} onChange={event => {
                      const receipt = receiptOptions.find(item => item.id === event.target.value);
                      setDraft(current => receipt ? applyReceiptToDraft(current, receipt, receiptPaidAmount(receipt) > 0 ? receiptOpenAmount(receipt) : null) : { ...current, sourceType: 'manual', sourceId: '' });
                    }} className="form-input mt-1 w-full"><option value="">Ohne Beleg</option>{receiptOptions.map(receipt => <option key={receipt.id} value={receipt.id}>{receiptLabels.get(receipt.id)}{isReceiptPartiallyPaid(receipt) && receipt.id !== draft.sourceId ? ` · offen ${formatAmount(receiptOpenAmount(receipt) ?? 0)}` : ''}</option>)}</select>
                    {(() => {
                      // Teilzahlungen: Beleg, bereits von anderen Buchungen bezahlt, diese Buchung und der Rest danach.
                      const selected = draft.sourceType === 'receipt' ? receiptOptions.find(item => item.id === draft.sourceId) : undefined;
                      const gross = selected ? receiptGrossAmount(selected) : null;
                      if (!selected || gross === null) return null;
                      const paidByOthers = Math.max(0, receiptPaidAmount(selected) - ownReceiptPayment(selected));
                      const thisAmount = Number(String(draft.amount).replace(',', '.')) || 0;
                      if (paidByOthers <= 0 && thisAmount >= gross - 0.005) return null;
                      const rest = Math.round((gross - paidByOthers - thisAmount) * 100) / 100;
                      return <span className={`mt-1 block text-sm font-normal ${rest < -0.005 ? 'text-rose-700' : 'text-gray-600'}`}>
                        Beleg {formatAmount(gross)}{paidByOthers > 0 ? ` · schon bezahlt ${formatAmount(paidByOthers)}` : ''} · diese Buchung {formatAmount(thisAmount)} · {rest < -0.005 ? `${formatAmount(-rest)} zu viel` : rest > 0.005 ? `danach offen ${formatAmount(rest)}` : 'danach vollständig bezahlt'}
                      </span>;
                    })()}</label>
                  )}
                  {draft.entryType === 'income' && draft.sourceType === 'manual' && <label className="text-base font-medium text-gray-700 sm:col-span-2">{terminology.entity.singular} (optional)<select value={draft.customerId} onChange={event => setDraft(current => ({ ...current, customerId: event.target.value }))} className="form-input mt-1 w-full"><option value="">Ohne Zuordnung</option>{customers.filter(customer => customer.isActive !== false || customer.id === draft.customerId).map(customer => <option key={customer.id} value={customer.id}>{customer.name}</option>)}</select></label>}
                  {draft.entryType === 'income' && (draft.sourceType === 'manual' || draft.sourceType === 'invoice_payment') && <label className="text-base font-medium text-gray-700 sm:col-span-2">Einnahmequelle (optional)<select value={draft.incomeSourceId} onChange={event => setDraft(current => ({ ...current, incomeSourceId: event.target.value }))} className="form-input mt-1 w-full"><option value="">Ohne Einnahmequelle</option>{incomeSources.map(source => <option key={source.id} value={source.id}>{source.name}</option>)}</select>{incomeSources.length === 0 && <span className="mt-1 block text-xs text-gray-500">Einnahmequellen legen Sie unter Einstellungen → Steuern &amp; Abgaben an.</span>}</label>}
                  {!isQuickExpense && <label className="text-base font-medium text-gray-700">Buchungsart<select disabled={dialogEntry?.sourceType === 'invoice_payment'} value={draft.sourceType} onChange={event => { const sourceType = event.target.value as EuerEntrySourceType; setDraft(current => ({ ...current, sourceType, sourceId: sourceType === 'invoice_payment' ? current.sourceId : '', entryType: sourceType === 'invoice_payment' ? 'income' : current.entryType, category: sourceType === 'invoice_payment' ? 'operating_income' : current.category === 'operating_income' ? 'other_income' : current.category })); }} className="form-input mt-1 w-full"><option value="manual">Manuelle Buchung</option><option value="invoice_payment">Zahlung zu einer Rechnung</option><option value="correction">Korrektur / Gegenbuchung</option>{draft.sourceType === 'receipt' && <option value="receipt">Mit Beleg verknüpft</option>}</select></label>}
                </div>
              </section>

              {draft.sourceType === 'invoice_payment' && <section className="border-t border-gray-200 pt-5" aria-labelledby="euer-entry-source-title">
                <div className="mb-3"><h3 id="euer-entry-source-title" className="text-base font-semibold text-gray-900">Zuordnung</h3></div>
                <label className="text-base font-medium text-gray-700">Rechnung<select required disabled={dialogEntry?.sourceType === 'invoice_payment'} value={draft.sourceId} onChange={event => { const sourceId = event.target.value; const invoice = invoiceOptions.find(item => item.id === sourceId); const currentPaymentAmount = dialogEntry?.sourceType === 'invoice_payment' && dialogEntry.sourceId === sourceId ? Number(dialogEntry.amount || 0) : 0; const availableAmount = invoice ? getRemainingAmount(invoice) + currentPaymentAmount : 0; setDraft(current => ({ ...current, sourceId, amount: invoice ? String(availableAmount) : '', entryDate: invoice?.status === 'paid' && getRemainingAmount(invoice) > 0.005 ? '' : current.entryDate, description: invoice ? `Zahlung Rechnung ${invoice.invoiceNumber}` : current.description, incomeSourceId: current.incomeSourceId || (invoice ? incomeSourceForInvoice(invoice) : ''), taxRate: invoice && Number(invoice.subtotal) > 0 ? String(Number(((Number(invoice.taxAmount || 0) / Number(invoice.subtotal)) * 100).toFixed(2))) : current.taxRate })); }} className="form-input mt-1 w-full"><option value="">Rechnung auswählen</option>{invoiceOptions.filter(invoice => invoice.status !== 'draft' && (getRemainingAmount(invoice) > 0.01 || invoice.id === draft.sourceId)).map(invoice => <option key={invoice.id} value={invoice.id}>{invoice.invoiceNumber} · {invoice.customerName} · {invoice.status === 'paid' && getRemainingAmount(invoice) > 0.005 ? 'noch zu erfassen' : 'offen'} {formatAmount(getRemainingAmount(invoice))}</option>)}</select></label>
              </section>}

              <section className={isQuickExpense ? '' : 'border-t border-gray-200 pt-5'} aria-labelledby={isQuickExpense ? undefined : 'euer-entry-amount-title'}>
                {!isQuickExpense && <h3 id="euer-entry-amount-title" className="mb-3 text-base font-semibold text-gray-900">Betrag</h3>}
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="text-base font-medium text-gray-700">{draft.vatFields.vatTreatment === 'reverse_charge_eu' || draft.vatFields.vatTreatment === 'reverse_charge_domestic' ? 'Betrag (Netto)' : 'Betrag (Brutto)'}<span className="relative mt-1 block"><LocalizedNumberInput disabled={dialogEntry?.sourceType === 'invoice_payment'} minimumFractionDigits={2} required min="0" step="0.01" placeholder="0,00" value={draft.amount} locale={locale} numberFormat={company?.numberFormat} onValueChange={value => setDraft(current => ({ ...current, amount: value === '' ? '' : String(value) }))} className="form-input w-full pr-10" /><span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-gray-500">€</span></span></label>
                  <label className="text-base font-medium text-gray-700">MwSt.-Satz in %<LocalizedNumberInput required min="0" max="100" step="0.01" value={draft.taxRate} locale={locale} numberFormat={company?.numberFormat} onValueChange={value => setDraft(current => ({ ...current, taxRate: value === '' ? '' : String(value) }))} className="form-input mt-1 w-full" /></label>
                </div>
              </section>

              {dialogEntry?.sourceType === 'invoice_payment' && <p className="text-sm text-gray-600">Bitte die Steueraufteilung mit der Rechnung abgleichen. Zahlungen zu Rechnungen mit mehreren Steuersätzen lassen sich hier nicht vollständig aufteilen.</p>}
              {(draft.sourceType !== 'invoice_payment' || dialogEntry?.sourceType === 'invoice_payment') && <VatFieldsEditor flat={isQuickExpense} entryType={draft.entryType} amount={draft.amount} taxRate={draft.taxRate} entryDate={draft.entryDate} value={draft.vatFields} locale={locale} dateFormat={company?.dateFormat} numberFormat={company?.numberFormat} isSmallBusiness={company?.isSmallBusiness} onChange={vatFields => setDraft(current => ({ ...current, vatFields }))} onTaxRateChange={value => setDraft(current => ({ ...current, taxRate: String(value) }))} onAmountChange={value => setDraft(current => ({ ...current, amount: String(value) }))} suggestionLabel={dialogEntry && dialogEntry.sourceType !== 'invoice_payment' && !dialogEntry.vatTreatment && Number(dialogEntry.taxRate) > 0 ? `Vorschlag aus Steuersatz ${dialogEntry.taxRate} %` : undefined} onAcceptSuggestion={dialogEntry && dialogEntry.sourceType !== 'invoice_payment' ? () => { const proposal = suggestVatFromLegacy(dialogEntry); if (proposal) setDraft(current => ({ ...current, vatFields: proposal })); } : undefined} />}

              <section className={isQuickExpense ? '' : 'border-t border-gray-200 pt-5'} aria-labelledby={isQuickExpense ? undefined : 'euer-entry-notes-title'}>
                {!isQuickExpense && <h3 id="euer-entry-notes-title" className="mb-3 text-base font-semibold text-gray-900">Notizen</h3>}
                <label className="text-base font-medium text-gray-700">Notiz / Beleghinweis<textarea value={draft.notes} onChange={event => setDraft(current => ({ ...current, notes: event.target.value }))} className="form-input mt-1 w-full" rows={3} placeholder="Optional: Belegnummer oder kurze Erläuterung" /></label>
                {draft.sourceType === 'correction' && <label className="mt-4 block text-base font-medium text-gray-700">Korrekturgrund<textarea required value={draft.correctionReason} onChange={event => setDraft(current => ({ ...current, correctionReason: event.target.value }))} className="form-input mt-1 w-full" rows={2} placeholder="Warum wird dieser Geschäftsvorfall korrigiert?" /></label>}
              </section>
            </div>
      </DialogShell>
    )}

    <DocumentPreview
      isOpen={documentPreview.isOpen}
      onClose={() => setDocumentPreview({ isOpen: false, documents: [] })}
      documents={documentPreview.documents}
      initialIndex={0}
    />

    {historyEntry && <DialogShell
      titleId="euer-history-dialog-title"
      title="Änderungsverlauf"
      description={historyEntry.description}
      icon={History}
      size="lg"
      fitContent
      onClose={() => { historyRequestVersion.current += 1; setHistoryEntry(null); }}
    >
      {historyLoading ? <div className="py-10 text-center text-sm text-gray-500">Historie wird geladen …</div> : historyError ? <p role="alert" className="py-6 text-sm text-red-700">{historyError}</p> : history.length === 0 ? <div className="py-10 text-center text-sm text-gray-500">Noch keine Historieneinträge vorhanden.</div> : <div className="space-y-3">{history.map(item => {
        const changes = getEuerHistoryChanges(item, {
          amount: formatAmount,
          date: value => formatDate(value, locale, company?.dateFormat),
          number: value => new Intl.NumberFormat(locale).format(value),
          categories: categoryLabels,
          customers: customerNames,
          sources: new Map([...invoiceOptions.map(invoice => [invoice.id, invoice.invoiceNumber] as const), ...entries.map(entry => [entry.id, entry.description] as const)]),
        });
        const changedAt = new Date(item.changedAt);
        return <article key={item.id} className="rounded-lg border border-gray-200 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2 font-medium text-gray-900"><CheckCircle2 className="h-4 w-4 text-primary-custom" />{item.action === 'created' ? 'Erstellt' : item.action === 'updated' ? 'Geändert' : 'Storniert'}</span>
            <span className="text-xs text-gray-500">{formatDate(item.changedAt, locale, company?.dateFormat)} · {Number.isNaN(changedAt.getTime()) ? '—' : changedAt.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}</span>
          </div>
          {item.reason && <p className="mt-2 text-sm text-gray-700">Grund: {item.reason}</p>}
          {changes.length > 0 ? <dl className="mt-3 space-y-3">{changes.map(change => <div key={change.key} className="text-sm">
            <dt className="font-medium text-gray-700">{change.label}</dt>
            <dd className="mt-1 grid gap-1 break-words text-gray-600 sm:grid-cols-2 sm:gap-4">
              {item.action !== 'created' && <span><span className="text-xs text-gray-500">Vorher: </span>{change.before}</span>}
              <span><span className="text-xs text-gray-500">{item.action === 'created' ? 'Erfasst: ' : 'Nachher: '}</span>{change.after}</span>
            </dd>
          </div>)}</dl> : <p className="mt-3 text-sm text-gray-500">Keine fachlichen Feldänderungen.</p>}
          {(item.oldData || item.newData) && <details className="mt-3"><summary className="cursor-pointer text-xs font-medium text-gray-500">Technische Werte anzeigen</summary><pre className="mt-2 max-h-40 overflow-auto rounded bg-gray-50 p-2 text-xs text-gray-600">{JSON.stringify({ vorher: item.oldData, nachher: item.newData }, null, 2)}</pre></details>}
        </article>;
      })}</div>}
    </DialogShell>}
    {expenseTemplateEntry && <RecurringExpenseDialog
      key={expenseTemplateEntry.id}
      scope="business"
      initialValues={{ name: expenseTemplateEntry.description, counterparty: '', category: expenseTemplateEntry.category, amountGross: Number(expenseTemplateEntry.amount), taxRate: expenseTemplateEntry.taxRate, interval: 'monthly', intervalCount: 1, intervalUnit: 'months', startDate: todayLocal(), endDate: null, noticePeriodDays: 0, cancelledOn: null, status: 'active', pauses: [], priceChanges: [], automaticBooking: false, scope: 'business', levyKind: null, linkedReceiptId: null, notes: `Als Vorlage aus der EÜR-Buchung vom ${expenseTemplateEntry.entryDate} erstellt.` }}
      onClose={() => setExpenseTemplateEntry(null)}
      onSave={async (payload: RecurringExpensePayload) => {
        const targetWorkspace = workspace?.id ?? null;
        await financeApi.saveExpense(payload);
        if (templateWorkspace.current !== targetWorkspace) return;
        setExpenseTemplateEntry(null);
        setNotice('Fixkostenvorlage wurde aus der EÜR-Buchung erstellt. Die bestehende EÜR-Ausgabe blieb unverändert.');
      }}
    />}
    </div>
  </div>;
}
