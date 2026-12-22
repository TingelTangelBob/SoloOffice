import { extractInvoiceXml } from './incomingPdf.js';
import { readInvoiceFields } from './incomingXml.js';
import { PDF, XML, resolveStoredContentType } from '../utils/fileTypes.js';

const MAX_SIZE = 10 * 1024 * 1024;

function normaliseDate(value) {
  const compact = value.replace(/-/g, '');
  if (!/^\d{8}$/.test(compact)) return null;
  const date = `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}`;
  const parsed = new Date(date);
  return compact.startsWith('0000') || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date ? null : date;
}

function normaliseAmount(value) {
  if (!value) return null;
  const amount = Number(value.replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(amount) ? amount : null;
}

export function parseIncomingXml(buffer) {

  let fields;
  try {
    fields = readInvoiceFields(buffer);
  } catch {
    return { error: 'Keine gültige Rechnungs-XML gefunden. Bitte eine XRechnung oder eine CII-Datei verwenden.' };
  }
  const { format, invoiceNumber, supplierTaxId, buyerReference } = fields;
  const supplierName = fields.supplierName || fields.tradingName;
  const issueDate = normaliseDate(fields.issueDate || '');
  const currency = fields.currency?.toUpperCase();
  const grossAmount = normaliseAmount(fields.grossAmount || fields.payableAmount);
  if (invoiceNumber?.length > 255 || supplierName?.length > 255 || supplierTaxId?.length > 100 ||
      buyerReference?.length > 255 || (currency && !/^[A-Z]{3}$/.test(currency)) || Math.abs(grossAmount) >= 1e12) {
    return { error: 'Die Rechnungsdaten enthalten ungültige oder zu lange Feldwerte.' };
  }
  const missing = [
    !invoiceNumber && 'Rechnungsnummer',
    !issueDate && 'Rechnungsdatum',
    !currency && 'Währung',
  ].filter(Boolean);
  const validationError = missing.length ? `Pflichtfelder fehlen: ${missing.join(', ')}.` : null;

  return {
    format,
    invoiceNumber: invoiceNumber || null,
    issueDate,
    currency: currency || null,
    supplierName: supplierName || null,
    supplierTaxId: supplierTaxId || null,
    buyerReference: buyerReference || null,
    grossAmount,
    validationError,
    extractedData: {
      invoiceNumber: invoiceNumber || undefined,
      issueDate: issueDate || undefined,
      currency: currency || undefined,
      supplierName: supplierName || undefined,
      supplierTaxId: supplierTaxId || undefined,
      buyerReference: buyerReference || undefined,
      grossAmount: grossAmount ?? undefined,
    },
  };
}

export async function prepareIncomingInvoice(body) {
  const filename = String(body?.filename || '').trim();
  const pdf = /\.pdf$/i.test(filename);
  if (filename.length > 255 || !/\.(xml|pdf)$/i.test(filename)) {
    return { error: 'Bitte eine XML-Datei oder ein ZUGFeRD-PDF mit höchstens 255 Zeichen im Dateinamen wählen.' };
  }
  const expected = pdf ? PDF : XML;
  const declared = String(body.contentType || expected).toLowerCase();
  const encoded = String(body.content || '').replace(/^data:[^;]+;base64,/, '').replace(/\s/g, '');
  if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return { error: 'Die Datei konnte nicht gelesen werden.' };
  const buffer = Buffer.from(encoded, 'base64');
  if (!buffer.length || buffer.length > MAX_SIZE) return { error: 'Die E-Rechnung darf höchstens 10 MB groß sein.' };
  const storedContentType = resolveStoredContentType(buffer, declared, 'eInvoice');
  if (storedContentType !== expected || (declared !== expected && (pdf || declared !== 'text/xml'))) {
    return { error: 'Dateityp und Inhalt stimmen nicht überein. Bitte eine XML-Datei oder ein ZUGFeRD-PDF wählen.' };
  }

  const { xml, error } = pdf ? await extractInvoiceXml(buffer) : { xml: buffer };
  if (error) return { error };
  if (xml.length > MAX_SIZE || resolveStoredContentType(xml, XML, 'eInvoice') !== XML) {
    return { error: 'Die Rechnungs-XML ist ungültig oder größer als 10 MB.' };
  }
  const parsed = parseIncomingXml(xml);
  if (parsed.error) return { error: parsed.error };
  // Persist and hash the exact uploaded bytes, including all PDF attachments.
  return { filename, storedContentType, buffer, parsed };
}
