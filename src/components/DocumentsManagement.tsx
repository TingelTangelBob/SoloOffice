import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, CheckCircle2, ChevronRight, FileCheck2, FileScan, FileUp, LayoutGrid, ReceiptText, RefreshCw, Upload, X } from 'lucide-react';
import { useCompany } from '../context/CompanyContext';
import { apiService } from '../services/api';
import type { DateFormat, IncomingEInvoice, Receipt } from '../types';
import { formatCurrency, formatDate } from '../utils/formatters';
import { formatFileSize } from '../utils/fileUtils';
import { RECEIPT_UPLOAD_ACCEPT, uploadReceiptFiles } from '../utils/receiptUpload';
import { IncomingEInvoicesManagement, type IncomingEInvoicesManagementHandle } from './IncomingEInvoicesManagement';
import { ImportWizard } from './ImportWizard';
import { PageHeader } from './PageHeader';
import { ReceiptsManagement, type ReceiptsManagementHandle } from './ReceiptsManagement';
import { ThemeTabBar } from './ThemeTabBar';
import { usePageSearch } from '../context/PageSearchContext';
import { TableSkeleton } from './TableSkeleton';
import { EmptyState } from './EmptyState';
import { StatusBadge, type StatusBadgeTone } from './StatusBadge';
import { SortableTableHeader } from './SortableTableHeader';
import { sortByTableState, type SortState } from '../utils/tableSort';
import { receiptReviewState, receiptReviewStateLabels, receiptReviewStateTones } from '../utils/receiptPlausibility';

// Auf den Belegseiten werden ausschließlich Ausgaben importiert.
const EXPENSE_IMPORT_CONSTANTS = { entryType: 'expense' };

// Dateigrößen mit deutschem Dezimalkomma, z. B. 23,93 KB.
const formatSizeDe = (bytes: number) => formatFileSize(bytes).replace('.', ',');

type DocumentsTab = 'all' | 'receipts' | 'incoming';
type DocumentKind = Exclude<DocumentsTab, 'all'>;

interface DocumentsManagementProps {
  initialTab?: string;
  onNavigate?: (page: string, filter?: string, searchTerm?: string, invoiceId?: string) => void;
}

interface UnifiedDocument {
  id: string;
  kind: DocumentKind;
  title: string;
  typeLabel: string;
  meta: string;
  date?: Date | string;
  supplier?: string;
  number?: string;
  amount?: number;
  currency: string;
  statusLabel: string;
  statusTone: StatusBadgeTone;
}

function normalizeTab(value?: string): DocumentsTab {
  if (value === 'receipts' || value === 'sonstige-belege') return 'receipts';
  if (value === 'incoming' || value === 'incoming-e-invoices' || value === 'e-rechnungen') return 'incoming';
  return 'all';
}

function toUnifiedReceipt(receipt: Receipt, locale: string, dateFormat: DateFormat): UnifiedDocument {
  const data = receipt.extractedData || {};
  const state = receiptReviewState(receipt);
  return {
    id: receipt.id,
    kind: 'receipts',
    title: receipt.name || data.documentNumber || 'Beleg',
    typeLabel: 'Beleg',
    meta: [
      receipt.size > 0 ? formatSizeDe(receipt.size) : '',
      receipt.createdAt ? formatDate(receipt.createdAt, locale, dateFormat) : '',
    ].filter(Boolean).join(' · ') || 'Datei',
    date: data.documentDate || receipt.createdAt,
    supplier: data.vendorName,
    number: data.documentNumber,
    amount: data.grossAmount,
    currency: data.currency || 'EUR',
    statusLabel: receiptReviewStateLabels[state],
    statusTone: receiptReviewStateTones[state],
  };
}

