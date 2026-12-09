import { useMemo, useState, type FormEvent } from 'react';
import { Banknote } from 'lucide-react';
import type { Invoice } from '../types';
import { apiService } from '../services/api';
import { useCompany } from '../context/CompanyContext';
import { formatCurrency } from '../utils/formatters';
import { toDateInputValue } from '../utils/invoicePeriod';
import { formatCountLabel } from '../utils/terminology';
import { DialogShell } from './DialogShell';
import { DialogActions } from './DialogActions';
import { ChoiceCards } from './ChoiceCards';
import { FormSectionHeader, OptionalFieldToggle } from './FormSectionHeader';
import { LocalizedDateInput } from './LocalizedDateInput';

interface InvoiceBulkPaymentDialogProps {
  invoices: Invoice[];
  onClose: () => void;
  onSaved: (processed: number, totalAmount: number) => void;
}

type PaymentDateMode = 'common' | 'createdAt';

function today(): string {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function outstandingAmount(invoice: Invoice): number {
  return Math.max(0, Number(invoice.outstandingAmount ?? invoice.total - Number(invoice.paidAmount || 0)));
}

function invoiceCreationDate(invoice: Invoice): string {
  // createdAt is the actual invoice creation date. Older records without it
  // use the invoice date as a safe fallback.
  return toDateInputValue(invoice.createdAt) || toDateInputValue(invoice.issueDate) || today();
}

export function InvoiceBulkPaymentDialog({ invoices, onClose, onSaved }: InvoiceBulkPaymentDialogProps) {
  const { company } = useCompany();
  const locale = company?.locale || 'de-DE';
  const [dateMode, setDateMode] = useState<PaymentDateMode>('common');
  const [commonDate, setCommonDate] = useState(today());
  const [notes, setNotes] = useState('');
  const [notesEnabled, setNotesEnabled] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const payableInvoices = useMemo(
    () => invoices.filter(invoice => invoice.status !== 'draft' && invoice.status !== 'paid' && outstandingAmount(invoice) >= 0.005),
    [invoices],
  );
  const skippedCount = invoices.length - payableInvoices.length;
  const totalOutstanding = payableInvoices.reduce((sum, invoice) => sum + outstandingAmount(invoice), 0);
  const money = (value: number) => formatCurrency(value, locale, company?.numberFormat, company?.currency);
  const createdPaymentDates = useMemo(
    () => payableInvoices.map(invoiceCreationDate),
    [payableInvoices],
  );
  const distinctCreatedPaymentDates = useMemo(
    () => [...new Set(createdPaymentDates)].sort(),
    [createdPaymentDates],
  );
  const formatDate = (value: string) => new Intl.DateTimeFormat(locale).format(new Date(`${value}T00:00:00`));
  const selectedDateDescription = dateMode === 'createdAt'
    ? distinctCreatedPaymentDates.length === 1
      ? `${formatDate(distinctCreatedPaymentDates[0])} für alle`
      : `${distinctCreatedPaymentDates.length} unterschiedliche Erstelldaten`
    : `${commonDate ? formatDate(commonDate) : 'Datum fehlt'} für alle`;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (payableInvoices.length === 0) {
      setError('Es gibt keine ausgewählte Rechnung mit offenem Betrag. Entwürfe und bereits bezahlte Rechnungen werden übersprungen.');
      return;
    }
    if (dateMode === 'common' && !commonDate) {
      setError('Bitte ein Zahlungsdatum auswählen.');
      return;
    }

    setSaving(true);
    setError('');
    try {
      const result = await apiService.recordInvoicePayments(payableInvoices.map(invoice => ({
        invoiceId: invoice.id,
        amount: Number(outstandingAmount(invoice).toFixed(2)),
        entryDate: dateMode === 'createdAt' ? invoiceCreationDate(invoice) : commonDate,
        notes: notes.trim() || undefined,
      })));
      onSaved(result.processed, result.totalAmount);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Zahlungseingänge konnten nicht erfasst werden.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <DialogShell
      titleId="invoice-bulk-payment-dialog-title"
      icon={Banknote}
      title="Zahlungseingänge erfassen"
      description={`${formatCountLabel(payableInvoices.length, 'Rechnung', 'Rechnungen')} · vollständige offene Beträge buchen`}
      onClose={saving ? () => {} : onClose}
      onSubmit={submit}
      size="lg"
      fitContent
      footer={<DialogActions onCancel={onClose} cancelDisabled={saving} primaryDisabled={saving || payableInvoices.length === 0} primaryLabel={saving ? 'Wird gebucht …' : `${payableInvoices.length} Zahlungen buchen`} primaryTitle="Zahlungen buchen" primaryIcon={Banknote} />}
    >
      <div className="min-w-0 space-y-5 pb-2">
        <dl className="grid min-w-0 grid-cols-2 gap-3 rounded-xl border border-gray-200 bg-gray-50 p-4 sm:grid-cols-3">
          <div><dt className="text-sm text-gray-500">Rechnungen</dt><dd className="mt-1 text-lg font-semibold text-gray-900">{payableInvoices.length}</dd></div>
          <div><dt className="text-sm text-gray-500">Gesamtbetrag</dt><dd className="mt-1 text-lg font-semibold text-primary-custom">{money(totalOutstanding)}</dd></div>
          <div className="col-span-2 sm:col-span-1"><dt className="text-sm text-gray-500">Zahlungsdatum</dt><dd className="mt-1 text-sm font-medium text-gray-900">{selectedDateDescription}</dd></div>
        </dl>

        {skippedCount > 0 && (
          <p className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900">
            {formatCountLabel(skippedCount, 'Auswahl', 'Auswahlen')} {skippedCount === 1 ? 'wird' : 'werden'} übersprungen, weil sie Entwürfe oder bereits vollständig bezahlt sind.
          </p>
        )}

        <section>
          <h3 id="bulk-payment-date-label" className="text-sm font-semibold text-gray-900">Zahlungsdatum festlegen</h3>
          <div className="mt-3">
            <ChoiceCards
              labelledBy="bulk-payment-date-label"
              columns={2}
              value={dateMode}
              onChange={setDateMode}
              options={[
                {
                  id: 'common', label: 'Ein Datum für alle', hint: 'Dasselbe Datum für jede Rechnung.',
                  extra: <LocalizedDateInput value={commonDate} onChange={setCommonDate} locale={locale} dateFormat={company?.dateFormat} className="w-full" aria-label="Gemeinsames Zahlungsdatum" />,
                },
                {
                  id: 'createdAt', label: 'Erstelldatum je Rechnung', hint: 'Ältere Rechnungen ohne Erstelldatum: Rechnungsdatum.',
                  extra: (
                    <p className="text-xs leading-5 text-gray-700">
                      {distinctCreatedPaymentDates.length === 1
                        ? `Alle ${payableInvoices.length} ${payableInvoices.length === 1 ? 'Rechnung wurde' : 'Rechnungen wurden'} am ${formatDate(distinctCreatedPaymentDates[0])} erstellt.`
                        : `${distinctCreatedPaymentDates.length} verschiedene Erstelldaten, je Rechnung eines.`}
                    </p>
                  ),
                },
              ]}
            />
          </div>
        </section>

        <section className="border-t border-gray-200 pt-3">
          <FormSectionHeader title="Notiz" aside={<OptionalFieldToggle checked={notesEnabled} onChange={checked => { setNotesEnabled(checked); if (!checked) setNotes(''); }} label="Notiz für alle Zahlungen" />} />
          {notesEnabled && <textarea aria-label="Notiz für alle Zahlungseingänge" value={notes} onChange={event => setNotes(event.target.value)} maxLength={500} rows={3} className="form-input mt-3 w-full" placeholder="z. B. Zahlung aus Import vom 21.09.2026" />}
        </section>

        <p className="text-sm leading-6 text-gray-500">Die Buchungen werden als Einnahmen in der EÜR erfasst. Pro Rechnung wird nur der noch offene Betrag gebucht.</p>
        {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      </div>
    </DialogShell>
  );
}
