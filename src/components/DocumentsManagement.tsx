import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, CheckCircle2, FileCheck2, FileScan, FileUp, LayoutGrid, Upload, X } from 'lucide-react';
import { useCompany } from '../context/CompanyContext';
import { apiService } from '../services/api';
import type { IncomingEInvoice } from '../types';
import { fileToBase64 } from '../utils/fileUtils';
import { uploadReceiptFiles } from '../utils/receiptUpload';
import { IncomingEInvoicesManagement, type IncomingEInvoicesManagementHandle } from './IncomingEInvoicesManagement';
import { ImportWizard } from './ImportWizard';
import { PageHeader } from './PageHeader';
import { ReceiptsManagement, type ReceiptsManagementHandle } from './ReceiptsManagement';
import { ThemeTabBar } from './ThemeTabBar';
import { FileDropZone } from './FileDropZone';
import { usePageSearch } from '../context/PageSearchContext';

// Auf den Belegseiten werden ausschließlich Ausgaben importiert.
const EXPENSE_IMPORT_CONSTANTS = { entryType: 'expense' };
const MAX_XML_SIZE = 10 * 1024 * 1024;

type DocumentsTab = 'all' | 'incoming';

interface DocumentsManagementProps {
  initialTab?: string;
  onNavigate?: (page: string, filter?: string, searchTerm?: string, invoiceId?: string) => void;
}

/** Alte Adressen („receipts“, „sonstige-belege“) öffnen wie „all“ die gemeinsame Liste. */
function normalizeTab(value?: string): DocumentsTab {
  if (value === 'incoming' || value === 'incoming-e-invoices' || value === 'e-rechnungen') return 'incoming';
  return 'all';
}

