import { type ForwardedRef, forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { AlertCircle, AlertTriangle, ArrowRight, Calculator, CheckCircle2, FilePlus2, FileScan, FileUp, Link2, Loader2, Pencil, RefreshCw, Repeat, Trash2, Upload, X } from 'lucide-react';
import { useCompany } from '../context/CompanyContext';
import { useAuth } from '../context/AuthContext';
import { useCustomers } from '../context/CustomerContext';
import { useInvoices } from '../context/InvoiceContext';
import { apiService } from '../services/api';
import type { EuerEntryPayload, EuerVatFields, Receipt, ReceiptExtractedData } from '../types';
import { formatFileSize } from '../utils/fileUtils';
import { formatCurrency, formatDate, getNumberLocale, parseLocalizedNumber } from '../utils/formatters';
import { RECEIPT_UPLOAD_ACCEPT, uploadReceiptFiles } from '../utils/receiptUpload';
import { DialogShell } from './DialogShell';
import { ImportWizard } from './ImportWizard';
import { PageHeader } from './PageHeader';
import { useFeedback } from '../context/FeedbackContext';
import { ReceiptBillingDialog } from './ReceiptBillingDialog';
import { VatFieldsEditor } from './VatFieldsEditor';
import { LocalizedNumberInput } from './LocalizedNumberInput';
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
import { StatusBadge } from './StatusBadge';

// Auf den Belegseiten werden ausschließlich Ausgaben importiert.
const EXPENSE_IMPORT_CONSTANTS = { entryType: 'expense' };

interface ReceiptsManagementProps {
  onNavigate?: (page: string, filter?: string, searchTerm?: string, invoiceId?: string) => void;
  searchQuery?: string;
  embedded?: boolean;
  /** Beleg, der nach dem Laden direkt zur Prüfung geöffnet wird (aus der Übersicht „Alle“). */
  focusReceiptId?: string | null;
}

export interface ReceiptsManagementHandle {
  openUpload: () => void;
}

type EditableReceiptField = 'vendorName' | 'documentDate' | 'documentNumber' | 'netAmount' | 'taxAmount' | 'grossAmount' | 'taxRate' | 'currency' | 'suggestedCategory';

// Dateigrößen mit deutschem Dezimalkomma, z. B. 141,6 KB.
const formatSizeDe = (bytes: number) => formatFileSize(bytes).replace('.', ',');
const reviewCurrencyOptions = ['EUR', 'USD', 'CHF', 'GBP', 'CAD', 'JPY', 'PLN', 'DKK', 'NOK', 'SEK', 'CZK'];

type ReceiptStatusFilter = 'all' | 'check' | 'ready' | 'linked';

const reviewStateOrder: Record<ReceiptReviewState, number> = { failed: 0, check: 1, processing: 2, ready: 3, linked: 4 };

function matchesStatusFilter(state: ReceiptReviewState, filter: ReceiptStatusFilter) {
  if (filter === 'all') return true;
  if (filter === 'check') return state === 'check' || state === 'failed';
  return state === filter;
}

function localToday() {
  const today = new Date();
  return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
}

function ReviewStateBadge({ state }: { state: ReceiptReviewState }) {
  return <StatusBadge label={receiptReviewStateLabels[state]} tone={receiptReviewStateTones[state]} />;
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
  { onNavigate, searchQuery = '', embedded = false, focusReceiptId = null }: ReceiptsManagementProps,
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
  const [euerDraft, setEuerDraft] = useState<{ receipt: Receipt; entryDate: string; amount: string; taxRate: string; vatFields: EuerVatFields } | null>(null);
  const [recurringReceipt, setRecurringReceipt] = useState<Receipt | null>(null);
  const [statusFilter, setStatusFilter] = useState<ReceiptStatusFilter>('all');
  const [sortState, setSortState] = useState<SortState>({ key: 'date', direction: 'desc' });
  const today = useMemo(localToday, []);
  const activeWorkspace = useRef(workspaceId);
  const receiptRequestVersion = useRef(0);
  activeWorkspace.current = workspaceId;
  const fileInputRef = useRef<HTMLInputElement>(null);

  const openUpload = useCallback(() => fileInputRef.current?.click(), []);
  useImperativeHandle(ref, () => ({ openUpload }), [openUpload]);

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
    setRecurringReceipt(null); setBillingReceipt(null); setIsImportOpen(false); setBusyId(null); setSavingReview(false); setError(''); setNotice(''); setLoading(true);
    void loadReceipts();
    return () => { receiptRequestVersion.current += 1; };
  }, [workspaceId, loadReceipts]);

  const reviewStates = useMemo(
    () => new Map(receipts.map(receipt => [receipt.id, receiptReviewState(receipt, today)])),
    [receipts, today],
  );
  const stateOf = useCallback((receipt: Receipt) => reviewStates.get(receipt.id) ?? receiptReviewState(receipt, today), [reviewStates, today]);

  const filteredReceipts = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase(locale);
    const searched = !query ? receipts : receipts.filter(receipt => {
      const data = receipt.extractedData || {};
      return [
        receipt.name,
        data.vendorName,
        data.documentNumber,
        data.documentDate,
        data.suggestedCategory,
        receiptReviewStateLabels[stateOf(receipt)],
      ].some(value => value?.toLocaleLowerCase(locale).includes(query));
    });
    const filtered = searched.filter(receipt => matchesStatusFilter(stateOf(receipt), statusFilter));
    return sortByTableState(filtered, sortState, (receipt, key) => {
      const data = receipt.extractedData || {};
      switch (key) {
        case 'vendor': return data.vendorName || receipt.name;
        case 'number': return data.documentNumber;
        case 'net': return data.netAmount;
        case 'tax': return data.taxAmount;
        case 'gross': return data.grossAmount;
        case 'rate': return data.taxRate;
        case 'status': return reviewStateOrder[stateOf(receipt)];
        default: return data.documentDate || receipt.createdAt;
      }
    }, locale, (left, right) => String(right.createdAt || '').localeCompare(String(left.createdAt || '')));
  }, [locale, receipts, searchQuery, sortState, stateOf, statusFilter]);

  const handleSort = (key: string) => setSortState(current => ({
    key,
    direction: current.key === key ? (current.direction === 'asc' ? 'desc' : 'asc') : (['vendor', 'number'].includes(key) ? 'asc' : 'desc'),
  }));

  const updateReceiptInState = (updated: Receipt) => {
    setReceipts(current => current.map(receipt => receipt.id === updated.id ? updated : receipt));
    setSelectedReceipt(current => current?.id === updated.id ? updated : current);
  };

  const handleUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length) return;

    setUploading(true);
    setError('');
    setNotice('');
    try {
      const result = await uploadReceiptFiles(files);
      if (result.created.length) {
        trackTelemetry('ocr_used', { count: result.created.length });
        setReceipts(current => [...result.created.slice().reverse(), ...current]);
        setNotice(`${result.created.length === 1 ? 'Beleg' : `${result.created.length} ${receiptLabel}`} hochgeladen und lokal verarbeitet. Bitte die Vorschläge prüfen.`);
      }
      if (result.errors.length) setError(result.errors.join(' '));
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : 'Der Beleg konnte nicht hochgeladen werden.');
    } finally {
      setUploading(false);
    }
  };

  const updateReviewField = (field: EditableReceiptField, value: string) => {
    setReviewData(current => ({ ...current, [field]: value }));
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
  const reviewFieldSeverity = issueSeverityByField(reviewIssues);
  const severityOf = (field: EditableReceiptField) => reviewFieldSeverity[field as ReceiptCheckField];
  const fieldClassName = (field: EditableReceiptField) => {
    const severity = severityOf(field);
    // Farben für Fehler/Warnung kommen über `data-check` aus index.css (themefest).
    const tone = severity
      ? (severity === 'error' ? 'focus:ring-rose-300/40' : 'focus:ring-amber-300/40')
      : 'border-gray-300 bg-white focus:border-primary-custom focus:ring-primary-custom/20';
    return `mt-1.5 min-h-11 w-full rounded-lg border px-3 py-2.5 text-sm font-normal text-gray-900 shadow-sm outline-none transition placeholder:text-gray-400 focus:ring-2 ${tone}`;
  };
  const fieldAria = (field: EditableReceiptField) => (severityOf(field) === 'error'
    ? { 'aria-invalid': true as const, 'aria-describedby': 'receipt-check-summary', 'data-check': 'error' }
    : severityOf(field) ? { 'aria-describedby': 'receipt-check-summary', 'data-check': 'warning' } : {});
  const changedTag = (field: EditableReceiptField) => (isReviewFieldChanged(field)
    ? <span className="ml-2 rounded bg-blue-50 px-1.5 py-0.5 text-[11px] font-medium text-blue-700">geändert</span>
    : null);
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

  const saveReview = async () => {
    if (!selectedReceipt) return;
    setSavingReview(true);
    setError('');
    try {
      await persistReview();
      setNotice('Die Prüfung wurde als Entwurf gespeichert.');
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Die Belegprüfung konnte nicht gespeichert werden.');
    } finally {
      setSavingReview(false);
    }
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

  const openEuerDraft = (receipt: Receipt, data: ReceiptExtractedData) => {
    const today = new Date();
    const entryDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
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
    setEuerDraft({
      receipt,
      entryDate,
      amount: String(gross),
      taxRate: String(rate),
      vatFields: {
        vatTreatment: rate > 0 && split ? 'taxable' : null,
        netAmount: split?.netAmount ?? null,
        vatAmount: split?.vatAmount ?? null,
        inputTaxDeductible: rate > 0 && split ? true : null,
        documentDate: data.documentDate && data.documentDate !== entryDate ? data.documentDate : null,
      },
    });
  };

  const createEuerEntry = async () => {
    if (!euerDraft) return;
    const { receipt, vatFields } = euerDraft;
    const amount = normalizeOptionalNumber(euerDraft.amount, locale, company.numberFormat);
    if (amount === undefined || amount < 0) { setError('Bitte einen gültigen Bruttobetrag erfassen.'); return; }
    const vatError = validateVatAmounts({ entryType: 'expense', amount, ...vatFields });
    if (vatError) { setError(vatError); return; }
    if (['taxable', 'reverse_charge_eu', 'reverse_charge_domestic'].includes(String(vatFields.vatTreatment)) && vatFields.inputTaxDeductible == null) { setError('Bitte angeben, ob Vorsteuer abziehbar ist.'); return; }
    const data = receipt.extractedData || {};
    const description = data.vendorName?.trim() || receipt.name.replace(/\.[^.]+$/, '');
    const notes = [`Beleg: ${receipt.name}`, data.documentNumber ? `Belegnummer: ${data.documentNumber}` : '', 'OCR-Angaben als Vorschlag übernommen; bitte prüfen.'].filter(Boolean).join(' · ');
    const payload: EuerEntryPayload = {
      entryType: 'expense', entryDate: euerDraft.entryDate, description,
      category: data.suggestedCategory || 'other_expense', amount,
      taxRate: Number(euerDraft.taxRate || 0), notes, sourceType: 'receipt', sourceId: receipt.id,
      documentDate: vatFields.documentDate || null, vatTreatment: vatFields.vatTreatment || null,
      netAmount: vatFields.netAmount ?? null, vatAmount: vatFields.vatAmount ?? null,
      inputTaxDeductible: vatFields.inputTaxDeductible ?? null,
    };
    setBusyId(receipt.id); setError('');
    try {
      const result = await apiService.createEuerEntryFromReceipt(receipt.id, payload);
      updateReceiptInState(result.receipt); setEuerDraft(null);
      setNotice('EÜR-Ausgabe wurde angelegt und mit dem Beleg verknüpft.');
    } catch (linkError) { setError(linkError instanceof Error ? linkError.message : 'Die EÜR-Ausgabe konnte nicht angelegt werden.'); }
    finally { setBusyId(null); }
  };

  const saveAndCreateEuerEntry = async () => {
    if (!selectedReceipt) return;
    setSavingReview(true);
    setError('');
    try {
      const updated = await persistReview();
      if (updated) { setSelectedReceipt(null); openEuerDraft(updated, updated.extractedData); }
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Die Belegprüfung konnte nicht gespeichert werden.');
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

  const statistics = useMemo(() => {
    const states = receipts.map(receipt => stateOf(receipt));
    return {
      all: receipts.length,
      check: states.filter(state => matchesStatusFilter(state, 'check')).length,
      ready: states.filter(state => state === 'ready').length,
      linked: states.filter(state => state === 'linked').length,
    };
  }, [receipts, stateOf]);
  const filterTiles: Array<{ key: ReceiptStatusFilter; label: string; tone: string }> = [
    { key: 'all', label: 'Alle', tone: 'text-gray-900' },
    { key: 'check', label: 'Zu prüfen', tone: 'text-amber-700' },
    { key: 'ready', label: 'Plausibel', tone: 'text-emerald-700' },
    { key: 'linked', label: 'In EÜR', tone: 'text-blue-700' },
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
  const canSaveAsRecurring = (receipt: Receipt) => canWrite && receipt.ocrStatus === 'completed'
    && Number(receipt.extractedData?.grossAmount) > 0 && !receipt.linkedEuerEntryId;
  const selectedContentUrl = selectedReceipt?.content
    ? `data:${selectedReceipt.contentType};base64,${selectedReceipt.content}`
    : undefined;
  const reviewErrors = reviewIssues.filter(issue => issue.severity === 'error');
  const reviewCurrency = normalizeReceiptCurrency(reviewData.currency);

  return (
    <>
      <input ref={fileInputRef} type="file" accept={RECEIPT_UPLOAD_ACCEPT} capture="environment" multiple className="hidden" onChange={handleUpload} disabled={uploading} />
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
          title={uploading ? `${receiptLabel} werden verarbeitet` : 'Beleg hochladen'}
        >
          {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
          <span className="hidden xl:inline">{uploading ? 'Wird verarbeitet …' : 'Beleg hochladen'}</span>
        </button>
        <button type="button" onClick={() => setIsImportOpen(true)} className="action-button inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 px-2 xl:min-w-0 xl:px-4" aria-label="Ausgaben importieren" title="Ausgaben importieren">
          <FileUp className="h-4 w-4" />
          <span className="hidden xl:inline">Ausgaben importieren</span>
        </button>
      </PageHeader>}

      {(error || notice) && (
        <div className={`flex items-start gap-3 rounded-xl border p-4 text-sm ${error ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>
          {error ? <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" /> : <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />}
          <span className="flex-1">{error || notice}</span>
          <button type="button" onClick={() => { setError(''); setNotice(''); }} aria-label="Hinweis schließen"><X className="h-4 w-4" /></button>
        </div>
      )}

      {/* Statuskacheln sind zugleich Filter der Tabelle. */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3" role="group" aria-label={`${receiptLabel} nach Status filtern`}>
        {filterTiles.map(tile => {
          const active = statusFilter === tile.key;
          return (
            <button
              key={tile.key}
              type="button"
              aria-pressed={active}
              onClick={() => setStatusFilter(current => (current === tile.key && tile.key !== 'all' ? 'all' : tile.key))}
              className={`rounded-xl border bg-white p-3 text-left shadow-sm transition hover:border-gray-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-custom sm:p-4 ${active ? 'border-primary-custom ring-1 ring-primary-custom' : 'border-gray-200'}`}
            >
              <span className="table-head block leading-4 text-gray-500">{tile.label}</span>
              <span className={`mt-1 block text-xl font-semibold tabular-nums sm:text-2xl ${tile.tone}`}>{statistics[tile.key]}</span>
            </button>
          );
        })}
      </div>

      {/* Eingebettet umschließt die Tab-Fläche der Belegseite den Bereich bereits. */}
      <section className={embedded ? '' : 'rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-5'}>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">Meine {receiptLabel}</h2>
            <p className="mt-1 text-sm text-gray-500">Beleg anklicken, erkannte Werte prüfen und als EÜR-Ausgabe übernehmen.</p>
          </div>
          <p className="flex items-center gap-1.5 text-xs text-gray-500"><FileScan className="h-3.5 w-3.5 shrink-0" />Lokale Erkennung · PDF, JPG, PNG, WEBP bis 25 MB · ohne externe Schnittstelle</p>
        </div>

        {loading ? <TableSkeleton rows={5} columns={7} label={`${receiptLabel} werden geladen …`} className="mt-5 overflow-hidden rounded-xl border border-gray-200" /> : receipts.length === 0 ? (
          <div className="mt-5 rounded-xl border border-dashed border-gray-300 bg-gray-50"><EmptyState variant="receipts" title={`Noch keine ${receiptLabel}`} description="Laden Sie eine Datei hoch oder nehmen Sie sie direkt mit der Kamera auf." action={{ label: 'Beleg hochladen', onClick: openUpload, disabled: uploading }} /></div>
        ) : filteredReceipts.length === 0 ? (
          <div className="mt-5 rounded-xl border border-dashed border-gray-300 bg-gray-50">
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
            {/* Tablet und Desktop: Tabelle */}
            <div className="mt-5 hidden overflow-x-auto rounded-xl border border-gray-200 tablet:block">
              <table className="w-full min-w-[560px] table-fixed text-sm">
                <thead className="bg-gray-50">
                  <tr>
                    <SortableTableHeader label="Aussteller" sortKey="vendor" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="px-3 py-3" />
                    <SortableTableHeader label="Datum" sortKey="date" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="w-24 px-3 py-3" />
                    <SortableTableHeader label="Nummer" sortKey="number" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="hidden w-28 px-3 py-3 2xl:table-cell" />
                    <SortableTableHeader label="Netto" sortKey="net" align="right" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="hidden w-24 px-3 py-3 xl:table-cell" />
                    <SortableTableHeader label="Steuer" sortKey="tax" align="right" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="hidden w-24 px-3 py-3 xl:table-cell" />
                    <SortableTableHeader label="Brutto" sortKey="gross" align="right" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="w-28 px-3 py-3" />
                    <SortableTableHeader label="Satz" sortKey="rate" align="right" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="hidden w-16 px-3 py-3 xl:table-cell" />
                    <SortableTableHeader label="Status" sortKey="status" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="w-32 px-3 py-3" />
                    <th scope="col" className="w-24 px-3 py-3"><span className="sr-only">Aktionen</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 bg-white">
                  {filteredReceipts.map(receipt => {
                    const data = receipt.extractedData || {};
                    const state = stateOf(receipt);
                    const severity = issueSeverityByField(checkReceiptData(data, today));
                    const busy = busyId === receipt.id;
                    const vendor = data.vendorName || 'Aussteller fehlt';
                    return (
                      <tr
                        key={receipt.id}
                        onClick={event => {
                          if ((event.target as HTMLElement).closest('button, a')) return;
                          void openReview(receipt);
                        }}
                        className={`group cursor-pointer hover:bg-gray-50 ${selectedReceipt?.id === receipt.id ? 'bg-primary-light-custom' : ''}`}
                      >
                        <td className="px-3 py-3">
                          <button type="button" onClick={() => void openReview(receipt)} className={`block max-w-full truncate rounded text-left font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-custom ${data.vendorName ? 'text-gray-900' : 'text-gray-400'}`} title={`${vendor} prüfen`}>{vendor}</button>
                          <p className="truncate text-xs text-gray-500" title={receipt.name}>{data.documentNumber ? <span className="2xl:hidden">Nr. {data.documentNumber} · </span> : null}{receipt.name}{receipt.size > 0 ? ` · ${formatSizeDe(receipt.size)}` : ''}</p>
                        </td>
                        <td className={`px-3 py-3 tabular-nums ${severity.documentDate ? 'text-amber-700' : 'text-gray-700'}`}>{data.documentDate ? formatDate(data.documentDate, locale, company.dateFormat) : '—'}</td>
                        <td className="hidden truncate px-3 py-3 text-gray-700 2xl:table-cell" title={data.documentNumber}>{data.documentNumber || '—'}</td>
                        <td className={`hidden px-3 py-3 text-right tabular-nums xl:table-cell ${amountCellClass(severity.netAmount)}`}>{formatReceiptAmount(data.netAmount, data.currency)}</td>
                        <td className={`hidden px-3 py-3 text-right tabular-nums xl:table-cell ${amountCellClass(severity.taxAmount)}`}>{formatReceiptAmount(data.taxAmount, data.currency)}</td>
                        <td className={`px-3 py-3 text-right font-medium tabular-nums ${severity.grossAmount === 'error' ? 'text-rose-700' : 'text-gray-900'}`}>{formatReceiptAmount(data.grossAmount, data.currency)}</td>
                        <td className={`hidden px-3 py-3 text-right tabular-nums xl:table-cell ${amountCellClass(severity.taxRate)}`}>{formatRate(data.taxRate)}</td>
                        <td className="px-3 py-3"><ReviewStateBadge state={state} /></td>
                        <td className="px-3 py-2">
                          <div className="flex items-center justify-end gap-1">
                            {receipt.ocrStatus === 'failed' && <button type="button" onClick={() => void retryOcr(receipt)} className="action-icon-button" disabled={busy} aria-label="Erkennung erneut ausführen" title="Erkennung erneut ausführen">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}</button>}
                            {canSaveAsRecurring(receipt) && <button type="button" onClick={() => setRecurringReceipt(receipt)} className="action-icon-button" aria-label="Als Fixkosten speichern" title="Als Fixkosten speichern"><Repeat className="h-4 w-4" /></button>}
                            {receipt.billedInvoiceId && <button type="button" onClick={() => onNavigate?.('invoices', 'all', undefined, receipt.billedInvoiceId || undefined)} className="action-icon-button" aria-label="Weiterberechnete Rechnung öffnen" title="Weiterberechnete Rechnung öffnen"><FilePlus2 className="h-4 w-4" /></button>}
                            <button type="button" onClick={() => void deleteReceipt(receipt)} className="action-icon-button text-rose-700 disabled:cursor-not-allowed disabled:opacity-40" disabled={busy || Boolean(receipt.billedInvoiceId)} aria-label={`${receipt.name} löschen`} title={receipt.billedInvoiceId ? 'Weiterberechnete Belege bleiben als Nachweis erhalten' : 'Löschen'}><Trash2 className="h-4 w-4" /></button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Handy: kompakte Liste, Details im Prüfdialog */}
            <ul className="mt-4 divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200 bg-white tablet:hidden">
              {filteredReceipts.map(receipt => {
                const data = receipt.extractedData || {};
                const state = stateOf(receipt);
                const severity = issueSeverityByField(checkReceiptData(data, today));
                const vendor = data.vendorName || receipt.name;
                const meta = [data.documentDate ? formatDate(data.documentDate, locale, company.dateFormat) : '', data.documentNumber || ''].filter(Boolean).join(' · ') || 'Ohne Datum';
                return (
                  <li key={receipt.id} className="flex items-center gap-2 pr-2">
                    <button type="button" onClick={() => void openReview(receipt)} className="min-w-0 flex-1 px-3 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-custom">
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="truncate font-medium text-gray-900">{vendor}</span>
                        <span className={`shrink-0 font-medium tabular-nums ${severity.grossAmount === 'error' ? 'text-rose-700' : 'text-gray-900'}`}>{formatReceiptAmount(data.grossAmount, data.currency)}</span>
                      </span>
                      <span className="mt-1 flex items-center justify-between gap-3 text-xs text-gray-500">
                        <span className="truncate">{meta}</span>
                        <ReviewStateBadge state={state} />
                      </span>
                    </button>
                    <button type="button" onClick={() => void deleteReceipt(receipt)} className="action-icon-button shrink-0 text-rose-700 disabled:cursor-not-allowed disabled:opacity-40" disabled={busyId === receipt.id || Boolean(receipt.billedInvoiceId)} aria-label={`${receipt.name} löschen`} title="Löschen"><Trash2 className="h-4 w-4" /></button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>

      {selectedReceipt && (
        <DialogShell
          titleId="receipt-review-title"
          icon={Pencil}
          title="Beleg prüfen"
          description="Erkannte Angaben mit dem Original abgleichen und korrigieren."
          onClose={() => void requestReviewClose()}
          size="wide"
          zIndexClassName="z-[1100]"
          footer={(
            <>
              <button
                type="button"
                onClick={() => void requestReviewClose()}
                className="rounded-lg border border-gray-300 bg-white px-5 py-2.5 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50"
              >
                Abbrechen
              </button>
              <button
                type="button"
                onClick={() => void saveReview()}
                className="rounded-lg border border-gray-300 bg-white px-5 py-2.5 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
                disabled={savingReview}
              >
                {savingReview ? <Loader2 className="mr-2 inline h-4 w-4 animate-spin" /> : null}
                Prüfung speichern
              </button>
              <button
                type="button"
                onClick={() => void saveAndCreateEuerEntry()}
                className="btn-primary inline-flex items-center justify-center gap-2 rounded-lg px-5 py-2.5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-50"
                disabled={Boolean(selectedReceipt.linkedEuerEntryId) || savingReview || busyId === selectedReceipt.id || reviewErrors.length > 0}
                title={reviewErrors.length > 0 ? 'Bitte zuerst die rot markierten Werte korrigieren.' : undefined}
              >
                <Link2 className="h-4 w-4" />
                {selectedReceipt.linkedEuerEntryId ? 'Bereits in EÜR' : 'Als EÜR-Ausgabe vorbereiten'}
              </button>
            </>
          )}
        >
          <div className="space-y-3 pb-2">
            {error && <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</div>}

            {/* Ergebnis der Plausibilitätsprüfung */}
            <div id="receipt-check-summary" role="status" className={`rounded-xl border p-4 text-sm ${reviewErrors.length ? 'border-rose-200 bg-rose-50 text-rose-900' : reviewIssues.length ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-emerald-200 bg-emerald-50 text-emerald-900'}`}>
              {reviewIssues.length === 0 ? (
                <p className="flex items-center gap-2 font-medium"><CheckCircle2 className="h-4 w-4 shrink-0" />Beträge sind stimmig: Netto + Steuer = Brutto, Steuersatz plausibel.</p>
              ) : (
                <>
                  <p className="flex items-center gap-2 font-medium">
                    {reviewErrors.length ? <AlertCircle className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
                    {reviewErrors.length ? 'Unplausible Werte – bitte mit dem Original abgleichen' : 'Bitte prüfen'}
                  </p>
                  <ul className="mt-2 list-disc space-y-1 pl-6">
                    {reviewIssues.map(issue => <li key={issue.message}>{issue.message}</li>)}
                  </ul>
                </>
              )}
              {ocrWarnings.length > 0 && (
                <p className="mt-2 border-t border-current/10 pt-2 text-xs opacity-90">Hinweis der Erkennung: {ocrWarnings.join(' ')}</p>
              )}
            </div>

            <section className="rounded-xl border border-gray-200 bg-white p-4 sm:p-5">
              <h3 className="text-base font-semibold text-gray-900">Belegdaten</h3>
              <div className="mt-3 grid gap-x-4 gap-y-3 sm:grid-cols-2">
                <label htmlFor="receipt-vendor" className="block text-sm font-medium text-gray-700">
                  Aussteller{changedTag('vendorName')}
                  <input id="receipt-vendor" value={inputValue(reviewData.vendorName)} onChange={event => updateReviewField('vendorName', event.target.value)} className={fieldClassName('vendorName')} />
                </label>
                <label htmlFor="receipt-number" className="block text-sm font-medium text-gray-700">
                  Belegnummer{changedTag('documentNumber')}
                  <input id="receipt-number" value={inputValue(reviewData.documentNumber)} onChange={event => updateReviewField('documentNumber', event.target.value)} className={fieldClassName('documentNumber')} />
                </label>
                <label htmlFor="receipt-date" className="block text-sm font-medium text-gray-700">
                  Belegdatum{changedTag('documentDate')}
                  <input id="receipt-date" type="date" value={inputValue(reviewData.documentDate)} onChange={event => updateReviewField('documentDate', event.target.value)} className={fieldClassName('documentDate')} {...fieldAria('documentDate')} />
                </label>
                <label htmlFor="receipt-category" className="block text-sm font-medium text-gray-700">
                  Kategorie{changedTag('suggestedCategory')}
                  <select id="receipt-category" value={reviewData.suggestedCategory || 'other_expense'} onChange={event => updateReviewField('suggestedCategory', event.target.value)} className={fieldClassName('suggestedCategory')}>
                    <option value="materials">Material und Waren</option>
                    <option value="office">Bürobedarf</option>
                    <option value="software">Software und Lizenzen</option>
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
              </div>
            </section>

            <section className="rounded-xl border border-gray-200 bg-white p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-base font-semibold text-gray-900">Beträge <span className="font-normal text-gray-500">({reviewCurrency})</span></h3>
                {canCalculateSplit && (
                  <button type="button" onClick={calculateSplit} className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50">
                    <Calculator className="h-3.5 w-3.5" />Netto und Steuer aus Brutto berechnen
                  </button>
                )}
              </div>
              <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 lg:grid-cols-5">
                <label htmlFor="receipt-net" className="block text-sm font-medium text-gray-700">
                  Netto{changedTag('netAmount')}
                  <input id="receipt-net" inputMode="decimal" value={amountInputValue(reviewData.netAmount, locale, company.numberFormat)} onChange={event => updateReviewField('netAmount', event.target.value)} className={`${fieldClassName('netAmount')} text-right tabular-nums`} {...fieldAria('netAmount')} />
                </label>
                <label htmlFor="receipt-tax" className="block text-sm font-medium text-gray-700">
                  Steuer{changedTag('taxAmount')}
                  <input id="receipt-tax" inputMode="decimal" value={amountInputValue(reviewData.taxAmount, locale, company.numberFormat)} onChange={event => updateReviewField('taxAmount', event.target.value)} className={`${fieldClassName('taxAmount')} text-right tabular-nums`} {...fieldAria('taxAmount')} />
                </label>
                <label htmlFor="receipt-gross" className="block text-sm font-medium text-gray-700">
                  Brutto{changedTag('grossAmount')}
                  <input id="receipt-gross" inputMode="decimal" value={amountInputValue(reviewData.grossAmount, locale, company.numberFormat)} onChange={event => updateReviewField('grossAmount', event.target.value)} className={`${fieldClassName('grossAmount')} text-right font-medium tabular-nums`} {...fieldAria('grossAmount')} />
                </label>
                <label htmlFor="receipt-tax-rate" className="block text-sm font-medium text-gray-700">
                  Satz in %{changedTag('taxRate')}
                  <input id="receipt-tax-rate" inputMode="decimal" value={inputValue(reviewData.taxRate)} onChange={event => updateReviewField('taxRate', event.target.value)} className={`${fieldClassName('taxRate')} text-right tabular-nums`} {...fieldAria('taxRate')} />
                </label>
                <label htmlFor="receipt-currency" className="block text-sm font-medium text-gray-700">
                  Währung
                  <input
                    id="receipt-currency"
                    list="receipt-currencies"
                    value={reviewData.currency ?? 'EUR'}
                    onChange={event => updateReviewField('currency', event.target.value.toUpperCase())}
                    onBlur={() => updateReviewField('currency', normalizeReceiptCurrency(reviewData.currency))}
                    maxLength={3}
                    pattern="[A-Za-z]{3}"
                    autoCapitalize="characters"
                    autoComplete="off"
                    spellCheck={false}
                    aria-label="Währung als dreistelliger ISO-Code"
                    placeholder="z. B. CAD"
                    className={fieldClassName('currency')}
                  />
                  <datalist id="receipt-currencies">
                    {reviewCurrencyOptions.map(currency => <option key={currency} value={currency} />)}
                  </datalist>
                </label>
              </div>
            </section>

            <section className="flex flex-wrap items-center gap-2 rounded-xl border border-gray-200 bg-white p-4 sm:p-5">
              <h3 className="mr-auto text-base font-semibold text-gray-900">Weiterverarbeiten</h3>
              <button
                type="button"
                onClick={() => void persistAndContinue(updated => setBillingReceipt(updated))}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
                disabled={Boolean(selectedReceipt.billedInvoiceId) || savingReview || busyId === selectedReceipt.id}
              >
                <FilePlus2 className="h-4 w-4" />
                {selectedReceipt.billedInvoiceId ? 'Bereits weiterberechnet' : 'Weiterberechnen'}
              </button>
              {canWrite && selectedReceipt.ocrStatus === 'completed' && !selectedReceipt.linkedEuerEntryId && (
                <button
                  type="button"
                  onClick={() => void persistAndContinue(updated => setRecurringReceipt(updated))}
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
                  disabled={savingReview || busyId === selectedReceipt.id || !(normalizedReview.grossAmount && normalizedReview.grossAmount > 0)}
                >
                  <Repeat className="h-4 w-4" />
                  Als Fixkosten speichern
                </button>
              )}
            </section>

            {selectedReceipt.ocrError && (
              <section className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 sm:p-5">
                <p className="font-medium">Lokale Belegerkennung konnte nicht ausgeführt werden</p>
                <p className="mt-1">{selectedReceipt.ocrError}</p>
                <button type="button" onClick={() => void retryOcr(selectedReceipt)} className="mt-3 inline-flex items-center gap-2 font-medium underline" disabled={savingReview || busyId === selectedReceipt.id}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  Erneut versuchen
                </button>
              </section>
            )}

            {selectedReceipt.content && selectedContentUrl && (
              <details className="overflow-hidden rounded-xl border border-gray-200 bg-white" open>
                <summary className="cursor-pointer px-5 py-3 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50">Originalbeleg</summary>
                <div className="flex min-h-48 items-center justify-center border-t border-gray-200 bg-gray-50 p-3">
                  {selectedReceipt.contentType.toLowerCase() === 'application/pdf' ? (
                    <object data={selectedContentUrl} type="application/pdf" aria-label={`Originalbeleg ${selectedReceipt.name}`} className="h-[28rem] w-full">
                      <p className="text-sm text-gray-600">Die PDF-Vorschau ist in diesem Browser nicht verfügbar. <a href={selectedContentUrl} download={selectedReceipt.name} className="font-medium text-blue-700 underline">PDF herunterladen</a></p>
                    </object>
                  ) : (
                    <img src={selectedContentUrl} alt={`Originalbeleg ${selectedReceipt.name}`} className="max-h-[28rem] w-full object-contain" />
                  )}
                </div>
              </details>
            )}
            {selectedReceipt.ocrText && (
              <details className="overflow-hidden rounded-xl border border-gray-200 bg-white">
                <summary className="cursor-pointer px-5 py-3 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50">Erkannter Text</summary>
                <pre className="max-h-60 overflow-auto whitespace-pre-wrap border-t border-gray-200 bg-gray-50 p-4 text-xs leading-5 text-gray-600">{selectedReceipt.ocrText}</pre>
              </details>
            )}
          </div>
        </DialogShell>
      )}

      {euerDraft && <DialogShell titleId="receipt-euer-dialog-title" icon={Link2} title="EÜR-Ausgabe prüfen" description="OCR-Werte sind Vorschläge. Prüfen Sie Betrag und Umsatzsteuer vor dem Anlegen." onClose={() => setEuerDraft(null)} onSubmit={event => { event.preventDefault(); void createEuerEntry(); }} size="wide" footer={<><button type="button" onClick={() => setEuerDraft(null)} className="rounded-lg border border-gray-300 bg-white px-5 py-2.5 text-sm font-medium text-gray-700">Abbrechen</button><button type="submit" disabled={Boolean(busyId)} className="btn-primary rounded-lg px-5 py-2.5 text-sm font-medium text-white">{busyId ? 'Speichern …' : 'EÜR-Ausgabe anlegen'}</button></>}>
        {error && <p className="mb-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
        <div className="space-y-4"><p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Vorschlag aus der lokalen Belegerkennung. Bitte mit dem Originalbeleg abgleichen.</p>
          <label className="block text-sm font-medium text-gray-700">Zahlungsdatum<input type="date" required value={euerDraft.entryDate} onChange={event => setEuerDraft(current => current ? { ...current, entryDate: event.target.value } : current)} className="form-input mt-1 w-full" /></label>
          <div className="grid gap-3 sm:grid-cols-2"><label className="block text-sm font-medium text-gray-700">{euerDraft.vatFields.vatTreatment === 'reverse_charge_eu' || euerDraft.vatFields.vatTreatment === 'reverse_charge_domestic' ? 'Betrag (Netto)' : 'Betrag (Brutto)'}<LocalizedNumberInput minimumFractionDigits={2} min="0" step="0.01" value={euerDraft.amount} locale={locale} numberFormat={company.numberFormat} onValueChange={value => setEuerDraft(current => current ? { ...current, amount: value === '' ? '' : String(value) } : current)} className="mt-1 w-full" /></label>{company.isSmallBusiness === true
            ? <p className="self-end rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-600">Kleinunternehmer (§ 19 UStG): Die Ausgabe wird brutto ohne Steuersatz und ohne Vorsteuer erfasst.</p>
            : <label className="block text-sm font-medium text-gray-700">Steuersatz in %<LocalizedNumberInput min="0" max="100" step="0.01" value={euerDraft.taxRate} locale={locale} numberFormat={company.numberFormat} onValueChange={value => setEuerDraft(current => current ? { ...current, taxRate: value === '' ? '' : String(value) } : current)} className="mt-1 w-full" /></label>}</div>
          <VatFieldsEditor entryType="expense" amount={euerDraft.amount} taxRate={euerDraft.taxRate} entryDate={euerDraft.entryDate} value={euerDraft.vatFields} locale={locale} dateFormat={company.dateFormat} numberFormat={company.numberFormat} isSmallBusiness={company.isSmallBusiness} onChange={vatFields => setEuerDraft(current => current ? { ...current, vatFields } : current)} onTaxRateChange={value => setEuerDraft(current => current ? { ...current, taxRate: String(value) } : current)} onAmountChange={value => setEuerDraft(current => current ? { ...current, amount: String(value) } : current)} />
        </div>
      </DialogShell>}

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
