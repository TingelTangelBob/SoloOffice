import { type ForwardedRef, forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Download, FileCheck2, Inbox, Loader2, Upload, X } from 'lucide-react';
import { useCustomers } from '../context/CustomerContext';
import { apiService } from '../services/api';
import { isDemoMode } from '../services/demoApi';
import type { IncomingEInvoice } from '../types';
import { downloadBlob } from '../utils/blobUtils';
import { fileToBase64 } from '../utils/fileUtils';
import { formatCurrency, formatDate } from '../utils/formatters';
import { DialogShell } from './DialogShell';
import { PageHeader } from './PageHeader';
import { TableSkeleton } from './TableSkeleton';
import { EmptyState } from './EmptyState';
import { StatusBadge } from './StatusBadge';
import { SortableTableHeader } from './SortableTableHeader';
import { sortByTableState, type SortState } from '../utils/tableSort';

const MAX_INVOICE_SIZE = 10 * 1024 * 1024;

interface IncomingEInvoicesManagementProps {
  searchQuery?: string;
  embedded?: boolean;
  onInvoicesChange?: (invoices: IncomingEInvoice[]) => void;
  /** E-Rechnung, die nach dem Laden direkt geöffnet wird (aus der Übersicht „Alle“). */
  focusInvoiceId?: string | null;
}

export interface IncomingEInvoicesManagementHandle {
  openUpload: () => void;
  /** Übernimmt XML-Dateien und ZUGFeRD-PDFs, die per Drag and Drop abgelegt wurden. */
  uploadFiles: (files: File[]) => Promise<void>;
}

function statusLabel(invoice: IncomingEInvoice) {
  return invoice.validationStatus === 'validated' ? 'Geprüft' : 'Prüfung fehlgeschlagen';
}

function OriginalDownload({ invoice }: { invoice: IncomingEInvoice }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const download = async () => {
    setBusy(true);
    setError('');
    try {
      const original = await apiService.getIncomingEInvoice(invoice.id);
      if (!original.content) throw new Error('Das Original ist nicht verfügbar.');
      const bytes = Uint8Array.from(atob(original.content), char => char.charCodeAt(0));
      downloadBlob(new Blob([bytes], { type: original.contentType }), original.filename);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Das Original konnte nicht heruntergeladen werden.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <button type="button" className="action-button mt-3 inline-flex min-h-10 items-center gap-2 px-3" disabled={busy} onClick={() => void download()}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Download className="h-4 w-4" aria-hidden="true" />}
        {busy ? 'Original wird geladen …' : 'Original herunterladen'}
      </button>
      {error && <p role="alert" className="mt-2 text-sm text-rose-700">{error}</p>}
    </div>
  );
}

