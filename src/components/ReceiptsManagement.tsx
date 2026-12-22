import { type ForwardedRef, forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { AlertCircle, AlertTriangle, ArrowRight, Calculator, CheckCircle2, ChevronDown, ChevronRight, CheckCheck, FileCheck2, FilePlus2, FileScan, FileUp, Link2, Loader2, Pencil, Receipt as ReceiptIcon, RefreshCw, Repeat, Save, Trash2, Upload, X } from 'lucide-react';
import { useCompany } from '../context/CompanyContext';
import { useAuth } from '../context/AuthContext';
import { useCustomers } from '../context/CustomerContext';
import { useInvoices } from '../context/InvoiceContext';
import { apiService } from '../services/api';
import type { EuerEntryCategory, EuerEntryPayload, EuerVatFields, IncomingEInvoice, Receipt, ReceiptExtractedData } from '../types';
import { formatFileSize } from '../utils/fileUtils';
import { formatCurrency, formatDate, getNumberLocale, parseLocalizedNumber } from '../utils/formatters';
import { isReceiptPartiallyPaid, receiptPaymentSummary } from '../utils/receiptPayments';
import { RECEIPT_UPLOAD_ACCEPT, uploadReceiptFiles } from '../utils/receiptUpload';
import { getReceiptDownscalePreference, setReceiptDownscalePreference } from '../utils/receiptImage';
import { SwitchTrack } from './ToggleSwitch';
import { ChoiceCards } from './ChoiceCards';
import { DialogShell } from './DialogShell';
import { BulkSelectionHeader } from './BulkSelectionHeader';
import { ImportWizard } from './ImportWizard';
import { PageHeader } from './PageHeader';
import { useFeedback } from '../context/FeedbackContext';
import { ReceiptBillingDialog } from './ReceiptBillingDialog';
import { splitGrossAmount, validateVatAmounts } from '../utils/vatEntryForm';
import { useDirtyCloseGuard } from '../hooks/useDirtyCloseGuard';
import { TableSkeleton } from './TableSkeleton';
import { trackTelemetry } from '../services/telemetry';
import { isReceiptCurrencyCode, normalizeReceiptCurrency } from '../utils/receiptCurrency';
import { RecurringExpenseDialog } from './RecurringExpenseDialog';
import { financeApi } from '../services/financeApi';
import { EmptyState } from './EmptyState';
import type { RecurringExpense, RecurringExpensePayload } from '../types/finance';
import { SortableTableHeader } from './SortableTableHeader';
import { sortByTableState, type SortState } from '../utils/tableSort';
import {
  checkReceiptData,
  issueSeverityByField,
  receiptReviewState,
  receiptReviewStateLabels,
  type ReceiptCheckField,
  receiptReviewStateTones,
  type ReceiptReviewState,
} from '../utils/receiptPlausibility';
import { type AmountField, suggestMissingAmounts } from '../utils/receiptAmounts';
import { StatusBadge, type StatusBadgeTone } from './StatusBadge';

// Auf den Belegseiten werden ausschließlich Ausgaben importiert.
const EXPENSE_IMPORT_CONSTANTS = { entryType: 'expense' };

interface ReceiptsManagementProps {
  onNavigate?: (page: string, filter?: string, searchTerm?: string, invoiceId?: string) => void;
  searchQuery?: string;
  embedded?: boolean;
  /** Beleg, der nach dem Laden direkt zur Prüfung geöffnet wird (aus der Übersicht „Alle“). */
  focusReceiptId?: string | null;
  /** Eingegangene E-Rechnungen, die gemeinsam mit den Belegen in einer Liste stehen. */
  eInvoices?: IncomingEInvoice[];
  /** Öffnet eine E-Rechnung in ihrer eigenen Ansicht. */
  onOpenEInvoice?: (id: string) => void;
  /** XML-Dateien aus Auswahl oder Drag and Drop; die Prüfung übernimmt die Belegseite. */
  onEInvoiceFiles?: (files: File[]) => void | Promise<void>;
  /** Meldet die Zahl der Belege, damit der Reiter sie anzeigen kann. */
  onCountChange?: (count: number) => void;
}

export interface ReceiptsManagementHandle {
  openUpload: () => void;
  /** Lädt Dateien hoch, die per Drag and Drop abgelegt wurden. */
  uploadFiles: (files: File[]) => Promise<void>;
}

/** Kategorien für Belege; Reihenfolge und Bezeichnungen wie in der Einzelbearbeitung. */
const RECEIPT_CATEGORY_OPTIONS: ReadonlyArray<readonly [string, string]> = [
  ['materials', 'Material und Waren'], ['office', 'Bürobedarf'], ['software', 'Software, Hosting und Lizenzen'],
  ['telecommunications', 'Telefon und Internet'], ['travel', 'Reisekosten'], ['vehicle', 'Fahrzeugkosten'],
  ['marketing', 'Werbung und Marketing'], ['professional_services', 'Fremdleistungen'], ['insurance', 'Versicherungen'],
  ['bank_fees', 'Bankgebühren'], ['rent', 'Miete und Raumkosten'], ['memberships', 'Kammern und Verbände'],
  ['other_expense', 'Sonstige Betriebsausgaben'],
];

/** Zulässige Dateien und Art der Erkennung; erscheint beim Hochladen. */
const UPLOAD_HINT = 'PDF, JPG, PNG, WEBP bis 25 MB oder XML bis 10 MB. ZUGFeRD-PDFs laden Sie unter „E-Rechnungen“ hoch. Die Erkennung läuft lokal.';

type EditableReceiptField = 'vendorName' | 'documentDate' | 'documentNumber' | 'netAmount' | 'taxAmount' | 'grossAmount' | 'taxRate' | 'currency' | 'suggestedCategory';

// Dateigrößen mit deutschem Dezimalkomma, z. B. 141,6 KB.
const formatSizeDe = (bytes: number) => formatFileSize(bytes).replace('.', ',');
interface EuerDraft { receipt: Receipt; entryDate: string; amount: string; taxRate: string; vatFields: EuerVatFields }

const currencyMarks: Record<string, string> = { EUR: '€', USD: '$', GBP: '£', JPY: '¥', CAD: 'C$', CHF: 'Fr.', PLN: 'zł', CZK: 'Kč', DKK: 'kr', NOK: 'kr', SEK: 'kr' };
const currencySymbolFor = (code?: string) => { const c = normalizeReceiptCurrency(code); return currencyMarks[c] || c; };
const reviewCurrencyOptions = ['EUR', 'USD', 'CHF', 'GBP', 'CAD', 'JPY', 'PLN', 'DKK', 'NOK', 'SEK', 'CZK'];

/**
 * Bestätigt heißt: Der Beleg ist als EÜR-Ausgabe übernommen (E-Rechnungen: strukturell geprüft).
 * Unbestätigt sind alle übrigen, auch plausible Belege, die noch auf die Übernahme warten.
 */
type ReceiptStatusFilter = 'all' | 'check' | 'open' | 'confirmed';

const reviewStateOrder: Record<ReceiptReviewState, number> = { failed: 0, check: 1, processing: 2, ready: 3, linked: 4 };

interface ListRow {
  key: string;
  kind: 'receipt' | 'einvoice';
  id: string;
  vendor?: string;
  subtitle: string;
  date?: string;
  number?: string;
  net?: number;
  tax?: number;
  gross?: number;
  rate?: number;
  currency?: string;
  statusLabel: string;
  statusTone: StatusBadgeTone;
  statusOrder: number;
  confirmed: boolean;
  needsCheck: boolean;
  receipt?: Receipt;
  invoice?: IncomingEInvoice;
}

function matchesStatusFilter(row: Pick<ListRow, 'confirmed' | 'needsCheck'>, filter: ReceiptStatusFilter) {
  if (filter === 'all') return true;
  if (filter === 'check') return row.needsCheck;
  return filter === 'confirmed' ? row.confirmed : !row.confirmed;
}

/** Dateien der Auswahl bzw. Ablage: XML geht an die E-Rechnungsprüfung, alles andere an die Belegerkennung. */
function splitUploadFiles(files: File[]) {
  const isXml = (file: File) => file.name.toLowerCase().endsWith('.xml');
  return { xml: files.filter(isXml), documents: files.filter(file => !isXml(file)) };
}

function localToday() {
  const today = new Date();
  return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
}

function inputValue(value: string | number | undefined) {
  return value === undefined ? '' : String(value);
}

function comparableValue(value: unknown) {
  return value === undefined || value === null ? '' : String(value).trim();
}

function normalizeOptionalNumber(value: string, locale: string, numberFormat?: 'european' | 'american', fractionDigits?: number) {
  if (!value.trim()) return undefined;
  const parsed = parseLocalizedNumber(value, locale, numberFormat);
  if (!Number.isFinite(parsed)) return undefined;
  if (fractionDigits === undefined) return parsed;
  const factor = 10 ** fractionDigits;
  return Math.round(parsed * factor) / factor;
}

/**
 * Erkannte Beträge kommen als Zahl mit allen Nachkommastellen der Rechnung
 * (z. B. 41.17647058823529). Angezeigt werden sie im Landesformat mit Cent;
 * vom Nutzer getippte Werte bleiben unverändert stehen.
 */
function amountInputValue(value: string | number | undefined, locale: string, numberFormat?: 'european' | 'american') {
  if (typeof value !== 'number') return inputValue(value);
  if (!Number.isFinite(value)) return '';
  return new Intl.NumberFormat(getNumberLocale(locale, numberFormat), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    useGrouping: false,
  }).format(value);
}