export function DocumentsManagement({ initialTab, onNavigate }: DocumentsManagementProps) {
  const { company } = useCompany();
  const receiptLabel = company.receiptLabel?.trim() || 'Belege';
  const [activeTab, setActiveTab] = useState<DocumentsTab>(() => normalizeTab(initialTab));
  const { query: searchQuery } = usePageSearch({
    placeholder: activeTab === 'incoming' ? 'E-Rechnungen suchen …' : `${receiptLabel} suchen …`,
  });
  const [receiptCount, setReceiptCount] = useState(0);
  const [incomingInvoices, setIncomingInvoices] = useState<IncomingEInvoice[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [focusInvoiceId, setFocusInvoiceId] = useState<string | null>(null);
  const receiptsManagementRef = useRef<ReceiptsManagementHandle>(null);
  const incomingEInvoicesRef = useRef<IncomingEInvoicesManagementHandle>(null);

  useEffect(() => {
    setActiveTab(normalizeTab(initialTab));
  }, [initialTab]);

  const loadOverview = useCallback(async () => {
    try {
      const [receiptResult, incomingResult] = await Promise.all([
        apiService.getReceipts(),
        apiService.getIncomingEInvoices(),
      ]);
      setReceiptCount(receiptResult.length);
      setIncomingInvoices(incomingResult);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : `${receiptLabel} konnten nicht geladen werden.`);
    }
  }, [receiptLabel]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  function selectTab(tab: DocumentsTab) {
    setActiveTab(tab);
    setFocusInvoiceId(null);
    setError('');
    setNotice('');
    if (tab === 'all') void loadOverview();
    onNavigate?.('documents', tab === 'all' ? undefined : tab);
  }

  const openEInvoice = (id: string) => {
    selectTab('incoming');
    setFocusInvoiceId(id);
  };

  // E-Rechnungen (XML) aus der gemeinsamen Liste: prüfen, übernehmen und in die Liste aufnehmen.
  const receiveEInvoiceFiles = useCallback(async (files: File[]) => {
    const created: IncomingEInvoice[] = [];
    const problems: string[] = [];
    for (const file of files) {
      if (file.size > MAX_XML_SIZE) { problems.push(`„${file.name}“ ist größer als 10 MB.`); continue; }
      try {
        created.push(await apiService.receiveEInvoice({
          filename: file.name,
          content: await fileToBase64(file),
          contentType: file.type || 'application/xml',
        }));
      } catch (uploadError) {
        problems.push(uploadError instanceof Error ? `„${file.name}“: ${uploadError.message}` : `„${file.name}“ konnte nicht übernommen werden.`);
      }
    }
    if (created.length) {
      setIncomingInvoices(current => [...created.slice().reverse(), ...current]);
      const failed = created.filter(invoice => invoice.validationStatus !== 'validated').length;
      setNotice(failed
        ? `${created.length === 1 ? 'E-Rechnung' : `${created.length} E-Rechnungen`} archiviert, aber die Strukturprüfung meldet fehlende Pflichtfelder.`
        : `${created.length === 1 ? 'E-Rechnung' : `${created.length} E-Rechnungen`} übernommen und strukturell geprüft.`);
    }
    if (problems.length) setError(problems.join(' '));
  }, []);

  // Abgelegte Dateien: In „Alle Belege“ übernimmt die Liste alles. In „E-Rechnungen“ gehen XML und PDF
  // an den Eingang, Belegdateien landen in „Alle Belege“.
  const handleDroppedFiles = async (files: File[]) => {
    setError('');
    setNotice('');
    if (activeTab === 'all') {
      await receiptsManagementRef.current?.uploadFiles(files);
      return;
    }
    const isInvoice = (file: File) => /\.(xml|pdf)$/i.test(file.name);
    const invoices = files.filter(isInvoice);
    const documents = files.filter(file => !isInvoice(file));
    if (invoices.length) await incomingEInvoicesRef.current?.uploadFiles(invoices);
    if (documents.length) {
      const result = await uploadReceiptFiles(documents);
      if (!invoices.length) selectTab('all');
      else setReceiptCount(current => current + result.created.length);
      if (result.created.length) setNotice(`${result.created.length === 1 ? 'Beleg' : `${result.created.length} ${receiptLabel}`} hochgeladen und lokal verarbeitet. Bitte die Vorschläge prüfen.`);
      if (result.errors.length) setError(result.errors.join(' '));
    }
  };

  const openIncomingUpload = () => incomingEInvoicesRef.current?.openUpload();

  return (
    <div className="page-root space-y-4 sm:space-y-6">
      <PageHeader icon={FileScan} title={receiptLabel} subtitle={`${receiptLabel} und elektronische Rechnungen an einem Ort verwalten`}>
        {activeTab === 'all' && (
          <>
            <button
              type="button"
              onClick={() => receiptsManagementRef.current?.openUpload()}
              className="btn-primary inline-flex min-h-11 min-w-11 sm:min-h-0 sm:h-9 shrink-0 items-center justify-center gap-2 rounded-lg px-2 text-white transition-colors hover:brightness-90 xl:min-w-0 xl:px-4"
              aria-label="Beleg hochladen"
              title="Beleg hochladen"
            >
              <Upload className="h-4 w-4" />
              <span className="hidden xl:inline">Beleg hochladen</span>
            </button>
            <button type="button" onClick={() => setIsImportOpen(true)} className="action-button inline-flex min-h-11 min-w-11 sm:min-h-10 shrink-0 items-center justify-center gap-2 px-2 xl:min-w-0 xl:px-4" aria-label="Ausgaben importieren" title="Ausgaben importieren">
              <FileUp className="h-4 w-4" />
              <span className="hidden xl:inline">Ausgaben importieren</span>
            </button>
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
          </>
        )}
        {activeTab === 'incoming' && (
          <button type="button" onClick={openIncomingUpload} className="btn-primary inline-flex min-h-11 min-w-11 sm:min-h-0 sm:h-9 shrink-0 items-center justify-center gap-2 rounded-lg px-2 text-white transition-colors hover:brightness-90 xl:min-w-0 xl:px-4" aria-label="E-Rechnung übernehmen" title="E-Rechnung übernehmen">
            <Upload className="h-4 w-4" />
            <span className="hidden xl:inline">E-Rechnung übernehmen</span>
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
            { id: 'all' as const, label: `Alle ${receiptLabel}`, icon: LayoutGrid, count: receiptCount + incomingInvoices.length },
            { id: 'incoming' as const, label: 'E-Rechnungen', icon: FileCheck2, count: incomingInvoices.length },
          ]}
        />

        <div className="theme-tab-panel">
          <FileDropZone
            onFiles={files => void handleDroppedFiles(files)}
            title={activeTab === 'incoming' ? 'E-Rechnungen hier ablegen' : `${receiptLabel} hier ablegen`}
            hint={activeTab === 'incoming' ? 'XML oder ZUGFeRD-PDF bis 10 MB · Bilder landen unter „Alle“' : 'PDF, JPG, PNG, WEBP oder XML · ZUGFeRD-PDFs unter „E-Rechnungen“'}
            className="min-h-[18rem] space-y-4"
          >
            {(error || notice) && (
              <div className={`flex items-start gap-3 rounded-xl border p-4 text-sm ${error ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>
                {error ? <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" /> : <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />}
                <span className="flex-1">{error || notice}</span>
                <button type="button" onClick={() => { setError(''); setNotice(''); }} aria-label="Hinweis schließen"><X className="h-4 w-4" /></button>
              </div>
            )}

            {activeTab === 'all' && (
              <ReceiptsManagement
                ref={receiptsManagementRef}
                onNavigate={onNavigate}
                searchQuery={searchQuery}
                embedded
                eInvoices={incomingInvoices}
                onOpenEInvoice={openEInvoice}
                onEInvoiceFiles={receiveEInvoiceFiles}
                onCountChange={setReceiptCount}
              />
            )}
            {activeTab === 'incoming' && <IncomingEInvoicesManagement ref={incomingEInvoicesRef} searchQuery={searchQuery} embedded onInvoicesChange={setIncomingInvoices} focusInvoiceId={focusInvoiceId} />}
            <ImportWizard
              resource="euerEntries"
              title="Ausgaben"
              initialConstants={EXPENSE_IMPORT_CONSTANTS}
              isOpen={isImportOpen}
              onClose={() => setIsImportOpen(false)}
              onImported={() => setNotice('Ausgaben wurden importiert und in der EÜR gespeichert.')}
            />
          </FileDropZone>
        </div>
      </div>
    </div>
  );
}