export const IncomingEInvoicesManagement = forwardRef(function IncomingEInvoicesManagement(
  { searchQuery = '', embedded = false, onInvoicesChange, focusInvoiceId = null }: IncomingEInvoicesManagementProps,
  ref: ForwardedRef<IncomingEInvoicesManagementHandle>,
) {
  const { customers } = useCustomers();
  const [invoices, setInvoices] = useState<IncomingEInvoice[]>([]);
  const [selected, setSelected] = useState<IncomingEInvoice | null>(null);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [linking, setLinking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [sortState, setSortState] = useState<SortState>({ key: 'date', direction: 'desc' });
  const fileInputRef = useRef<HTMLInputElement>(null);
  const openUpload = useCallback(() => fileInputRef.current?.click(), []);
  const customerNames = useMemo(() => new Map(customers.map(customer => [customer.id, customer.name])), [customers]);

  const filteredInvoices = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase('de-DE');
    const filtered = !query ? invoices : invoices.filter(invoice => [
      invoice.filename,
      invoice.format,
      invoice.supplierName,
      invoice.issueDate,
      invoice.validationStatus,
      customerNames.get(invoice.linkedCustomerId || ''),
    ].some(value => value?.toLocaleLowerCase('de-DE').includes(query)));
    return sortByTableState(filtered, sortState, (invoice, key) => {
      switch (key) {
        case 'supplier': return invoice.supplierName || invoice.filename;
        case 'number': return invoice.invoiceNumber;
        case 'gross': return invoice.grossAmount;
        case 'customer': return customerNames.get(invoice.linkedCustomerId || '');
        case 'status': return invoice.validationStatus;
        default: return invoice.issueDate || invoice.receivedAt;
      }
    }, 'de-DE', (left, right) => String(right.receivedAt || '').localeCompare(String(left.receivedAt || '')));
  }, [customerNames, invoices, searchQuery, sortState]);
  const handleSort = (key: string) => setSortState(current => ({
    key,
    direction: current.key === key ? (current.direction === 'asc' ? 'desc' : 'asc') : (['supplier', 'number', 'customer'].includes(key) ? 'asc' : 'desc'),
  }));

  useEffect(() => {
    let active = true;
    void apiService.getIncomingEInvoices()
      .then(result => { if (active) setInvoices(result); })
      .catch(loadError => { if (active) setError(loadError instanceof Error ? loadError.message : 'E-Rechnungen konnten nicht geladen werden.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!loading) onInvoicesChange?.(invoices);
  }, [invoices, loading, onInvoicesChange]);

  const handledFocusId = useRef<string | null>(null);
  useEffect(() => {
    if (loading || !focusInvoiceId || handledFocusId.current === focusInvoiceId) return;
    handledFocusId.current = focusInvoiceId;
    const target = invoices.find(invoice => invoice.id === focusInvoiceId);
    if (target) setSelected(target);
  }, [focusInvoiceId, invoices, loading]);

  const uploadFiles = useCallback(async (files: File[]) => {
    setError('');
    setNotice('');
    setUploading(true);
    const created: IncomingEInvoice[] = [];
    const problems: string[] = [];
    for (const file of files) {
      if (file.size > MAX_INVOICE_SIZE) {
        problems.push(`„${file.name}“ ist größer als 10 MB.`);
        continue;
      }
      const pdf = /\.pdf$/i.test(file.name);
      if (!pdf && !/\.xml$/i.test(file.name)) {
        problems.push(`„${file.name}“ kann nicht übernommen werden. Bitte eine XML-Datei oder ein ZUGFeRD-PDF auswählen.`);
        continue;
      }
      try {
        created.push(await apiService.receiveEInvoice({
          filename: file.name,
          content: await fileToBase64(file),
          contentType: pdf ? 'application/pdf' : 'application/xml',
        }));
      } catch (reason) {
        problems.push(`„${file.name}“: ${reason instanceof Error ? reason.message : 'E-Rechnung konnte nicht übernommen werden.'}`);
      }
    }
    setUploading(false);
    if (created.length) {
      setInvoices(current => [...created.slice().reverse(), ...current]);
      if (files.length === 1) setSelected(created[0]);
      const failed = created.filter(invoice => invoice.validationStatus !== 'validated').length;
      setNotice(failed
        ? `${created.length} archiviert. Bei ${failed} fehlen Pflichtfelder.`
        : `${created.length === 1 ? 'E-Rechnung' : `${created.length} E-Rechnungen`} übernommen und strukturell geprüft.`);
    }
    if (problems.length) setError(problems.join(' '));
  }, []);
  useImperativeHandle(ref, () => ({ openUpload, uploadFiles }), [openUpload, uploadFiles]);

  const handleUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (files.length) await uploadFiles(files);
  };

  const linkCustomer = async (customerId: string) => {
    if (!selected || !customerId) return;
    setLinking(true);
    setError('');
    try {
      const updated = await apiService.linkIncomingEInvoiceCustomer(selected.id, customerId);
      setInvoices(current => current.map(invoice => invoice.id === updated.id ? updated : invoice));
      setSelected(updated);
      setNotice('E-Rechnung dem Kunden zugeordnet.');
    } catch (linkError) {
      setError(linkError instanceof Error ? linkError.message : 'Die Zuordnung konnte nicht gespeichert werden.');
    } finally {
      setLinking(false);
    }
  };

  const validatedCount = invoices.filter(invoice => invoice.validationStatus === 'validated').length;
  const linkedCount = invoices.filter(invoice => invoice.linkedCustomerId).length;

  return (
    <>
      <input ref={fileInputRef} type="file" accept=".xml,application/xml,text/xml,.pdf,application/pdf" multiple className="hidden" onChange={handleUpload} disabled={uploading} />
      <div className="space-y-4 sm:space-y-6">
      {!embedded && <PageHeader icon={Inbox} title="E-Rechnungseingang" subtitle="E-Rechnungen lokal empfangen, prüfen, archivieren und zuordnen">
        <button type="button" onClick={openUpload} className="btn-primary inline-flex min-h-11 min-w-11 sm:min-h-0 sm:h-9 items-center justify-center gap-2 rounded-lg px-2 text-white transition-colors hover:brightness-90 xl:min-w-0 xl:px-4" title="E-Rechnung übernehmen" disabled={uploading}>
          {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
          <span className="hidden xl:inline">{uploading ? 'Wird geprüft …' : 'E-Rechnung übernehmen'}</span>
        </button>
      </PageHeader>}

      {(error || notice) && (
        <div className={`flex items-start gap-3 rounded-xl border p-4 text-sm ${error ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>
          {error ? <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" /> : <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />}
          <span role={error ? 'alert' : 'status'} className="min-w-0 flex-1 break-words">{notice} {error}</span>
          <button type="button" onClick={() => { setError(''); setNotice(''); }} aria-label="Hinweis schließen"><X className="h-4 w-4" /></button>
        </div>
      )}

      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <div className="rounded-xl border border-gray-200 bg-white p-3 shadow-sm sm:p-4"><p className="table-head leading-4 text-gray-500">Eingegangen</p><p className="mt-1 text-xl font-semibold tabular-nums text-gray-900 sm:text-2xl">{invoices.length}</p></div>
        <div className="rounded-xl border border-gray-200 bg-white p-3 shadow-sm sm:p-4"><p className="table-head leading-4 text-gray-500">Geprüft</p><p className="mt-1 text-xl font-semibold tabular-nums text-emerald-700 sm:text-2xl">{validatedCount}</p></div>
        <div className="rounded-xl border border-gray-200 bg-white p-3 shadow-sm sm:p-4"><p className="table-head leading-4 text-gray-500"><span className="sm:hidden">Zugeordnet</span><span className="hidden sm:inline">Kunde zugeordnet</span></p><p className="mt-1 text-xl font-semibold tabular-nums text-blue-700 sm:text-2xl">{linkedCount}</p></div>
      </div>

      {/* Eingebettet umschließt die Tab-Fläche der Belegseite den Bereich bereits. */}
      <section className={embedded ? '' : 'rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-5'}>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">Eingegangene E-Rechnungen</h2>
            <p className="mt-1 text-sm text-gray-500">{isDemoMode
              ? 'Die Demo zeigt den Ablauf mit Beispieldaten. Wählen Sie eine XML-Datei. ZUGFeRD-PDFs liest die Vollversion aus.'
              : 'SoloOffice prüft die Pflichtfelder in der XML-Datei oder im ZUGFeRD-PDF und archiviert das Original.'}</p>
          </div>
          <p className="flex items-center gap-1.5 text-xs text-gray-500" title="Die Prüfung ersetzt keine KOSIT-/FeRD-Referenzvalidierung. Externe XML-Entitäten werden abgewiesen, ein Löschen ist nicht vorgesehen."><FileCheck2 className="h-3.5 w-3.5 shrink-0" />{isDemoMode ? 'XML' : 'XML oder ZUGFeRD-PDF'} bis 10 MB · keine KoSIT-Referenzprüfung</p>
        </div>

        {loading ? <TableSkeleton rows={5} columns={5} label="Eingänge werden geladen …" className="mt-5 overflow-hidden rounded-xl border border-gray-200" /> : invoices.length === 0 ? (
          <div className="mt-5 rounded-xl border border-dashed border-gray-300 bg-gray-50"><EmptyState variant="receipts" title="Noch keine E-Rechnung eingegangen" description="Wählen Sie eine XML-Datei (XRechnung oder CII) oder ein PDF mit eingebetteter Rechnungs-XML (ZUGFeRD oder Factur-X)." action={{ label: 'E-Rechnung übernehmen', onClick: openUpload, disabled: uploading }} /></div>
        ) : filteredInvoices.length === 0 ? (
          <div className="mt-5 rounded-xl border border-dashed border-gray-300 bg-gray-50"><EmptyState compact variant="metric" title="Keine passenden E-Rechnungen gefunden." description="Passen Sie den Suchbegriff an." /></div>
        ) : (
          <>
            <div className="mt-5 hidden overflow-x-auto rounded-xl border border-gray-200 tablet:block">
              <table className="w-full min-w-[560px] table-fixed text-sm">
                <thead className="bg-gray-50">
                  <tr>
                    <SortableTableHeader label="Aussteller" sortKey="supplier" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="px-3 py-3" />
                    <SortableTableHeader label="Datum" sortKey="date" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="w-24 px-3 py-3" />
                    <SortableTableHeader label="Nummer" sortKey="number" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="hidden w-32 px-3 py-3 xl:table-cell" />
                    <SortableTableHeader label="Brutto" sortKey="gross" align="right" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="w-28 px-3 py-3" />
                    <SortableTableHeader label="Kunde" sortKey="customer" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="hidden w-40 px-3 py-3 xl:table-cell" />
                    <SortableTableHeader label="Status" sortKey="status" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="w-40 px-3 py-3" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 bg-white">
                  {filteredInvoices.map(invoice => {
                    const supplier = invoice.supplierName || 'Aussteller fehlt';
                    return (
                      <tr key={invoice.id} onClick={event => { if (!(event.target as HTMLElement).closest('button, a')) { setSelected(invoice); setError(''); } }} className={`cursor-pointer hover:bg-gray-50 ${selected?.id === invoice.id ? 'bg-primary-light-custom' : ''}`}>
                        <td className="px-3 py-3">
                          <button type="button" onClick={() => { setSelected(invoice); setError(''); }} className={`block max-w-full truncate rounded text-left font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-custom ${invoice.supplierName ? 'text-gray-900' : 'text-gray-400'}`} title={`${supplier} prüfen`}>{supplier}</button>
                          <p className="truncate text-xs text-gray-500" title={invoice.filename}>{invoice.invoiceNumber ? <span className="xl:hidden">Nr. {invoice.invoiceNumber} · </span> : null}{invoice.format} · {invoice.filename}</p>
                        </td>
                        <td className="px-3 py-3 tabular-nums text-gray-700">{invoice.issueDate ? formatDate(invoice.issueDate, 'de-DE', 'DD.MM.YYYY') : '—'}</td>
                        <td className="hidden truncate px-3 py-3 text-gray-700 xl:table-cell" title={invoice.invoiceNumber}>{invoice.invoiceNumber || '—'}</td>
                        <td className="px-3 py-3 text-right font-medium tabular-nums text-gray-900">{invoice.grossAmount === undefined ? '—' : formatCurrency(invoice.grossAmount, 'de-DE', 'european', invoice.currency || 'EUR')}</td>
                        <td className="hidden truncate px-3 py-3 text-gray-700 xl:table-cell">{invoice.linkedCustomerId ? (customerNames.get(invoice.linkedCustomerId) || 'Zugeordnet') : <span className="text-gray-400">—</span>}</td>
                        <td className="px-3 py-3"><StatusBadge label={statusLabel(invoice)} tone={invoice.validationStatus === 'validated' ? 'emerald' : 'rose'} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <ul className="mt-4 divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200 bg-white tablet:hidden">
              {filteredInvoices.map(invoice => (
                <li key={invoice.id}>
                  <button type="button" onClick={() => { setSelected(invoice); setError(''); }} className="block w-full px-3 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-custom">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="truncate font-medium text-gray-900">{invoice.supplierName || invoice.filename}</span>
                      <span className="shrink-0 font-medium tabular-nums text-gray-900">{invoice.grossAmount === undefined ? '—' : formatCurrency(invoice.grossAmount, 'de-DE', 'european', invoice.currency || 'EUR')}</span>
                    </span>
                    <span className="mt-1 flex items-center justify-between gap-3 text-xs text-gray-500">
                      <span className="truncate">{[invoice.issueDate ? formatDate(invoice.issueDate, 'de-DE', 'DD.MM.YYYY') : '', invoice.invoiceNumber || ''].filter(Boolean).join(' · ') || invoice.format}</span>
                      <StatusBadge label={statusLabel(invoice)} tone={invoice.validationStatus === 'validated' ? 'emerald' : 'rose'} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      {selected && (
        <DialogShell
          titleId="incoming-e-invoice-title"
          icon={FileCheck2}
          title={selected.filename}
          simpleTitle
          onClose={() => setSelected(null)}
          size="lg"
          fitContent
          fitMaxHeightClassName="sm:max-h-[calc(100dvh-2.5rem)]"
          zIndexClassName="z-[1100]"
          footer={(
            <>
              {/* Prüfstatus links unten, wie im Dialog „Beleg prüfen“. */}
              <p role="status" className="mr-auto flex w-full items-center gap-2 text-sm text-gray-600 sm:w-auto" title={selected.validationError || 'Die Pflichtfelder sind vorhanden.'}>
                {selected.validationStatus === 'validated'
                  ? <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" aria-hidden="true" />
                  : <AlertCircle className="h-5 w-5 shrink-0 text-rose-600" aria-hidden="true" />}
                {statusLabel(selected)}
                <span className="text-gray-400" aria-hidden="true">·</span>
                <span className="text-gray-500">Eingegangen am {formatDate(selected.receivedAt, 'de-DE', 'DD.MM.YYYY')}</span>
              </p>
              <button type="button" onClick={() => setSelected(null)} className="rounded-lg border border-gray-300 bg-white px-5 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50">Schließen</button>
            </>
          )}
        >
          <div className="space-y-5">
            {selected.validationError && (
              <p role="alert" className="flex items-start gap-2 text-sm text-rose-700"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{selected.validationError}</p>
            )}
            <section>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <h3 className="text-base font-semibold text-gray-900">Erkannte Rechnungsdaten</h3>
                <span className="text-xs text-gray-500">{selected.contentType === 'application/pdf' ? 'PDF · eingebettete XML' : selected.format}</span>
              </div>
              <dl className="mt-3 grid grid-cols-2 break-words gap-x-4 gap-y-3 text-sm sm:grid-cols-3">
                <div><dt className="text-gray-500">Rechnungsnummer</dt><dd className="font-medium">{selected.invoiceNumber || 'Nicht erkannt'}</dd></div>
                <div><dt className="text-gray-500">Rechnungsdatum</dt><dd className="font-medium">{selected.issueDate ? formatDate(selected.issueDate, 'de-DE', 'DD.MM.YYYY') : 'Nicht erkannt'}</dd></div>
                <div><dt className="text-gray-500">Gesamtbetrag</dt><dd className="font-medium tabular-nums">{selected.grossAmount === undefined ? 'Nicht erkannt' : formatCurrency(selected.grossAmount, 'de-DE', 'european', selected.currency || 'EUR')}</dd></div>
                <div><dt className="text-gray-500">Aussteller</dt><dd className="font-medium">{selected.supplierName || 'Nicht erkannt'}</dd></div>
                <div><dt className="text-gray-500">Steuernummer</dt><dd className="font-medium">{selected.supplierTaxId || 'Nicht erkannt'}</dd></div>
                <div><dt className="text-gray-500">BuyerReference</dt><dd className="font-medium">{selected.buyerReference || 'Nicht vorhanden'}</dd></div>
              </dl>
              {(!isDemoMode || selected.content) && <OriginalDownload key={selected.id} invoice={selected} />}
            </section>
            <section className="border-t border-gray-200 pt-5">
              <h3 className="text-base font-semibold text-gray-900">Kunde zuordnen</h3>
              <label htmlFor="incoming-e-invoice-customer" className="mt-3 block text-sm font-medium text-gray-700">Kunde
                <select id="incoming-e-invoice-customer" value={selected.linkedCustomerId || ''} onChange={event => void linkCustomer(event.target.value)} disabled={linking} className="form-input form-input-compact mt-1.5 w-full"><option value="">Bitte auswählen</option>{customers.map(customer => <option key={customer.id} value={customer.id}>{customer.customerNumber} · {customer.name}</option>)}</select>
              </label>
              <p className="mt-2 flex items-center gap-2 text-xs text-gray-500">
                {linking ? <><Loader2 className="h-3.5 w-3.5 animate-spin" />Zuordnung wird gespeichert …</> : 'Die Auswahl wird sofort gespeichert. Originaldatei und erkannte Werte bleiben unverändert.'}
              </p>
            </section>
          </div>
        </DialogShell>
      )}
      </div>
    </>
  );
});