export const ReceiptsManagement = forwardRef(function ReceiptsManagement(
  { onNavigate, searchQuery = '', embedded = false, focusReceiptId = null, eInvoices = [], onOpenEInvoice, onEInvoiceFiles, onCountChange }: ReceiptsManagementProps,
  ref: ForwardedRef<ReceiptsManagementHandle>,
) {
  const { confirm } = useFeedback();
  const { company } = useCompany();
  const { workspace, can } = useAuth();
  const workspaceId = workspace?.id ?? null;
  const canWrite = can('data.write');
  const { customers } = useCustomers();
  const { setInvoices } = useInvoices();
  const receiptLabel = company.receiptLabel?.trim() || 'Belege';
  const locale = company.locale || 'de-DE';
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [selectedReceipt, setSelectedReceipt] = useState<Receipt | null>(null);
  // Verwendung des Belegs, gewählt oben im Prüfdialog; bestimmt die Hauptaktion unten.
  const [reviewAction, setReviewAction] = useState<'euer' | 'recurring' | 'billing'>('euer');
  const [reviewData, setReviewData] = useState<ReceiptExtractedData>({});
  const [originalReviewData, setOriginalReviewData] = useState<ReceiptExtractedData>({});
  const [ocrReviewData, setOcrReviewData] = useState<ReceiptExtractedData>({});
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [savingReview, setSavingReview] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [billingReceipt, setBillingReceipt] = useState<Receipt | null>(null);
  // Zahlungsdatum und Vorsteuerabzug für die EÜR-Ausgabe; werden im Prüfdialog unter „Verwendung“ gewählt.
  const [euerPaidOn, setEuerPaidOn] = useState('');
  const [statusHintOpen, setStatusHintOpen] = useState(false);
  // Zahlungsdatum ist optional und erscheint erst, wenn der Haken bei den Belegdaten gesetzt ist.
  const [paidOnEnabled, setPaidOnEnabled] = useState(false);
  const [downscaleImages, setDownscaleImages] = useState(getReceiptDownscalePreference);
  const [euerDeductible, setEuerDeductible] = useState(true);
  const [recurringReceipt, setRecurringReceipt] = useState<Receipt | null>(null);
  const [statusFilter, setStatusFilter] = useState<ReceiptStatusFilter>('open');
  // Auswahl für Sammelaktionen (Schlüssel der Listenzeilen).
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [bulkCategorySaving, setBulkCategorySaving] = useState(false);
  const [sortState, setSortState] = useState<SortState>({ key: 'date', direction: 'desc' });
  const today = useMemo(localToday, []);
  const activeWorkspace = useRef(workspaceId);
  const receiptRequestVersion = useRef(0);
  activeWorkspace.current = workspaceId;
  const fileInputRef = useRef<HTMLInputElement>(null);

  const openUpload = useCallback(() => fileInputRef.current?.click(), []);
  const processFilesRef = useRef<(files: File[]) => Promise<void>>(async () => undefined);
  useImperativeHandle(ref, () => ({ openUpload, uploadFiles: files => processFilesRef.current(files) }), [openUpload]);

  const loadReceipts = useCallback(async () => {
    const request = ++receiptRequestVersion.current;
    const targetWorkspace = workspaceId;
    setLoading(true);
    setError('');
    try {
      const loaded = await apiService.getReceipts();
      if (receiptRequestVersion.current === request && activeWorkspace.current === targetWorkspace) setReceipts(loaded);
    } catch (loadError) {
      if (receiptRequestVersion.current === request && activeWorkspace.current === targetWorkspace) setError(loadError instanceof Error ? loadError.message : `${receiptLabel} konnten nicht geladen werden.`);
    } finally {
      if (receiptRequestVersion.current === request && activeWorkspace.current === targetWorkspace) setLoading(false);
    }
  }, [receiptLabel, workspaceId]);

  useEffect(() => {
    receiptRequestVersion.current += 1; setReceipts([]); setSelectedReceipt(null); setReviewData({}); setOriginalReviewData({}); setOcrReviewData({});
    setRecurringReceipt(null); setBillingReceipt(null); setSelectedKeys([]); setIsImportOpen(false); setBusyId(null); setSavingReview(false); setError(''); setNotice(''); setLoading(true);
    void loadReceipts();
    return () => { receiptRequestVersion.current += 1; };
  }, [workspaceId, loadReceipts]);

  const reviewStates = useMemo(
    () => new Map(receipts.map(receipt => [receipt.id, receiptReviewState(receipt, today)])),
    [receipts, today],
  );
  const stateOf = useCallback((receipt: Receipt) => reviewStates.get(receipt.id) ?? receiptReviewState(receipt, today), [reviewStates, today]);

  useEffect(() => {
    if (!loading) onCountChange?.(receipts.length);
  }, [loading, onCountChange, receipts.length]);

  // Belege und E-Rechnungen stehen in einer gemeinsamen Liste.
  const rows = useMemo<ListRow[]>(() => [
    ...receipts.map((receipt): ListRow => {
      const data = receipt.extractedData || {};
      const state = stateOf(receipt);
      const partial = isReceiptPartiallyPaid(receipt);
      return {
        key: `receipt-${receipt.id}`,
        kind: 'receipt',
        id: receipt.id,
        vendor: data.vendorName,
        subtitle: `${receipt.name}${receipt.size > 0 ? ` · ${formatSizeDe(receipt.size)}` : ''}`,
        date: data.documentDate,
        number: data.documentNumber,
        net: data.netAmount,
        tax: data.taxAmount,
        gross: data.grossAmount,
        rate: data.taxRate,
        currency: data.currency,
        // Angezahlte Belege (Ratenzahlung) sind erst mit der letzten Zahlung vollständig in der EÜR.
        statusLabel: state === 'linked' && partial ? 'Teilweise in EÜR' : receiptReviewStateLabels[state],
        statusTone: state === 'linked' && partial ? 'amber' : receiptReviewStateTones[state],
        statusOrder: reviewStateOrder[state],
        confirmed: state === 'linked' && !partial,
        needsCheck: state === 'check' || state === 'failed',
        receipt,
      };
    }),
    ...eInvoices.map((invoice): ListRow => {
      const validated = invoice.validationStatus === 'validated';
      return {
        key: `einvoice-${invoice.id}`,
        kind: 'einvoice',
        id: invoice.id,
        vendor: invoice.supplierName,
        subtitle: `E-Rechnung · ${invoice.format} · ${invoice.filename}`,
        date: invoice.issueDate || invoice.receivedAt,
        number: invoice.invoiceNumber,
        gross: invoice.grossAmount,
        currency: invoice.currency,
        statusLabel: validated ? 'Geprüft' : 'Prüfung fehlgeschlagen',
        statusTone: validated ? 'emerald' : 'rose',
        statusOrder: validated ? reviewStateOrder.ready : reviewStateOrder.failed,
        confirmed: validated,
        needsCheck: !validated,
        invoice,
      };
    }),
  ], [eInvoices, receipts, stateOf]);

  const filteredRows = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase(locale);
    const searched = !query ? rows : rows.filter(row => [
      row.vendor,
      row.subtitle,
      row.number,
      row.date,
      row.receipt?.extractedData?.suggestedCategory,
      row.statusLabel,
    ].some(value => value?.toLocaleLowerCase(locale).includes(query)));
    const filtered = searched.filter(row => matchesStatusFilter(row, statusFilter));
    return sortByTableState(filtered, sortState, (row, key) => {
      switch (key) {
        case 'vendor': return row.vendor || row.subtitle;
        case 'number': return row.number;
        case 'net': return row.net;
        case 'tax': return row.tax;
        case 'gross': return row.gross;
        case 'rate': return row.rate;
        case 'status': return row.statusOrder;
        default: return row.date || row.receipt?.createdAt || row.invoice?.receivedAt;
      }
    }, locale, (left, right) => String(right.receipt?.createdAt || right.invoice?.receivedAt || '').localeCompare(String(left.receipt?.createdAt || left.invoice?.receivedAt || '')));
  }, [locale, rows, searchQuery, sortState, statusFilter]);

  const handleSort = (key: string) => setSortState(current => ({
    key,
    direction: current.key === key ? (current.direction === 'asc' ? 'desc' : 'asc') : (['vendor', 'number'].includes(key) ? 'asc' : 'desc'),
  }));

  const updateReceiptInState = (updated: Receipt) => {
    setReceipts(current => current.map(receipt => receipt.id === updated.id ? updated : receipt));
    setSelectedReceipt(current => current?.id === updated.id ? updated : current);
  };

  const processFiles = async (files: File[]) => {
    if (!files.length) return;
    const { xml, documents } = splitUploadFiles(files);
    setUploading(true);
    setError('');
    setNotice('');
    try {
      if (xml.length) await onEInvoiceFiles?.(xml);
      if (documents.length) {
        const result = await uploadReceiptFiles(documents);
        if (result.created.length) {
          trackTelemetry('ocr_used', { count: result.created.length });
          setReceipts(current => [...result.created.slice().reverse(), ...current]);
          setNotice(`${result.created.length === 1 ? 'Beleg' : `${result.created.length} ${receiptLabel}`} hochgeladen und lokal verarbeitet. Bitte die Vorschläge prüfen.`);
        }
        if (result.errors.length) setError(result.errors.join(' '));
      }
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : 'Der Beleg konnte nicht hochgeladen werden.');
    } finally {
      setUploading(false);
    }
  };
  processFilesRef.current = processFiles;

  const handleUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    await processFiles(files);
  };

  // Betragsfelder, die der Nutzer in dieser Prüfansicht selbst gesetzt hat. Sie bleiben beim Ableiten unberührt.
  const touchedAmountFields = useRef<Set<AmountField>>(new Set());
  const isAmountField = (field: EditableReceiptField): field is AmountField => field === 'netAmount' || field === 'taxAmount' || field === 'grossAmount' || field === 'taxRate';
  const updateReviewField = (field: EditableReceiptField, value: string) => {
    const next = { ...reviewData, [field]: value };
    if (!isAmountField(field)) { setReviewData(next); return; }
    touchedAmountFields.current.add(field);
    const normalized = normalizeReviewData(next);
    // Ein geleertes oder unlesbares Feld löst keinen Vorschlag aus, sonst füllt es sich beim Tippen sofort wieder.
    if (normalized[field] === undefined) { setReviewData(next); return; }
    const { netAmount, taxAmount, grossAmount, taxRate } = normalized;
    const suggestion = suggestMissingAmounts({ netAmount, taxAmount, grossAmount, taxRate }, [...touchedAmountFields.current]);
    setReviewData({ ...next, ...suggestion });
  };

  const normalizeReviewData = (data: ReceiptExtractedData = reviewData): ReceiptExtractedData => ({
    vendorName: data.vendorName?.trim() || undefined,
    documentDate: data.documentDate?.trim() || undefined,
    documentNumber: data.documentNumber?.trim() || undefined,
    netAmount: normalizeOptionalNumber(amountInputValue(data.netAmount, locale, company.numberFormat), locale, company.numberFormat, 2),
    taxAmount: normalizeOptionalNumber(amountInputValue(data.taxAmount, locale, company.numberFormat), locale, company.numberFormat, 2),
    grossAmount: normalizeOptionalNumber(amountInputValue(data.grossAmount, locale, company.numberFormat), locale, company.numberFormat, 2),
    taxRate: normalizeOptionalNumber(inputValue(data.taxRate), locale, company.numberFormat),
    currency: normalizeReceiptCurrency(data.currency),
    suggestedCategory: data.suggestedCategory,
  });

  const isReviewFieldChanged = (field: EditableReceiptField) => {
    const normalizedReviewData = normalizeReviewData(reviewData);
    const normalizedOcrReviewData = normalizeReviewData(ocrReviewData);
    return comparableValue(normalizedReviewData[field]) !== comparableValue(normalizedOcrReviewData[field]);
  };
  const normalizedReview = selectedReceipt ? normalizeReviewData(reviewData) : {};
  const reviewIssues = selectedReceipt ? checkReceiptData(normalizedReview, today) : [];
  // Einheit in den Betragsfeldern: Symbol der Währung, die am Brutto gewählt wird.
  const reviewCurrencySymbol = currencySymbolFor(reviewData.currency);
  const euerSaveLabel = selectedReceipt?.linkedEuerEntryId ? 'Speichern' : euerPaidOn ? 'Als EÜR-Ausgabe übernehmen' : 'Speichern';
  const expectedTax = reviewIssues.find(issue => issue.expected?.field === 'taxAmount')?.expected?.value;
  const reviewFieldSeverity = issueSeverityByField(reviewIssues);
  const severityOf = (field: EditableReceiptField) => reviewFieldSeverity[field as ReceiptCheckField];
  const fieldClassName = (field: EditableReceiptField) => {
    const severity = severityOf(field);
    // Farben für Fehler/Warnung kommen über `data-check` aus index.css (themefest).
    const tone = severity
      ? (severity === 'error' ? 'focus:ring-rose-300/40' : 'focus:ring-amber-300/40')
      : '';
    return `form-input form-input-compact mt-1 w-full ${tone}`.trim();
  };
  const fieldAria = (field: EditableReceiptField) => (severityOf(field) === 'error'
    ? { 'aria-invalid': true as const, 'aria-describedby': 'receipt-check-summary', 'data-check': 'error' }
    : severityOf(field) ? { 'aria-describedby': 'receipt-check-summary', 'data-check': 'warning' } : {});
  const changedTag = (field: EditableReceiptField) => (isReviewFieldChanged(field)
    ? <span className="ml-2 rounded bg-primary-light-custom px-1.5 py-0.5 text-[11px] font-medium text-primary-custom">geändert</span>
    : null);
  // Beschriftung der Betragsfelder: feste Zeilenhöhe ohne Umbruch, das „geändert“-Zeichen steht rechts.
  // So bleiben alle vier Eingabefelder auf einer Linie, ob mit oder ohne Hinweis.
  const amountLabel = (text: string, field: EditableReceiptField) => (
    <span className="flex h-5 items-center justify-between gap-1 whitespace-nowrap">
      <span>{text}</span>
      {isReviewFieldChanged(field) && <span className="shrink-0 rounded bg-primary-light-custom px-1.5 py-0.5 text-[11px] font-medium leading-none text-primary-custom">geändert</span>}
    </span>
  );
  // Netto und Steuer aus Brutto und Satz rechnen, wenn sie fehlen oder nicht stimmen.
  const canCalculateSplit = normalizedReview.grossAmount !== undefined
    && normalizedReview.taxRate !== undefined && normalizedReview.taxRate >= 0
    && (normalizedReview.netAmount === undefined || normalizedReview.taxAmount === undefined
      || reviewFieldSeverity.netAmount === 'error' || reviewFieldSeverity.taxAmount === 'error'
      || reviewFieldSeverity.taxRate !== undefined);
  const calculateSplit = () => {
    if (normalizedReview.grossAmount === undefined || normalizedReview.taxRate === undefined) return;
    const split = splitGrossAmount(normalizedReview.grossAmount, normalizedReview.taxRate);
    if (split) setReviewData(current => ({ ...current, netAmount: split.netAmount, taxAmount: split.vatAmount }));
  };
  const ocrAmountsUnchanged = (['netAmount', 'taxAmount', 'grossAmount', 'taxRate'] as const).every(field => !isReviewFieldChanged(field));
  const ocrWarnings = ocrAmountsUnchanged ? (ocrReviewData.warnings || []) : [];

  const isReviewDirty = Boolean(selectedReceipt)
    && JSON.stringify(normalizeReviewData(reviewData)) !== JSON.stringify(normalizeReviewData(originalReviewData));
  const requestReviewClose = useDirtyCloseGuard({
    isDirty: isReviewDirty,
    isDisabled: savingReview,
    onClose: () => setSelectedReceipt(null),
    confirm,
    title: 'Belegprüfung schließen?',
    message: 'Es gibt ungespeicherte Änderungen an der Belegprüfung. Möchten Sie diese wirklich verwerfen?',
  });

  useEffect(() => {
    if (!selectedReceipt) return undefined;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') void requestReviewClose();
    };
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [requestReviewClose, selectedReceipt]);

  const confirmReviewOverwrite = async () => {
    if (!isReviewDirty) return true;
    return confirm({
      title: 'Ungespeicherte Prüfungsdaten verwerfen?',
      message: 'Die ungespeicherten Änderungen an der Belegprüfung werden verworfen. Möchten Sie fortfahren?',
      confirmText: 'Änderungen verwerfen',
      cancelText: 'Weiter bearbeiten',
      isDestructive: true,
    });
  };

  const openReview = async (receipt: Receipt) => {
    if (selectedReceipt && !(await confirmReviewOverwrite())) return;
    setError('');
    try {
      const detail = receipt.content ? receipt : await apiService.getReceipt(receipt.id);
      setSelectedReceipt(detail);
      setReviewAction('euer');
      setEuerPaidOn('');
      setPaidOnEnabled(false);
      setEuerDeductible(true);
      touchedAmountFields.current = new Set();
      setOriginalReviewData({ ...(detail.extractedData || {}) });
      setOcrReviewData({ ...(detail.ocrExtractedData || detail.extractedData || {}) });
      setReviewData({ ...detail.extractedData });
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Der Beleg konnte nicht geöffnet werden.');
    }
  };

  const handledFocusId = useRef<string | null>(null);
  useEffect(() => {
    if (loading || !focusReceiptId || handledFocusId.current === focusReceiptId) return;
    handledFocusId.current = focusReceiptId;
    const target = receipts.find(receipt => receipt.id === focusReceiptId);
    if (target) void openReview(target);
    // openReview ist bewusst nicht Abhängigkeit: Der Beleg wird je Fokus-ID nur einmal geöffnet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusReceiptId, loading, receipts]);

  const persistReview = async () => {
    if (!selectedReceipt) return null;
    const normalizedData = normalizeReviewData();
    if (!isReceiptCurrencyCode(normalizedData.currency || '')) {
      throw new Error('Bitte einen dreistelligen Währungscode eingeben, z. B. EUR, CAD oder JPY.');
    }
    const updated = await apiService.updateReceipt(selectedReceipt.id, { extractedData: normalizedData });
    updateReceiptInState(updated);
    setReviewData({ ...updated.extractedData });
    setOriginalReviewData({ ...updated.extractedData });
    return updated;
  };

  const retryOcr = async (receipt: Receipt) => {
    if (savingReview) return;
    if (selectedReceipt?.id === receipt.id && !(await confirmReviewOverwrite())) return;
    setBusyId(receipt.id);
    setError('');
    try {
      const updated = await apiService.retryReceiptOcr(receipt.id);
      trackTelemetry('ocr_used');
      updateReceiptInState(updated);
      if (selectedReceipt?.id === updated.id) {
        touchedAmountFields.current = new Set();
        setOriginalReviewData({ ...(updated.extractedData || {}) });
        setOcrReviewData({ ...(updated.ocrExtractedData || updated.extractedData || {}) });
        setReviewData({ ...updated.extractedData });
      }
      setNotice('Die lokale Belegerkennung wurde erneut ausgeführt. Bitte das Ergebnis prüfen.');
    } catch (ocrError) {
      setError(ocrError instanceof Error ? ocrError.message : 'Die Belegerkennung konnte nicht erneut ausgeführt werden.');
    } finally {
      setBusyId(null);
    }
  };

  const buildEuerDraft = (receipt: Receipt, data: ReceiptExtractedData, options?: { entryDate?: string; deductible?: boolean }): EuerDraft => {
    const entryDate = options?.entryDate || '';
    const gross = Number(data.grossAmount ?? data.netAmount ?? 0);
    // Kleinunternehmer (§ 19): kein Steuersatz und keine Umsatzsteuer aus der Erkennung übernehmen.
    const smallBusiness = company.isSmallBusiness === true;
    const rate = smallBusiness ? 0 : Number(data.taxRate ?? 0);
    const cents = (value: number) => Math.round(value * 100) / 100;
    // OCR-Netto und -Steuer nur übernehmen, wenn sie zusammen den Brutto-Betrag ergeben.
    // Sonst (z. B. Belegnummer als Betrag gelesen) aus Brutto und Satz neu berechnen.
    const ocrNet = data.netAmount != null ? Number(data.netAmount) : NaN;
    const ocrVat = data.taxAmount != null ? Number(data.taxAmount) : NaN;
    const ocrConsistent = Number.isFinite(ocrNet) && Number.isFinite(ocrVat) && ocrNet >= 0 && ocrVat >= 0
      && Math.abs(cents(ocrNet + ocrVat) - cents(gross)) < 0.01;
    const split = smallBusiness
      ? null
      : ocrConsistent
        ? { netAmount: cents(ocrNet), vatAmount: cents(ocrVat) }
        : splitGrossAmount(gross, rate);
    return {
      receipt,
      entryDate,
      amount: String(gross),
      taxRate: String(rate),
      vatFields: {
        vatTreatment: rate > 0 && split ? 'taxable' : null,
        netAmount: split?.netAmount ?? null,
        vatAmount: split?.vatAmount ?? null,
        inputTaxDeductible: rate > 0 && split ? (options?.deductible ?? true) : null,
        documentDate: data.documentDate && data.documentDate !== entryDate ? data.documentDate : null,
      },
    };
  };

  /** Prüft den Entwurf und baut die EÜR-Buchung; gemeinsam für den Einzeldialog und die Sammelbestätigung. */
  const buildEuerPayload = (draft: EuerDraft): { payload?: EuerEntryPayload; error?: string } => {
    const { receipt, vatFields } = draft;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.entryDate)) return { error: 'Bitte das tatsächliche Zahlungsdatum eintragen oder den Beleg später einem Kontoumsatz zuordnen.' };
    const amount = normalizeOptionalNumber(draft.amount, locale, company.numberFormat);
    if (amount === undefined || amount < 0) return { error: 'Bitte einen gültigen Bruttobetrag erfassen.' };
    const vatError = validateVatAmounts({ entryType: 'expense', amount, ...vatFields });
    if (vatError) return { error: vatError };
    if (['taxable', 'reverse_charge_eu', 'reverse_charge_domestic'].includes(String(vatFields.vatTreatment)) && vatFields.inputTaxDeductible == null) return { error: 'Bitte angeben, ob Vorsteuer abziehbar ist.' };
    const data = receipt.extractedData || {};
    const description = data.vendorName?.trim() || receipt.name.replace(/\.[^.]+$/, '');
    const notes = [`Beleg: ${receipt.name}`, data.documentNumber ? `Belegnummer: ${data.documentNumber}` : '', 'OCR-Angaben als Vorschlag übernommen; bitte prüfen.'].filter(Boolean).join(' · ');
    return {
      payload: {
        entryType: 'expense', entryDate: draft.entryDate, description,
        category: data.suggestedCategory || 'other_expense', amount,
        taxRate: Number(draft.taxRate || 0), notes, sourceType: 'receipt', sourceId: receipt.id,
        documentDate: vatFields.documentDate || null, vatTreatment: vatFields.vatTreatment || null,
        netAmount: vatFields.netAmount ?? null, vatAmount: vatFields.vatAmount ?? null,
        inputTaxDeductible: vatFields.inputTaxDeductible ?? null,
      },
    };
  };

  // „Als EÜR-Ausgabe vorbereiten“: Prüfung speichern und die Ausgabe direkt anlegen. Passt etwas
  // nicht (z. B. Steuer zu Netto und Satz), bleibt der Dialog offen und nennt den Grund.
  const saveAndCreateEuerEntry = async () => {
    if (!selectedReceipt) return;
    setSavingReview(true);
    setError('');
    try {
      const updated = await persistReview();
      if (!updated) return;
      if (!euerPaidOn) {
        setSelectedReceipt(null);
        setNotice('Beleg gespeichert. Ordnen Sie ihn im EÜR-Assistenten einem Kontoumsatz zu; dessen Datum wird als Zahlungsdatum übernommen.');
        return;
      }
      const { payload, error: draftError } = buildEuerPayload(buildEuerDraft(updated, updated.extractedData, { entryDate: euerPaidOn, deductible: euerDeductible }));
      if (!payload) { setError(draftError || 'Die EÜR-Ausgabe konnte nicht angelegt werden.'); return; }
      const result = await apiService.createEuerEntryFromReceipt(updated.id, payload);
      updateReceiptInState(result.receipt);
      setSelectedReceipt(null);
      setNotice('EÜR-Ausgabe wurde angelegt und mit dem Beleg verknüpft.');
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Die EÜR-Ausgabe konnte nicht angelegt werden.');
    } finally {
      setSavingReview(false);
    }
  };

  const persistAndContinue = async (next: (updated: Receipt) => void) => {
    if (!selectedReceipt) return;
    setSavingReview(true);
    setError('');
    try {
      const updated = await persistReview();
      if (updated) {
        setSelectedReceipt(null);
        next(updated);
      }
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Die Belegprüfung konnte nicht gespeichert werden.');
    } finally {
      setSavingReview(false);
    }
  };

  const deleteReceipt = async (receipt: Receipt) => {
    const confirmed = await confirm({
      title: 'Beleg löschen',
      message: `„${receipt.name}“ wirklich löschen? Verknüpfte EÜR-Buchungen bleiben bestehen.`,
      confirmText: 'Löschen',
      isDestructive: true,
    });
    if (!confirmed) return;
    setBusyId(receipt.id);
    setError('');
    try {
      await apiService.deleteReceipt(receipt.id);
      setReceipts(current => current.filter(item => item.id !== receipt.id));
      setSelectedReceipt(current => current?.id === receipt.id ? null : current);
      setNotice('Beleg wurde gelöscht.');
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'Der Beleg konnte nicht gelöscht werden.');
    } finally {
      setBusyId(null);
    }
  };

  const statistics = useMemo(() => ({
    all: rows.length,
    check: rows.filter(row => matchesStatusFilter(row, 'check')).length,
    open: rows.filter(row => matchesStatusFilter(row, 'open')).length,
    confirmed: rows.filter(row => matchesStatusFilter(row, 'confirmed')).length,
  }), [rows]);
  const filterChips: Array<{ key: ReceiptStatusFilter; label: string; hint: string }> = [
    { key: 'open', label: 'Unbestätigt', hint: 'Noch nicht als EÜR-Ausgabe übernommen' },
    { key: 'confirmed', label: 'Bestätigt', hint: 'Als EÜR-Ausgabe übernommen, E-Rechnungen nach erfolgreicher Prüfung' },
    { key: 'all', label: 'Alle', hint: `Alle ${receiptLabel} und E-Rechnungen` },
    ...(statistics.check > 0 ? [{ key: 'check' as const, label: 'Zu prüfen', hint: 'Werte unplausibel, Erkennung fehlgeschlagen oder E-Rechnung ohne bestandene Prüfung' }] : []),
  ];

  const formatReceiptAmount = (amount: number | undefined, currency?: string) => amount === undefined
    ? '—'
    : formatCurrency(amount, locale, company.numberFormat, normalizeReceiptCurrency(currency));
  const formatRate = (rate: number | undefined) => rate === undefined
    ? '—'
    : `${rate.toLocaleString(getNumberLocale(locale, company.numberFormat), { maximumFractionDigits: 2 })} %`;
  const amountCellClass = (severity: 'error' | 'warning' | undefined) => (severity === 'error'
    ? 'text-rose-700 font-medium'
    : severity === 'warning' ? 'text-amber-700' : 'text-gray-700');
  const selectedRows = filteredRows.filter(row => selectedKeys.includes(row.key));
  const toggleRowSelection = (key: string, checked: boolean) => setSelectedKeys(current => checked ? [...current.filter(item => item !== key), key] : current.filter(item => item !== key));
  const selectAllRows = (checked: boolean) => setSelectedKeys(checked ? filteredRows.map(row => row.key) : []);

  // Bei verknüpften Belegen wird auch die bestehende EÜR-Ausgabe angepasst.
  const applyBulkCategory = async (category: string) => {
    if (!category) return;
    const targets = selectedRows.flatMap(row => row.receipt ? [row.receipt] : []);
    if (!targets.length) { setError('Die Kategorie lässt sich nur für Belege setzen. E-Rechnungen bleiben unverändert.'); return; }
    setBulkCategorySaving(true); setError(''); setNotice('');
    const targetWorkspace = workspaceId;
    let saved = 0;
    const problems: string[] = [];
    try {
      const entries = targets.some(receipt => receipt.linkedEuerEntryId) ? await apiService.getEuerEntries() : [];
      for (const receipt of targets) {
        let entryUpdated = false;
        try {
          if (receipt.linkedEuerEntryId) {
            const entry = entries.find(item => item.id === receipt.linkedEuerEntryId && item.sourceType === 'receipt' && item.sourceId === receipt.id && (item.status || 'active') === 'active');
            if (!entry) throw new Error('Die verknüpfte aktive EÜR-Ausgabe wurde nicht gefunden.');
            await apiService.updateEuerEntry(entry.id, { category: category as EuerEntryCategory });
            entryUpdated = true;
          }
          const updated = await apiService.updateReceipt(receipt.id, { extractedData: { ...(receipt.extractedData || {}), suggestedCategory: category as EuerEntryCategory } });
          if (activeWorkspace.current !== targetWorkspace) return;
          setReceipts(current => current.map(item => item.id === updated.id ? updated : item));
          saved += 1;
        } catch (saveError) {
          problems.push(`„${receipt.name}“: ${entryUpdated ? 'EÜR-Ausgabe geändert, Beleg nicht gespeichert. ' : ''}${saveError instanceof Error ? saveError.message : 'Änderung fehlgeschlagen.'}`);
        }
      }
      const skipped = selectedRows.length - targets.length;
      if (problems.length) setError(`${saved} gespeichert, ${problems.length} nicht vollständig geändert. ${problems.join(' ')}`);
      else setNotice(`Kategorie für ${saved === 1 ? '1 Beleg' : `${saved} Belege`} und gegebenenfalls verknüpfte EÜR-Ausgaben geändert.${skipped ? ` ${skipped} E-Rechnungen blieben unverändert.` : ''}`);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Die EÜR-Ausgaben konnten nicht geladen werden.');
    } finally {
      if (activeWorkspace.current === targetWorkspace) setBulkCategorySaving(false);
    }
  };

  // Sammellöschen: nur echte Belege; E-Rechnungen werden archiviert und nicht gelöscht.
  const deleteSelected = async () => {
    const deletable = selectedRows.flatMap(row => row.receipt ? [row.receipt] : []);
    const eInvoiceCount = selectedRows.length - deletable.length;
    if (deletable.length === 0) {
      setNotice('');
      setError('E-Rechnungen werden archiviert und lassen sich nicht löschen.');
      return;
    }
    const count = deletable.length === 1 ? '1 Beleg' : `${deletable.length} ${receiptLabel}`;
    const confirmed = await confirm({
      title: `${count} löschen`,
      message: `${count} wirklich löschen? Verknüpfte EÜR-Buchungen bleiben bestehen. Das Löschen lässt sich nicht rückgängig machen.${eInvoiceCount ? `\n\nNicht gelöscht: ${eInvoiceCount} ${eInvoiceCount === 1 ? 'E-Rechnung' : 'E-Rechnungen'} (werden archiviert).` : ''}`,
      confirmText: 'Löschen',
      isDestructive: true,
    });
    if (!confirmed) return;
    setBulkDeleting(true); setError(''); setNotice('');
    const targetWorkspace = workspaceId;
    const deletedIds = new Set<string>();
    const problems: string[] = [];
    for (const receipt of deletable) {
      try {
        await apiService.deleteReceipt(receipt.id);
        if (activeWorkspace.current !== targetWorkspace) return;
        deletedIds.add(receipt.id);
      } catch (deleteError) {
        problems.push(`„${receipt.name}“: ${deleteError instanceof Error ? deleteError.message : 'nicht gelöscht'}`);
      }
    }
    setReceipts(current => current.filter(item => !deletedIds.has(item.id)));
    setSelectedKeys(current => current.filter(key => !selectedRows.some(row => row.key === key && row.receipt && deletedIds.has(row.receipt.id))));
    setBulkDeleting(false);
    if (deletedIds.size) setNotice(`${deletedIds.size === 1 ? '1 Beleg' : `${deletedIds.size} ${receiptLabel}`} gelöscht.`);
    if (problems.length) setError(problems.join(' '));
  };
  const selectedContentUrl = selectedReceipt?.content
    ? `data:${selectedReceipt.contentType};base64,${selectedReceipt.content}`
    : undefined;
  const reviewErrors = reviewIssues.filter(issue => issue.severity === 'error');
  const canUseRecurring = Boolean(canWrite && selectedReceipt && selectedReceipt.ocrStatus === 'completed' && !selectedReceipt.linkedEuerEntryId && normalizedReview.grossAmount && normalizedReview.grossAmount > 0);

  return (
    <>
      <input ref={fileInputRef} type="file" accept={`${RECEIPT_UPLOAD_ACCEPT},.xml,application/xml,text/xml`} capture="environment" multiple className="hidden" onChange={handleUpload} disabled={uploading} />
      <div className="space-y-4 sm:space-y-6">
      {!embedded && <PageHeader icon={FileScan} title={receiptLabel} subtitle={`${receiptLabel} lokal einlesen, prüfen und mit EÜR-Buchungen verknüpfen`}>
        <button
          type="button"
          onClick={() => onNavigate?.('euer')}
          className="action-button inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 px-2 xl:min-w-0 xl:px-4"
          aria-label="Zur EÜR öffnen"
          title="Zur EÜR öffnen"
        >
          <span className="hidden md:inline xl:hidden">EÜR</span>
          <span className="hidden xl:inline">Zur EÜR</span>
          <ArrowRight className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={openUpload}
          disabled={uploading}
          className="btn-primary inline-flex min-h-11 min-w-11 sm:min-h-0 sm:h-9 shrink-0 items-center justify-center gap-2 rounded-lg px-2 text-white transition-colors hover:brightness-90 disabled:cursor-not-allowed disabled:opacity-60 xl:min-w-0 xl:px-4"
          aria-label={uploading ? `${receiptLabel} werden verarbeitet` : 'Beleg hochladen'}
          title={uploading ? `${receiptLabel} werden verarbeitet` : `Beleg hochladen (${UPLOAD_HINT})`}
        >
          {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
          <span className="hidden xl:inline">{uploading ? 'Wird verarbeitet …' : 'Beleg hochladen'}</span>
        </button>
        <button type="button" onClick={() => setIsImportOpen(true)} className="action-button inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 px-2 xl:min-w-0 xl:px-4" aria-label="Ausgaben importieren" title="Ausgaben importieren">
          <FileUp className="h-4 w-4" />
          <span className="hidden xl:inline">Ausgaben importieren</span>
        </button>
      </PageHeader>}

      {/* Was erkannt wird, steht nur im Moment des Hochladens da, nicht dauerhaft über der Liste. */}
      {uploading && (
        <div role="status" className="flex items-start gap-3 rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm text-gray-700">
          <Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin" aria-hidden="true" />
          <span className="flex-1"><span className="font-medium">Lokale Erkennung läuft.</span> {UPLOAD_HINT}</span>
        </div>
      )}

      {(error || notice) && (
        <div className={`flex items-start gap-3 rounded-xl border p-4 text-sm ${error ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>
          {error ? <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" /> : <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />}
          <span className="flex-1">{error || notice}</span>
          <button type="button" onClick={() => { setError(''); setNotice(''); }} aria-label="Hinweis schließen"><X className="h-4 w-4" /></button>
        </div>
      )}

      {/* Eingebettet umschließt die Tab-Fläche der Belegseite den Bereich bereits. */}
      <section className={embedded ? '' : 'rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-5'}>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">Alle {receiptLabel}</h2>
            <p className="mt-1 text-sm text-gray-500">Beleg anklicken, erkannte Werte prüfen und als EÜR-Ausgabe übernehmen. Dateien lassen sich auch hier ablegen.</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={downscaleImages}
            onClick={() => { const next = !downscaleImages; setDownscaleImages(next); setReceiptDownscalePreference(next); }}
            className="inline-flex shrink-0 items-center gap-2 text-sm text-gray-700"
            title="Fotos werden vor dem Hochladen auf höchstens 2400 Pixel Kantenlänge verkleinert (als JPG). Das spart Speicherplatz; PDFs bleiben unverändert. Die Einstellung gilt für dieses Gerät."
          >
            <SwitchTrack checked={downscaleImages} />
            Fotos verkleinern
          </button>
        </div>

        {/* Statusfilter der Liste */}
        <div className="mt-4 flex flex-wrap items-center gap-2" role="group" aria-label={`${receiptLabel} nach Status filtern`}>
          {filterChips.map(chip => (
            <button
              key={chip.key}
              type="button"
              aria-pressed={statusFilter === chip.key}
              title={chip.hint}
              onClick={() => setStatusFilter(chip.key)}
              className={`filter-chip${chip.key === 'check' ? ' filter-chip-warning' : ''}`}
            >
              {chip.label}
              <span className="filter-chip-count">{statistics[chip.key]}</span>
            </button>
          ))}
        </div>

        {loading ? <TableSkeleton rows={5} columns={7} label={`${receiptLabel} werden geladen …`} className="mt-4 overflow-hidden rounded-xl border border-gray-200" /> : rows.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-gray-300 bg-gray-50"><EmptyState variant="receipts" title={`Noch keine ${receiptLabel}`} description={`Laden Sie eine Datei hoch, ziehen Sie sie hierher oder nehmen Sie sie direkt mit der Kamera auf. ${UPLOAD_HINT}`} action={{ label: 'Beleg hochladen', onClick: openUpload, disabled: uploading }} /></div>
        ) : filteredRows.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-gray-300 bg-gray-50">
            <EmptyState
              compact
              variant="metric"
              title={statusFilter === 'all' ? `Keine passenden ${receiptLabel} gefunden.` : `Keine ${receiptLabel} mit diesem Status.`}
              description={statusFilter === 'all' ? 'Passen Sie den Suchbegriff an.' : 'Wählen Sie einen anderen Status oder zeigen Sie alle an.'}
              action={statusFilter === 'all' ? undefined : { label: 'Alle anzeigen', onClick: () => setStatusFilter('all') }}
            />
          </div>
        ) : (
          <>
            <div className="mt-4 overflow-hidden rounded-xl border border-gray-200">
            <BulkSelectionHeader
              itemLabel="Beleg"
              itemLabelPlural={receiptLabel}
              visibleCount={filteredRows.length}
              selectedCount={selectedRows.length}
              allSelected={filteredRows.length > 0 && selectedRows.length === filteredRows.length}
              onSelectAll={selectAllRows}
            >
              <label className="inline-flex items-center">
                <select
                  aria-label="Kategorie für ausgewählte Belege setzen"
                  value=""
                  disabled={!canWrite || bulkCategorySaving || bulkDeleting || selectedRows.length === 0}
                  onChange={event => void applyBulkCategory(event.target.value)}
                  className="form-input form-input-compact !py-1 text-xs disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <option value="">Kategorie setzen …</option>
                  {RECEIPT_CATEGORY_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <button
                type="button"
                onClick={() => onNavigate?.('euer-start')}
                disabled={!onNavigate || !canWrite}
                className="action-button !min-h-8 !py-1 text-xs disabled:cursor-not-allowed disabled:opacity-50"
                title="Kontoauszug im EÜR-Assistenten zuordnen"
              >
                <CheckCheck className="h-4 w-4" />
                Kontoauszug zuordnen
              </button>
              <button
                type="button"
                onClick={() => void deleteSelected()}
                disabled={bulkDeleting || !canWrite}
                className="action-icon-button text-rose-700 disabled:cursor-not-allowed disabled:opacity-40"
                title="Ausgewählte Belege löschen"
                aria-label="Ausgewählte Belege löschen"
              >
                {bulkDeleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              </button>
            </BulkSelectionHeader>
            {/* Tablet und Desktop: Tabelle */}
            <div className="hidden overflow-x-auto tablet:block">
              <table className="w-full min-w-[560px] table-fixed text-sm">
                <thead className="bg-gray-50">
                  <tr>
                    <th scope="col" className="w-12 px-3 py-3 text-left"><span className="sr-only">Auswahl</span></th>
                    <SortableTableHeader label="Aussteller" sortKey="vendor" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="px-3 py-3" />
                    <SortableTableHeader label="Datum" sortKey="date" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="w-24 px-3 py-3 xl:w-28" />
                    <SortableTableHeader label="Nummer" sortKey="number" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="hidden w-44 px-3 py-3 2xl:table-cell" />
                    <SortableTableHeader label="Netto" sortKey="net" align="right" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="hidden w-28 px-3 py-3 xl:table-cell" />
                    <SortableTableHeader label="Steuer" sortKey="tax" align="right" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="hidden w-24 px-3 py-3 xl:table-cell" />
                    <SortableTableHeader label="Brutto" sortKey="gross" align="right" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="w-28 px-3 py-3 xl:w-32" />
                    <SortableTableHeader label="Satz" sortKey="rate" align="right" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="hidden w-20 px-3 py-3 xl:table-cell" />
                    <SortableTableHeader label="Status" sortKey="status" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="w-32 px-3 py-3 xl:w-36 2xl:w-44" />
                    <th scope="col" className="w-32 px-3 py-3 xl:w-40"><span className="sr-only">Aktionen</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 bg-white">
                  {filteredRows.map(row => {
                    const receipt = row.receipt;
                    const isEInvoice = row.kind === 'einvoice';
                    const severity = receipt ? issueSeverityByField(checkReceiptData(receipt.extractedData || {}, today)) : {};
                    const busy = receipt ? busyId === receipt.id : false;
                    const vendor = row.vendor || 'Aussteller fehlt';
                    const open = () => { if (receipt) void openReview(receipt); else onOpenEInvoice?.(row.id); };
                    return (
                      <tr
                        key={row.key}
                        onClick={event => {
                          if ((event.target as HTMLElement).closest('button, a, input, label')) return;
                          open();
                        }}
                        className={`group cursor-pointer hover:bg-gray-50 ${receipt && selectedReceipt?.id === receipt.id ? 'bg-primary-light-custom' : ''}`}
                      >
                        <td className="w-12 px-3 py-3">
                          <input
                            type="checkbox"
                            checked={selectedKeys.includes(row.key)}
                            onChange={event => toggleRowSelection(row.key, event.target.checked)}
                            className="custom-checkbox"
                            aria-label={`${vendor} auswählen`}
                          />
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex min-w-0 items-center gap-1.5">
                            {isEInvoice && <FileCheck2 className="h-4 w-4 shrink-0 text-violet-600" aria-label="E-Rechnung" />}
                            <button type="button" onClick={open} className={`block min-w-0 max-w-full truncate rounded text-left font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-custom ${row.vendor ? 'text-gray-900' : 'text-gray-400'}`} title={`${vendor} ${isEInvoice ? 'öffnen' : 'prüfen'}`}>{vendor}</button>
                          </div>
                          <p className="truncate text-xs text-gray-500" title={row.subtitle}>{row.number ? <span className="2xl:hidden">Nr. {row.number} · </span> : null}{row.subtitle}</p>
                        </td>
                        <td className={`px-3 py-3 tabular-nums ${severity.documentDate ? 'text-amber-700' : 'text-gray-700'}`}>{row.date ? formatDate(row.date, locale, company.dateFormat) : '—'}</td>
                        <td className="hidden truncate px-3 py-3 text-gray-700 2xl:table-cell" title={row.number}>{row.number || '—'}</td>
                        <td className={`hidden px-3 py-3 text-right tabular-nums xl:table-cell ${amountCellClass(severity.netAmount)}`}>{formatReceiptAmount(row.net, row.currency)}</td>
                        <td className={`hidden px-3 py-3 text-right tabular-nums xl:table-cell ${amountCellClass(severity.taxAmount)}`}>{formatReceiptAmount(row.tax, row.currency)}</td>
                        <td className={`px-3 py-3 text-right font-medium tabular-nums ${severity.grossAmount === 'error' ? 'text-rose-700' : 'text-gray-900'}`}>{formatReceiptAmount(row.gross, row.currency)}</td>
                        <td className={`hidden px-3 py-3 text-right tabular-nums xl:table-cell ${amountCellClass(severity.taxRate)}`}>{formatRate(row.rate)}</td>
                        <td className="px-3 py-3"><StatusBadge label={row.statusLabel} tone={row.statusTone} /></td>
                        <td className="px-3 py-2">
                          <div className="flex items-center justify-end gap-1">
                            {receipt ? (
                              <>
                                <button type="button" onClick={open} className="action-icon-button" disabled={busy} aria-label={`${vendor} prüfen`} title="Beleg prüfen"><Pencil className="h-4 w-4" /></button>
                                <button type="button" onClick={() => void deleteReceipt(receipt)} className="action-icon-button text-rose-700 disabled:cursor-not-allowed disabled:opacity-40" disabled={busy || Boolean(receipt.billedInvoiceId)} aria-label={`${receipt.name} löschen`} title={receipt.billedInvoiceId ? 'Weiterberechnete Belege bleiben als Nachweis erhalten' : 'Löschen'}><Trash2 className="h-4 w-4" /></button>
                              </>
                            ) : (
                              <button type="button" onClick={open} className="action-icon-button" aria-label="E-Rechnung öffnen" title="E-Rechnung öffnen"><ChevronRight className="h-4 w-4" /></button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Handy: kompakte Liste, Details im Prüfdialog */}
            <ul className="divide-y divide-gray-200 bg-white tablet:hidden">
              {filteredRows.map(row => {
                const receipt = row.receipt;
                const severity = receipt ? issueSeverityByField(checkReceiptData(receipt.extractedData || {}, today)) : {};
                const vendor = row.vendor || receipt?.name || row.invoice?.filename;
                const meta = [row.kind === 'einvoice' ? 'E-Rechnung' : '', row.date ? formatDate(row.date, locale, company.dateFormat) : '', row.number || ''].filter(Boolean).join(' · ') || 'Ohne Datum';
                const open = () => { if (receipt) void openReview(receipt); else onOpenEInvoice?.(row.id); };
                return (
                  <li key={row.key} className="flex items-center gap-2 pr-2">
                    <input
                      type="checkbox"
                      checked={selectedKeys.includes(row.key)}
                      onChange={event => toggleRowSelection(row.key, event.target.checked)}
                      className="custom-checkbox ml-3 shrink-0"
                      aria-label={`${vendor} auswählen`}
                    />
                    <button type="button" onClick={open} className="min-w-0 flex-1 px-3 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-custom">
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="truncate font-medium text-gray-900" title={vendor}>{vendor}</span>
                        <span className={`shrink-0 font-medium tabular-nums ${severity.grossAmount === 'error' ? 'text-rose-700' : 'text-gray-900'}`}>{formatReceiptAmount(row.gross, row.currency)}</span>
                      </span>
                      <span className="mt-1 flex items-center justify-between gap-3 text-xs text-gray-500">
                        <span className="truncate" title={meta}>{meta}</span>
                        <StatusBadge label={row.statusLabel} tone={row.statusTone} />
                      </span>
                    </button>
                    {receipt && <button type="button" onClick={() => void deleteReceipt(receipt)} className="action-icon-button shrink-0 text-rose-700 disabled:cursor-not-allowed disabled:opacity-40" disabled={busyId === receipt.id || Boolean(receipt.billedInvoiceId)} aria-label={`${receipt.name} löschen`} title="Löschen"><Trash2 className="h-4 w-4" /></button>}
                  </li>
                );
              })}
            </ul>
            </div>
          </>
        )}
      </section>

      {selectedReceipt && (
        <DialogShell
          titleId="receipt-review-title"
          icon={Pencil}
          title="Beleg prüfen"
          simpleTitle
          onClose={() => void requestReviewClose()}
          size="lg"
          fitContent
          fitMaxHeightClassName="sm:max-h-[calc(100dvh-2.5rem)]"
          zIndexClassName="z-[1100]"
          footer={(
            /* Eine Zeile, die nie umbricht: Reicht der Platz nicht, werden aus Beschriftungen Symbole. */
            <div className="flex w-full flex-nowrap items-center gap-2">
              {/* Prüfstatus: Haken bzw. Warnzeichen; der Text steht ab „sm“ daneben, sonst als Hinweis beim Tippen. */}
              <div className="relative mr-auto min-w-0">
                <button
                  type="button"
                  id="receipt-check-status"
                  onClick={() => setStatusHintOpen(open => !open)}
                  onBlur={() => setStatusHintOpen(false)}
                  aria-expanded={statusHintOpen}
                  aria-label={reviewIssues.length === 0 ? 'Beträge stimmig' : reviewIssues.length === 1 ? '1 Hinweis zu den Beträgen' : `${reviewIssues.length} Hinweise zu den Beträgen`}
                  className="flex min-h-11 items-center gap-2 rounded-lg px-1 text-sm text-gray-600"
                  title={reviewIssues.length === 0 ? 'Netto + Steuer = Brutto, Steuersatz plausibel.' : reviewIssues.map(issue => issue.message).join(' ')}
                >
                  {reviewIssues.length === 0 ? (
                    <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" aria-hidden="true" />
                  ) : reviewErrors.length ? <AlertCircle className="h-5 w-5 shrink-0 text-rose-600" aria-hidden="true" /> : <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />}
                  <span className="hidden whitespace-nowrap sm:inline">
                    {reviewIssues.length === 0 ? 'Beträge stimmig' : reviewIssues.length === 1 ? '1 Hinweis zu den Beträgen' : `${reviewIssues.length} Hinweise zu den Beträgen`}
                  </span>
                </button>
                {statusHintOpen && (
                  <p role="status" className="absolute bottom-full left-0 z-10 mb-2 w-64 rounded-lg border border-gray-200 bg-white p-3 text-xs text-gray-700 shadow-lg sm:hidden">
                    {reviewIssues.length === 0 ? 'Netto + Steuer = Brutto, Steuersatz plausibel.' : reviewIssues.map(issue => issue.message).join(' ')}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => void requestReviewClose()}
                className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-3 text-sm font-medium text-gray-700 sm:px-5"
                aria-label="Abbrechen"
                title="Abbrechen"
              >
                <X className="h-4 w-4 sm:hidden" aria-hidden="true" />
                <span className="hidden sm:inline">Abbrechen</span>
              </button>
              {reviewAction === 'euer' && (
                <button
                  type="button"
                  onClick={() => selectedReceipt.linkedEuerEntryId ? void persistAndContinue(() => setNotice('Belegdaten gespeichert. Die verknüpfte EÜR-Buchung bleibt unverändert.')) : void saveAndCreateEuerEntry()}
                  className="btn-primary inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-lg px-3 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50 sm:px-5"
                  disabled={savingReview || busyId === selectedReceipt.id || reviewErrors.length > 0}
                  aria-label={euerSaveLabel}
                  title={reviewErrors.length > 0 ? 'Bitte zuerst die rot markierten Werte korrigieren.' : euerSaveLabel}
                >
                  {euerSaveLabel === 'Speichern' ? <Save className="h-4 w-4" aria-hidden="true" /> : <Link2 className="h-4 w-4" aria-hidden="true" />}
                  <span className="hidden whitespace-nowrap sm:inline">{euerSaveLabel}</span>
                </button>
              )}
              {reviewAction === 'euer' && selectedReceipt.linkedEuerEntryId && onNavigate && (
                <button type="button" onClick={() => void persistAndContinue(updated => onNavigate('euer', `edit:${updated.linkedEuerEntryId}`))} disabled={savingReview || reviewErrors.length > 0} className="action-button min-h-11 min-w-11 shrink-0" aria-label="EÜR-Buchung bearbeiten" title="EÜR-Buchung bearbeiten">
                  <Pencil className="h-4 w-4" aria-hidden="true" /><span className="hidden whitespace-nowrap sm:inline">EÜR-Buchung bearbeiten</span>
                </button>
              )}
              {reviewAction === 'recurring' && (
                <button
                  type="button"
                  onClick={() => void persistAndContinue(updated => setRecurringReceipt(updated))}
                  className="btn-primary inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-lg px-3 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50 sm:px-5"
                  disabled={!canUseRecurring || savingReview || busyId === selectedReceipt.id}
                  aria-label="Als Fixkosten erfassen"
                  title="Als Fixkosten erfassen"
                >
                  <Repeat className="h-4 w-4" aria-hidden="true" />
                  <span className="hidden whitespace-nowrap sm:inline">Als Fixkosten erfassen</span>
                </button>
              )}
              {reviewAction === 'billing' && (
                <button
                  type="button"
                  onClick={() => void persistAndContinue(updated => setBillingReceipt(updated))}
                  className="btn-primary inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-lg px-3 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50 sm:px-5"
                  disabled={Boolean(selectedReceipt.billedInvoiceId) || savingReview || busyId === selectedReceipt.id}
                  aria-label={selectedReceipt.billedInvoiceId ? 'Bereits weiterberechnet' : 'Weiterberechnen'}
                  title={selectedReceipt.billedInvoiceId ? 'Bereits weiterberechnet' : 'Weiterberechnen'}
                >
                  <FilePlus2 className="h-4 w-4" aria-hidden="true" />
                  <span className="hidden whitespace-nowrap sm:inline">{selectedReceipt.billedInvoiceId ? 'Bereits weiterberechnet' : 'Weiterberechnen'}</span>
                </button>
              )}
            </div>
          )}
        >
          <div className="space-y-4">
            {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}

            {/* Verwendung: bestimmt, was mit dem Beleg geschieht (Hauptaktion unten rechts). */}
            <section>
              <h3 className="text-sm font-semibold text-gray-900" id="receipt-action-label">Verwendung</h3>
              <div className="mt-3">
                <ChoiceCards
                  labelledBy="receipt-action-label"
                  value={reviewAction}
                  onChange={setReviewAction}
                  options={[
                    { id: 'euer', icon: ReceiptIcon, label: 'Einmalige Ausgabe', hint: 'Als EÜR-Ausgabe übernehmen' },
                    { id: 'recurring', icon: Repeat, label: 'Fixkosten', hint: 'Regelmäßig, gleicher Betrag', disabled: !canUseRecurring, disabledReason: 'Fixkosten sind nur bei erkanntem Beleg ohne EÜR-Buchung und mit Schreibrecht möglich.' },
                    { id: 'billing', icon: FilePlus2, label: 'Weiterberechnen', hint: 'Als Rechnungsentwurf an einen Kunden', disabled: Boolean(selectedReceipt.billedInvoiceId), disabledReason: 'Der Beleg wurde bereits weiterberechnet.' },
                  ]}
                />
              </div>
            </section>

            {reviewAction === 'euer' && selectedReceipt.linkedEuerEntryId && <p className="text-sm text-gray-600">Belegdaten und EÜR-Buchung werden getrennt gespeichert. Die Buchung können Sie direkt über „EÜR-Buchung bearbeiten“ öffnen.</p>}
            {reviewAction === 'euer' && (() => {
              const summary = receiptPaymentSummary(selectedReceipt, amount => formatReceiptAmount(amount, normalizedReview.currency));
              if (!summary) return null;
              const partial = isReceiptPartiallyPaid(selectedReceipt);
              return (
                <p className={`text-sm ${partial ? 'text-amber-800' : 'text-gray-600'}`}>
                  <span className="font-medium">{summary}.</span>{partial ? ' Weitere Zahlungen ordnen Sie dem Beleg über den Kontoauszug oder als neue EÜR-Buchung mit diesem Beleg zu.' : ''}
                </p>
              );
            })()}

            {(reviewIssues.length > 0 || ocrWarnings.length > 0) && (
              <div id="receipt-check-summary" role="alert" className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700">
                {reviewIssues.length > 0 && (
                  <>
                    <p className="flex items-center gap-2 font-medium text-gray-900">
                      {reviewErrors.length ? <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" /> : <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />}
                      {reviewErrors.length ? 'Unplausible Werte – bitte mit dem Original abgleichen' : 'Bitte prüfen'}
                    </p>
                    <ul className="mt-1.5 list-disc space-y-1 pl-6">
                      {reviewIssues.map(issue => <li key={issue.message}>{issue.message}</li>)}
                    </ul>
                  </>
                )}
                {ocrWarnings.length > 0 && (
                  <p className={`text-xs text-gray-500 ${reviewIssues.length > 0 ? 'mt-2 border-t border-gray-200 pt-2' : ''}`}>Hinweis der Erkennung: {ocrWarnings.join(' ')}</p>
                )}
              </div>
            )}

            {/* Flache Abschnitte mit Trennlinien, wie im Fixkosten-Dialog. */}
            <section className="border-t border-gray-200 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <h3 className="text-sm font-semibold text-gray-900">Belegdaten</h3>
                {reviewAction === 'euer' && !selectedReceipt.linkedEuerEntryId && (
                  <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm text-gray-700" title="Optional: Ohne Zahlungsdatum wird das Datum bei der Kontoauszugszuordnung übernommen.">
                    <input
                      type="checkbox"
                      checked={paidOnEnabled}
                      onChange={event => { setPaidOnEnabled(event.target.checked); if (!event.target.checked) setEuerPaidOn(''); }}
                      className="custom-checkbox"
                    />
                    Zahlungsdatum angeben
                  </label>
                )}
              </div>
              {/* Zeile 1: Aussteller und Kategorie je zur Hälfte; Zeile 2: Datum, Nummer und (wenn gewählt) Zahlungsdatum gleich breit. */}
              <div className="mt-3 grid gap-4 sm:grid-cols-6">
                <label htmlFor="receipt-vendor" className="block min-w-0 sm:col-span-3 text-sm font-medium text-gray-700">
                  Aussteller{changedTag('vendorName')}
                  <input id="receipt-vendor" value={inputValue(reviewData.vendorName)} onChange={event => updateReviewField('vendorName', event.target.value)} className={fieldClassName('vendorName')} />
                </label>
                <label htmlFor="receipt-category" className="block min-w-0 sm:col-span-3 text-sm font-medium text-gray-700">
                  Kategorie{changedTag('suggestedCategory')}
                  <select id="receipt-category" value={reviewData.suggestedCategory || 'other_expense'} onChange={event => updateReviewField('suggestedCategory', event.target.value)} className={fieldClassName('suggestedCategory')}>
                    <option value="materials">Material und Waren</option>
                    <option value="office">Bürobedarf</option>
                    <option value="software">Software, Hosting und Lizenzen</option>
                    <option value="telecommunications">Telefon und Internet</option>
                    <option value="travel">Reisekosten</option>
                    <option value="vehicle">Fahrzeugkosten</option>
                    <option value="marketing">Werbung und Marketing</option>
                    <option value="professional_services">Fremdleistungen</option>
                    <option value="insurance">Versicherungen</option>
                    <option value="bank_fees">Bankgebühren</option>
                    <option value="rent">Miete und Raumkosten</option>
                    <option value="memberships">Kammern und Verbände</option>
                    <option value="other_expense">Sonstige Betriebsausgaben</option>
                  </select>
                </label>
                <label htmlFor="receipt-date" className={`block min-w-0 ${paidOnEnabled && reviewAction === 'euer' && !selectedReceipt.linkedEuerEntryId ? 'sm:col-span-2' : 'sm:col-span-3'} text-sm font-medium text-gray-700`}>
                  Belegdatum{changedTag('documentDate')}
                  <input id="receipt-date" type="date" value={inputValue(reviewData.documentDate)} onChange={event => updateReviewField('documentDate', event.target.value)} className={fieldClassName('documentDate')} {...fieldAria('documentDate')} />
                </label>
                <label htmlFor="receipt-number" className={`block min-w-0 ${paidOnEnabled && reviewAction === 'euer' && !selectedReceipt.linkedEuerEntryId ? 'sm:col-span-2' : 'sm:col-span-3'} text-sm font-medium text-gray-700`}>
                  Belegnummer{changedTag('documentNumber')}
                  <input id="receipt-number" value={inputValue(reviewData.documentNumber)} onChange={event => updateReviewField('documentNumber', event.target.value)} className={fieldClassName('documentNumber')} />
                </label>
                {paidOnEnabled && reviewAction === 'euer' && !selectedReceipt.linkedEuerEntryId && (
                  <label htmlFor="receipt-paid-on" className="block min-w-0 sm:col-span-2  text-sm font-medium text-gray-700">
                    Zahlungsdatum
                    <input id="receipt-paid-on" type="date" value={euerPaidOn} onChange={event => setEuerPaidOn(event.target.value)} className="form-input form-input-compact mt-1 w-full" />
                  </label>
                )}
              </div>
            </section>

            <section className="border-t border-gray-200 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <h3 className="text-sm font-semibold text-gray-900">Beträge</h3>
                <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1">
                  {canCalculateSplit && (
                    <button type="button" onClick={calculateSplit} className="action-button">
                      <Calculator className="h-4 w-4" />Netto und Steuer aus Brutto berechnen
                    </button>
                  )}
                  {reviewAction === 'euer' && !selectedReceipt.linkedEuerEntryId && (normalizedReview.taxRate ?? 0) > 0 && company.isSmallBusiness !== true && (
                    <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm text-gray-700">
                      <input type="checkbox" checked={euerDeductible} onChange={event => setEuerDeductible(event.target.checked)} className="custom-checkbox" />
                      Vorsteuer abziehbar
                    </label>
                  )}
                </div>
              </div>
              {/* Felder so breit wie ihr Inhalt; sie laufen von selbst in die nächste Zeile (meist reichen zwei). */}
              <div className="mt-3 grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] items-start gap-3 md:grid-cols-[5.5rem_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.6fr)]">
                <label htmlFor="receipt-tax-rate" className="block min-w-0 text-sm font-medium text-gray-700">
                  {amountLabel('Satz %', 'taxRate')}
                  <span className="relative block"><input id="receipt-tax-rate" inputMode="decimal" value={inputValue(reviewData.taxRate)} onChange={event => updateReviewField('taxRate', event.target.value)} className={`${fieldClassName('taxRate')} pr-7 text-right tabular-nums`} {...fieldAria('taxRate')} /><span className="pointer-events-none absolute right-2.5 top-1/2 mt-0.5 -translate-y-1/2 text-sm font-normal text-gray-500" aria-hidden="true">%</span></span>
                </label>
                <label htmlFor="receipt-net" className="block min-w-0 text-sm font-medium text-gray-700">
                  {amountLabel('Netto', 'netAmount')}
                  <span className="relative block"><input id="receipt-net" inputMode="decimal" value={amountInputValue(reviewData.netAmount, locale, company.numberFormat)} onChange={event => updateReviewField('netAmount', event.target.value)} className={`${fieldClassName('netAmount')} pr-9 text-right tabular-nums`} {...fieldAria('netAmount')} /><span className="pointer-events-none absolute right-2.5 top-1/2 mt-0.5 -translate-y-1/2 text-sm font-normal text-gray-500" aria-hidden="true">{reviewCurrencySymbol}</span></span>
                </label>
                <label htmlFor="receipt-tax" className="block min-w-0 text-sm font-medium text-gray-700">
                  {amountLabel('Steuer', 'taxAmount')}
                  <span className="relative block"><input id="receipt-tax" inputMode="decimal" value={amountInputValue(reviewData.taxAmount, locale, company.numberFormat)} onChange={event => updateReviewField('taxAmount', event.target.value)} className={`${fieldClassName('taxAmount')} pr-9 text-right tabular-nums`} {...fieldAria('taxAmount')} /><span className="pointer-events-none absolute right-2.5 top-1/2 mt-0.5 -translate-y-1/2 text-sm font-normal text-gray-500" aria-hidden="true">{reviewCurrencySymbol}</span></span>
                  {expectedTax !== undefined && <span className="mt-1 block text-right text-xs font-normal text-rose-600">Erwartet: {amountInputValue(expectedTax, locale, company.numberFormat)}</span>}
                </label>
                <div className="min-w-0">
                  <label htmlFor="receipt-gross" className="block text-sm font-medium text-gray-700">{amountLabel('Brutto', 'grossAmount')}</label>
                  <span className="relative block">
                    <input id="receipt-gross" inputMode="decimal" value={amountInputValue(reviewData.grossAmount, locale, company.numberFormat)} onChange={event => updateReviewField('grossAmount', event.target.value)} className={`${fieldClassName('grossAmount')} pr-[4.75rem] text-right font-medium tabular-nums`} {...fieldAria('grossAmount')} />
                    <span className="pointer-events-none absolute inset-y-1 right-0 flex w-[4.25rem] pt-1 items-center justify-end gap-1.5 border-l border-gray-200 pr-2.5 text-sm font-normal text-gray-500" aria-hidden="true">
                      <ChevronDown className="h-3 w-3" /><span>{reviewCurrencySymbol}</span>
                    </span>
                    <select
                      id="receipt-currency"
                      value={normalizeReceiptCurrency(reviewData.currency)}
                      onChange={event => updateReviewField('currency', event.target.value)}
                      aria-label="Währung"
                      title="Währung"
                      className="absolute inset-y-0 right-0 w-[4.25rem] cursor-pointer opacity-0"
                    >
                      {Array.from(new Set([normalizeReceiptCurrency(reviewData.currency), ...reviewCurrencyOptions])).map(currency => <option key={currency} value={currency}>{currencyMarks[currency] ? `${currencyMarks[currency]} ${currency}` : currency}</option>)}
                    </select>
                  </span>
                </div>
              </div>
            </section>

            {selectedReceipt.ocrError && (
              <section className="border-t border-gray-200 pt-4">
                <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                  <span className="font-medium">Lokale Belegerkennung konnte nicht ausgeführt werden.</span> {selectedReceipt.ocrError}
                </p>
                <button type="button" onClick={() => void retryOcr(selectedReceipt)} className="action-button mt-3" disabled={savingReview || busyId === selectedReceipt.id}>
                  <RefreshCw className="h-4 w-4" />
                  Erneut versuchen
                </button>
              </section>
            )}

            {selectedReceipt.content && selectedContentUrl && (
              <details open className="group border-t border-gray-200 pt-3">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold text-gray-900 [&::-webkit-details-marker]:hidden">Originalbeleg<ChevronDown className="h-4 w-4 shrink-0 text-gray-500 transition-transform group-open:rotate-180" aria-hidden="true" /></summary>
                <div className="mt-3 flex min-h-48 items-center justify-center rounded-lg border border-gray-200 bg-gray-50 p-3">
                  {selectedReceipt.contentType.toLowerCase() === 'application/pdf' ? (
                    <object data={selectedContentUrl} type="application/pdf" aria-label={`Originalbeleg ${selectedReceipt.name}`} className="h-[28rem] w-full">
                      <p className="text-sm text-gray-600">Die PDF-Vorschau ist in diesem Browser nicht verfügbar. <a href={selectedContentUrl} download={selectedReceipt.name} className="font-medium text-primary-custom underline">PDF herunterladen</a></p>
                    </object>
                  ) : (
                    <img src={selectedContentUrl} alt={`Originalbeleg ${selectedReceipt.name}`} className="max-h-[28rem] w-full object-contain" />
                  )}
                </div>
              </details>
            )}
            {selectedReceipt.ocrText && (
              <details
                className="group border-t border-gray-200 pt-3"
                // Beim Aufklappen ein Stück nach unten scrollen, damit der Text sofort sichtbar ist.
                onToggle={event => {
                  const element = event.currentTarget;
                  if (element.open) requestAnimationFrame(() => element.scrollIntoView({ behavior: 'smooth', block: 'end' }));
                }}
              >
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold text-gray-900 [&::-webkit-details-marker]:hidden">Erkannter Text<ChevronDown className="h-4 w-4 shrink-0 text-gray-500 transition-transform group-open:rotate-180" aria-hidden="true" /></summary>
                <pre className="mt-3 max-h-60 overflow-auto whitespace-pre-wrap rounded-lg border border-gray-200 bg-gray-50 p-4 text-xs leading-5 text-gray-600">{selectedReceipt.ocrText}</pre>
              </details>
            )}
          </div>
        </DialogShell>
      )}

      {recurringReceipt && <RecurringExpenseDialog
        key={recurringReceipt.id}
        scope="business"
        initialValues={{
          name: recurringReceipt.extractedData?.vendorName || recurringReceipt.name || 'Fixkosten',
          counterparty: recurringReceipt.extractedData?.vendorName || '',
          category: ['materials','office','software','telecommunications','travel','vehicle','marketing','professional_services','insurance','bank_fees','rent','memberships','other_expense'].includes(String(recurringReceipt.extractedData?.suggestedCategory))
            ? String(recurringReceipt.extractedData?.suggestedCategory) : 'other_expense',
          amountGross: Number(recurringReceipt.extractedData?.grossAmount || 0),
          taxRate: recurringReceipt.extractedData?.taxRate ?? null,
          interval: 'monthly', intervalCount: 1, intervalUnit: 'months',
          startDate: recurringReceipt.extractedData?.documentDate || new Date().toISOString().slice(0, 10),
          endDate: null, noticePeriodDays: 0, cancelledOn: null, status: 'active', pauses: [], priceChanges: [],
          automaticBooking: false, scope: 'business', levyKind: null, linkedReceiptId: recurringReceipt.id, notes: `Aus Beleg ${recurringReceipt.name}`,
        } as Partial<RecurringExpense>}
        onClose={() => setRecurringReceipt(null)}
        onSave={async (payload: RecurringExpensePayload) => { const targetWorkspace = workspaceId; await financeApi.saveExpense({ ...payload, linkedReceiptId: recurringReceipt.id }); if (activeWorkspace.current !== targetWorkspace) return; setRecurringReceipt(null); setNotice('Fixkostenvorlage wurde erstellt. Eine EÜR-Buchung wurde dabei nicht angelegt.'); }}
      />}
      <ReceiptBillingDialog
        receipt={billingReceipt}
        customers={customers}
        onClose={() => setBillingReceipt(null)}
        onCreated={(invoice, updatedReceipt) => {
          updateReceiptInState(updatedReceipt);
          setInvoices(current => current.some(item => item.id === invoice.id) ? current : [invoice, ...current]);
          setBillingReceipt(null);
          setNotice(`Rechnungsentwurf ${invoice.invoiceNumber} wurde erstellt. Sie können ihn unter Rechnungen prüfen und versenden.`);
        }}
      />
      {!embedded && (
        <ImportWizard
          resource="euerEntries"
          title="Ausgaben"
          initialConstants={EXPENSE_IMPORT_CONSTANTS}
          isOpen={isImportOpen}
          onClose={() => setIsImportOpen(false)}
          onImported={() => setNotice('Ausgaben wurden importiert und in der EÜR gespeichert.')}
        />
      )}
      </div>
    </>
  );
});
