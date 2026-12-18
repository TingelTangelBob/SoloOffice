import { invoiceDateParts } from './invoiceNumberPattern.js';
import { statesOf } from '../shared/stateMachines.js';

const statuses = new Set(statesOf('invoice'));
export const INVOICE_CONTENT_FIELDS = [
  'customerId', 'customerName', 'issueDate', 'dueDate', 'serviceDate', 'vatTreatment', 'items', 'attachments', 'notes',
  'globalDiscountType', 'globalDiscountValue', 'globalDiscountAmount',
  'referenceInvoiceId', 'creditNoteReason', 'recurringInvoiceId',
  'subtotal', 'taxAmount', 'total', 'documentType', 'documentSnapshot', 'invoiceNumber',
];

export function invoiceError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

export function normalizeInvoiceNumber(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  if (typeof value !== 'string') throw invoiceError('Die Rechnungsnummer muss als Text übergeben werden.');
  const invoiceNumber = value.trim();
  if (invoiceNumber.length > 50) throw invoiceError('Die Rechnungsnummer darf höchstens 50 Zeichen enthalten.');
  if (/[\r\n]/.test(invoiceNumber)) throw invoiceError('Die Rechnungsnummer darf keine Zeilenumbrüche enthalten.');
  return invoiceNumber;
}

export function validateInvoiceUpdate(current, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw invoiceError('Ungültige Rechnungsdaten.');
  if (data.documentType !== undefined && data.documentType !== (current.document_type || 'invoice')) {
    throw invoiceError('Die Dokumentart kann nach dem Anlegen nicht geändert werden.', 409);
  }
  if (current.status !== 'draft' && (data.status === 'draft' || INVOICE_CONTENT_FIELDS.some(key => data[key] !== undefined))) {
    throw invoiceError('Diese Rechnung ist bereits ausgestellt. Für inhaltliche Korrekturen bitte eine Gutschrift und bei Bedarf eine neue Rechnung erstellen.', 409);
  }
}

export function validateCreditNoteStatus(status, currentStatus = null) {
  if (status === currentStatus) return;
  if ((currentStatus === null && ['draft', 'sent'].includes(status))
    || (currentStatus === 'draft' && status === 'sent')) return;
  throw invoiceError('Gutschriften lassen sich hier nur als Entwurf oder versendet führen. Rückzahlung und Verrechnung sind noch nicht verfügbar.', 409);
}

export function validateInvoiceHeader({ status, issueDate, dueDate, serviceDate, customerId, items }) {
  if (!statuses.has(status)) throw invoiceError('Ungültiger Rechnungsstatus.');
  if (!invoiceDateParts(issueDate) || !invoiceDateParts(dueDate)) throw invoiceError('Rechnungs- und Fälligkeitsdatum müssen gültige Datumswerte sein.');
  if (serviceDate !== undefined && serviceDate !== null && !invoiceDateParts(serviceDate)) throw invoiceError('Das Leistungsdatum muss ein gültiges Datum sein.');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(customerId))) throw invoiceError('Bitte einen gültigen Kunden auswählen.');
  if (status !== 'draft' && items.length === 0) throw invoiceError('Zum Ausstellen muss die Rechnung mindestens eine Position enthalten.');
}