function toUnifiedIncoming(invoice: IncomingEInvoice, locale: string, dateFormat: DateFormat): UnifiedDocument {
  const validated = invoice.validationStatus === 'validated';
  return {
    id: invoice.id,
    kind: 'incoming',
    title: invoice.filename || 'E-Rechnung',
    typeLabel: invoice.format || 'E-Rechnung',
    meta: [
      invoice.size > 0 ? formatSizeDe(invoice.size) : '',
      invoice.receivedAt ? formatDate(invoice.receivedAt, locale, dateFormat) : '',
    ].filter(Boolean).join(' · ') || 'XML-Datei',
    date: invoice.issueDate || invoice.receivedAt,
    supplier: invoice.supplierName,
    number: invoice.invoiceNumber,
    amount: invoice.grossAmount,
    currency: invoice.currency || 'EUR',
    statusLabel: validated ? 'Geprüft' : 'Prüfung fehlgeschlagen',
    statusTone: validated ? 'emerald' : 'rose',
  };
}

export function DocumentsManagement({ initialTab, onNavigate }: DocumentsManagementProps) {
  const { company } = useCompany();
  const receiptLabel = company.receiptLabel?.trim() || 'Belege';
  const [activeTab, setActiveTab] = useState<DocumentsTab>(() => normalizeTab(initialTab));
  const { query: searchQuery } = usePageSearch({
    placeholder: activeTab === 'incoming' ? 'E-Rechnungen suchen …' : `${receiptLabel} suchen …`,
  });
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [incomingInvoices, setIncomingInvoices] = useState<IncomingEInvoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [uploadingReceipt, setUploadingReceipt] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [sortState, setSortState] = useState<SortState>({ key: 'date', direction: 'desc' });
  const [focus, setFocus] = useState<{ kind: DocumentKind; id: string } | null>(null);
  const receiptsManagementRef = useRef<ReceiptsManagementHandle>(null);
  const incomingEInvoicesRef = useRef<IncomingEInvoicesManagementHandle>(null);
  const receiptUploadInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setActiveTab(normalizeTab(initialTab));
  }, [initialTab]);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [receiptResult, incomingResult] = await Promise.all([
        apiService.getReceipts(),
        apiService.getIncomingEInvoices(),
      ]);
      setReceipts(receiptResult);
      setIncomingInvoices(incomingResult);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : `${receiptLabel} konnten nicht geladen werden.`);
    } finally {
      setLoading(false);
    }
  }, [receiptLabel]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const documents = useMemo(() => [
    ...receipts.map(receipt => toUnifiedReceipt(receipt, company.locale || 'de-DE', company.dateFormat || 'DD.MM.YYYY')),
    ...incomingInvoices.map(invoice => toUnifiedIncoming(invoice, company.locale || 'de-DE', company.dateFormat || 'DD.MM.YYYY')),
  ], [company.dateFormat, company.locale, incomingInvoices, receipts]);

  const filteredDocuments = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase(company.locale || 'de-DE');
    const searched = !query ? documents : documents.filter(document => [
      document.title,
      document.typeLabel,
      document.meta,
      document.supplier,
      document.number,
      document.statusLabel,
    ].some(value => value?.toLocaleLowerCase(company.locale || 'de-DE').includes(query)));
    return sortByTableState(searched, sortState, (document, key) => {
      switch (key) {
        case 'supplier': return document.supplier || document.title;
        case 'type': return document.typeLabel;
        case 'number': return document.number;
        case 'amount': return document.amount;
        case 'status': return document.statusLabel;
        default: return document.date ? new Date(document.date).getTime() : undefined;
      }
    }, company.locale || 'de-DE');
  }, [company.locale, documents, searchQuery, sortState]);

  const handleSort = (key: string) => setSortState(current => ({
    key,
    direction: current.key === key ? (current.direction === 'asc' ? 'desc' : 'asc') : (['supplier', 'type', 'number', 'status'].includes(key) ? 'asc' : 'desc'),
  }));
  const openDocument = (document: UnifiedDocument) => {
    selectTab(document.kind);
    setFocus({ kind: document.kind, id: document.id });
  };

  const tabCounts = {
    all: documents.length,
    receipts: receipts.length,
    incoming: incomingInvoices.length,
  };

  function selectTab(tab: DocumentsTab) {
    setActiveTab(tab);
    setFocus(null);
    setError('');
    setNotice('');
    if (tab === 'all') void loadOverview();
    onNavigate?.('documents', tab === 'all' ? undefined : tab);
  }

  const handleOverviewUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length) return;

    setUploadingReceipt(true);
    setError('');
    setNotice('');
    try {
      const result = await uploadReceiptFiles(files);
      if (result.created.length) {
        setReceipts(current => [...result.created.slice().reverse(), ...current]);
        setNotice(`${result.created.length === 1 ? 'Beleg' : `${result.created.length} ${receiptLabel}`} hochgeladen und lokal verarbeitet. Bitte die Vorschläge prüfen.`);
      }
      if (result.errors.length) setError(result.errors.join(' '));
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : 'Der Beleg konnte nicht hochgeladen werden.');
    } finally {
      setUploadingReceipt(false);
    }
  };

  const openReceiptUpload = () => {
    if (activeTab === 'receipts') receiptsManagementRef.current?.openUpload();
    else receiptUploadInputRef.current?.click();
  };

  const openIncomingUpload = () => incomingEInvoicesRef.current?.openUpload();

  const formatAmount = (document: UnifiedDocument) => document.amount === undefined
    ? '—'
    : formatCurrency(document.amount, company.locale || 'de-DE', company.numberFormat, document.currency || company.currency);

  return (
    <>
      <input ref={receiptUploadInputRef} type="file" accept={RECEIPT_UPLOAD_ACCEPT} capture="environment" multiple className="hidden" onChange={handleOverviewUpload} disabled={uploadingReceipt} />
      <div className="page-root space-y-4 sm:space-y-6">
      <PageHeader icon={FileScan} title={receiptLabel} subtitle={`${receiptLabel} und elektronische Rechnungen an einem Ort verwalten`}>
        {(activeTab === 'all' || activeTab === 'receipts') && (
          <>
            <button
              type="button"
              onClick={openReceiptUpload}
              className="btn-primary inline-flex min-h-11 min-w-11 sm:min-h-0 sm:h-9 shrink-0 items-center justify-center gap-2 rounded-lg px-2 text-white transition-colors hover:brightness-90 disabled:cursor-not-allowed disabled:opacity-60 xl:min-w-0 xl:px-4"
              disabled={uploadingReceipt}
              aria-label={uploadingReceipt ? `${receiptLabel} werden verarbeitet` : 'Beleg hochladen'}
              title={uploadingReceipt ? `${receiptLabel} werden verarbeitet` : 'Beleg hochladen'}
            >
              {uploadingReceipt ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
              <span className="hidden xl:inline">{uploadingReceipt ? 'Wird verarbeitet …' : 'Beleg hochladen'}</span>
            </button>
            <button type="button" onClick={() => setIsImportOpen(true)} className="action-button inline-flex min-h-11 min-w-11 sm:min-h-10 shrink-0 items-center justify-center gap-2 px-2 xl:min-w-0 xl:px-4" aria-label="Ausgaben importieren" title="Ausgaben importieren">
              <FileUp className="h-4 w-4" />
              <span className="hidden xl:inline">Ausgaben importieren</span>
            </button>
          </>
        )}
        {activeTab === 'receipts' && (
          <button
            type="button"
            onClick={() => onNavigate?.('euer')}
            className="action-button inline-flex min-h-11 min-w-11 sm:min-h-10 shrink-0 items-center justify-center gap-2 px-2 xl:min-w-0 xl:px-4"
            aria-label="Zur EÜR öffnen"
            title="Zur EÜR öffnen"
          >
            <span className="hidden md:inline xl:hidden">EÜR</span>
            <span className="hidden xl:inline">Zur EÜR</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        )}
        {activeTab === 'incoming' && (
          <button type="button" onClick={openIncomingUpload} className="btn-primary inline-flex min-h-11 min-w-11 sm:min-h-0 sm:h-9 shrink-0 items-center justify-center gap-2 rounded-lg px-2 text-white transition-colors hover:brightness-90 xl:min-w-0 xl:px-4" aria-label="E-Rechnung als XML übernehmen" title="E-Rechnung als XML übernehmen">
            <Upload className="h-4 w-4" />
            <span className="hidden xl:inline">XML übernehmen</span>
          </button>
        )}
      </PageHeader>

      <div className="theme-tab-group">
        <ThemeTabBar
          className="theme-tab-bar-attached w-full"
          ariaLabel="Belegarten"
          activeTab={activeTab}
          onChange={selectTab}
          tabs={[
            { id: 'all' as const, label: 'Alle', icon: LayoutGrid, count: tabCounts.all },
            { id: 'receipts' as const, label: `Sonstige ${receiptLabel}`, icon: ReceiptText, count: tabCounts.receipts },
            { id: 'incoming' as const, label: 'E-Rechnungen', icon: FileCheck2, count: tabCounts.incoming },
          ]}
        />

        <div className="theme-tab-panel space-y-4">
        {(error || notice) && (
        <div className={`flex items-start gap-3 rounded-xl border p-4 text-sm ${error ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>
          {error ? <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" /> : <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />}
          <span className="flex-1">{error || notice}</span>
          <button type="button" onClick={() => { setError(''); setNotice(''); }} aria-label="Hinweis schließen"><X className="h-4 w-4" /></button>
        </div>
      )}

      {activeTab === 'all' && (
        <section aria-label={`Alle ${receiptLabel}`}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-gray-900">Alle {receiptLabel}</h2>
              <p className="mt-1 text-sm text-gray-500">{receiptLabel} und E-Rechnungen werden gemeinsam angezeigt.</p>
            </div>
            <button type="button" onClick={() => void loadOverview()} className="action-button inline-flex min-h-11 items-center gap-2 sm:min-h-10" disabled={loading}>
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              Aktualisieren
            </button>
          </div>

          {loading ? <TableSkeleton rows={5} columns={5} label={`${receiptLabel} werden geladen …`} className="mt-5 overflow-hidden rounded-xl border border-gray-200" /> : documents.length === 0 ? (
            <div className="mt-5 rounded-xl border border-dashed border-gray-300 bg-gray-50"><EmptyState variant="receipts" title={`Noch keine ${receiptLabel}`} description="Nutzen Sie die Upload-Aktionen oben oder wählen Sie eine Belegart aus." /></div>
          ) : filteredDocuments.length === 0 ? (
            <div className="mt-5 rounded-xl border border-dashed border-gray-300 bg-gray-50"><EmptyState compact variant="metric" title={`Keine passenden ${receiptLabel} gefunden.`} description="Passen Sie den Suchbegriff oder Filter an." /></div>
          ) : (
            <>
              <div className="mt-5 hidden overflow-x-auto rounded-xl border border-gray-200 tablet:block">
                <table className="w-full min-w-[560px] table-fixed text-sm">
                  <thead className="bg-gray-50">
                    <tr>
                      <SortableTableHeader label="Aussteller" sortKey="supplier" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="px-3 py-3" />
                      <SortableTableHeader label="Art" sortKey="type" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="hidden w-28 px-3 py-3 xl:table-cell" />
                      <SortableTableHeader label="Datum" sortKey="date" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="w-24 px-3 py-3" />
                      <SortableTableHeader label="Nummer" sortKey="number" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="hidden w-32 px-3 py-3 2xl:table-cell" />
                      <SortableTableHeader label="Brutto" sortKey="amount" align="right" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="w-28 px-3 py-3" />
                      <SortableTableHeader label="Status" sortKey="status" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="w-40 px-3 py-3" />
                      <th scope="col" className="w-10 px-2 py-3"><span className="sr-only">Öffnen</span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200 bg-white">
                    {filteredDocuments.map(document => {
                      const isIncoming = document.kind === 'incoming';
                      const Icon = isIncoming ? FileCheck2 : FileScan;
                      const supplier = document.supplier || 'Aussteller fehlt';
                      return (
                        <tr key={`${document.kind}-${document.id}`} onClick={event => { if (!(event.target as HTMLElement).closest('button, a')) openDocument(document); }} className="group cursor-pointer hover:bg-gray-50">
                          <td className="px-3 py-3">
                            <div className="flex min-w-0 items-center gap-3">
                              <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${isIncoming ? 'bg-violet-50 text-violet-700' : 'bg-blue-50 text-blue-700'}`} aria-hidden="true"><Icon className="h-4 w-4" /></span>
                              <div className="min-w-0">
                                <button type="button" onClick={() => openDocument(document)} className={`block max-w-full truncate rounded text-left font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-custom ${document.supplier ? 'text-gray-900' : 'text-gray-400'}`} title={`${supplier} öffnen`}>{supplier}</button>
                                <p className="truncate text-xs text-gray-500" title={document.title}><span className="xl:hidden">{document.typeLabel} · </span>{document.number ? <span className="2xl:hidden">Nr. {document.number} · </span> : null}{document.title}</p>
                              </div>
                            </div>
                          </td>
                          <td className="hidden truncate px-3 py-3 text-gray-700 xl:table-cell">{document.typeLabel}</td>
                          <td className="px-3 py-3 tabular-nums text-gray-700">{document.date ? formatDate(document.date, company.locale || 'de-DE', company.dateFormat || 'DD.MM.YYYY') : '—'}</td>
                          <td className="hidden truncate px-3 py-3 text-gray-700 2xl:table-cell" title={document.number}>{document.number || '—'}</td>
                          <td className="px-3 py-3 text-right font-medium tabular-nums text-gray-900">{formatAmount(document)}</td>
                          <td className="px-3 py-3"><StatusBadge label={document.statusLabel} tone={document.statusTone} /></td>
                          <td className="px-2 py-3 text-gray-400 group-hover:text-gray-700"><ChevronRight className="h-4 w-4" aria-hidden="true" /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <ul className="mt-4 divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200 bg-white tablet:hidden">
                {filteredDocuments.map(document => (
                  <li key={`${document.kind}-${document.id}`}>
                    <button type="button" onClick={() => openDocument(document)} className="block w-full px-3 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-custom">
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="truncate font-medium text-gray-900">{document.supplier || document.title}</span>
                        <span className="shrink-0 font-medium tabular-nums text-gray-900">{formatAmount(document)}</span>
                      </span>
                      <span className="mt-1 flex items-center justify-between gap-3 text-xs text-gray-500">
                        <span className="truncate">{[document.typeLabel, document.date ? formatDate(document.date, company.locale || 'de-DE', company.dateFormat || 'DD.MM.YYYY') : ''].filter(Boolean).join(' · ')}</span>
                        <StatusBadge label={document.statusLabel} tone={document.statusTone} />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      {activeTab === 'receipts' && <ReceiptsManagement ref={receiptsManagementRef} onNavigate={onNavigate} searchQuery={searchQuery} embedded focusReceiptId={focus?.kind === 'receipts' ? focus.id : null} />}
      {activeTab === 'incoming' && <IncomingEInvoicesManagement ref={incomingEInvoicesRef} searchQuery={searchQuery} embedded focusInvoiceId={focus?.kind === 'incoming' ? focus.id : null} />}
      <ImportWizard
        resource="euerEntries"
        title="Ausgaben"
        initialConstants={EXPENSE_IMPORT_CONSTANTS}
        isOpen={isImportOpen}
        onClose={() => setIsImportOpen(false)}
        onImported={() => setNotice('Ausgaben wurden importiert und in der EÜR gespeichert.')}
      />
        </div>
      </div>
      </div>
    </>
  );
}
