/**
 * PDF Generator - Main entry point
 * Refactored for better maintainability and organization
 */

import { apiService } from '../services/api';
import { Invoice, JobEntry, Quote, Company, Customer } from '../types';
import { formatTime } from './formatters';

import {
  calculateTaxBreakdown,
  calculateJobTaxBreakdown,
  checkHasDiscounts,
  hasOnlyZeroTaxRate
} from './pdf/taxCalculations';
import { embedDocumentFonts } from './pdf/documentFonts';
import type { PdfAmountLine, PdfDocumentModel } from './pdf/documentRenderer';
import { generateXRechnungXML } from './pdf/xrechnungGenerator';
import { embedZUGFeRDXMLIntoPDF } from './pdf/zugferdGenerator';
import { resolveDocumentTemplate, getReminderTemplateText } from './documentTemplateProfiles';
import { getEffectivePaymentInformation } from './paymentInformation';
import { getTerminology } from './terminology';
import { downloadBlob } from './blobUtils';
import { reminderClaimFor } from './reminderClaimView';
import { describeInterest } from '../../backend/shared/reminderClaim.js';
import {
  REVERSE_CHARGE_CLAUSE,
  SMALL_BUSINESS_CLAUSE,
  customerMetaFields,
  documentFormatters,
  itemColumns,
  outputDocument as outputDocumentWith,
  prepareInvoiceDocument,
  resolveInvoiceDocumentOptions,
  taxLines,
  type PDFOptions,
  type PreparedDocument,
} from './pdf/invoiceDocument';

// Export types for external use
export type { PDFOptions, PreparedDocument };
export { drawPreparedDocument, prepareInvoiceDocument } from './pdf/invoiceDocument';

export interface JobPDFOptions {
  company: Company;
  customer: Customer;
}

export interface QuotePDFOptions {
  company: Company;
  customer: Customer;
}

export { downloadBlob };

/**
 * Original einer übernommenen Rechnung. Für Rechnungen aus einem anderen
 * Programm ist das hinterlegte Original maßgeblich; ein eigenes Dokument
 * entsteht nur als ausdrücklich gekennzeichnete Zweitschrift.
 */
export async function loadImportedInvoiceOriginal(invoice: Invoice): Promise<{ blob: Blob; name: string }> {
  if (!invoice.hasOriginalDocument) {
    throw new Error(`Für die übernommene Rechnung ${invoice.invoiceNumber} ist kein Original hinterlegt. Bitte das Original-PDF an der Rechnung hinterlegen.`);
  }
  const document = await apiService.getInvoiceOriginalDocument(invoice.id);
  const binary = atob(document.content);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return { blob: new Blob([bytes], { type: document.contentType }), name: document.name };
}

const outputDocument = (prepared: PreparedDocument, requireEmbeddedFonts = false) =>
  outputDocumentWith(prepared, (pdf, family) => embedDocumentFonts(pdf, family, requireEmbeddedFonts));

/**
 * Generate Invoice PDF
 */
export async function generateInvoicePDF(invoice: Invoice, options: PDFOptions): Promise<Blob> {
  if (invoice.origin === 'imported' && options.legacyReprint !== true) {
    return (await loadImportedInvoiceOriginal(invoice)).blob;
  }
  const resolved = resolveInvoiceDocumentOptions(invoice, options);
  // For XRechnung format, generate XML instead of PDF
  if (resolved.options.format === 'xrechnung') {
    return generateXRechnungXML(invoice, resolved.options);
  }

  const pdf = await outputDocument(prepareInvoiceDocument(invoice, resolved.options, resolved.isLegacyReprint), resolved.options.format === 'zugferd');

  // === EMBED ZUGFERD XML ===
  if (resolved.options.format === 'pdf') return pdf.output('blob');
  return await embedZUGFeRDXMLIntoPDF(pdf.output('arraybuffer'), invoice, resolved.options);
}

/**
 * Generate Job PDF
 */
export async function generateJobPDF(job: JobEntry, options: JobPDFOptions): Promise<Blob> {
  return (await outputDocument(prepareJobDocument(job, options))).output('blob');
}

export function prepareJobDocument(job: JobEntry, options: JobPDFOptions): PreparedDocument {
  const { company, customer } = options;
  const format = documentFormatters(company);
  const terminology = getTerminology(company.terminologyProfile);
  const template = resolveDocumentTemplate(company, 'orderConfirmation');
  const taxRateOf = (rate: number | undefined | null) => (company.isSmallBusiness ? 0 : (rate != null ? rate : 19));

  const timeEntries = job.timeEntries && job.timeEntries.length > 0
    ? job.timeEntries
    : [{ description: 'Arbeitsleistung', hoursWorked: job.hoursWorked, hourlyRate: job.hourlyRate, taxRate: 19 }];
  const rows: string[][] = [
    ...timeEntries.map(entry => [
      entry.description || 'Arbeitsleistung',
      `${format.quantity(entry.hoursWorked)} Std.`,
      format.money(entry.hourlyRate),
      `${taxRateOf(entry.taxRate)}%`,
      format.money(entry.hoursWorked * entry.hourlyRate),
    ]),
    ...(job.materials || []).map(material => [
      material.description,
      [format.quantity(material.quantity), material.unit].filter(Boolean).join(' '),
      format.money(material.unitPrice),
      `${taxRateOf(material.taxRate)}%`,
      format.money(material.quantity * material.unitPrice),
    ]),
  ].map((row, index) => [String(index + 1), ...row]);

  const taxBreakdown = calculateJobTaxBreakdown(job, company.isSmallBusiness);
  const subtotal = Object.values(taxBreakdown).reduce((sum, breakdown) => sum + breakdown.taxableAmount, 0);
  const totalTaxAmount = Object.values(taxBreakdown).reduce((sum, breakdown) => sum + breakdown.taxAmount, 0);

  const statusLabel = job.status === 'completed' ? 'Abgeschlossen' : job.status === 'in-progress' ? 'In Bearbeitung' : 'Offen';
  const executionAddress = job.customerAddress?.split('\n').map(line => line.trim()).filter(Boolean).join(', ');

  const model: PdfDocumentModel = {
    title: terminology.work.confirmationLabel,
    number: job.jobNumber,
    meta: [
      { label: terminology.work.numberShortLabel.replace(/:\s*$/, ''), value: job.jobNumber },
      { label: 'Datum', value: format.date(job.date) },
      { label: 'Status', value: statusLabel },
      ...customerMetaFields(company, customer),
    ],
    recipient: customer,
    intro: template.introText,
    blocks: [
      ...(executionAddress ? [{ heading: 'Ausführungsort', text: executionAddress }] : []),
      ...(job.description ? [{ heading: terminology.work.descriptionLabel, text: job.description }] : []),
    ],
    table: {
      columns: [
        { label: 'Pos.', width: 11 },
        { label: 'Beschreibung' },
        { label: 'Menge', width: 22, align: 'right' },
        { label: 'Einzelpreis', width: 25, align: 'right' },
        { label: 'MwSt.', width: 14, align: 'right' },
        { label: 'Gesamt', width: 27, align: 'right' },
      ],
      rows,
    },
    totals: {
      lines: [
        { label: 'Nettobetrag', value: format.money(subtotal) },
        ...taxLines(taxBreakdown, totalTaxAmount, format.money),
      ],
      grand: { label: 'Gesamtbetrag', value: format.money(subtotal + totalTaxAmount) },
    },
    clauses: company.isSmallBusiness || totalTaxAmount === 0
      ? [company.isSmallBusiness ? SMALL_BUSINESS_CLAUSE : REVERSE_CHARGE_CLAUSE]
      : [],
    notes: job.notes ? { heading: 'Anmerkungen', text: job.notes } : undefined,
    texts: [template.paymentTerms || '', template.closingText || ''],
    signature: job.signature
      ? {
          heading: terminology.entity.signatureLabel,
          lines: [
            `${terminology.entity.singular}: ${job.signature.customerName}`,
            `Unterschrieben am: ${format.date(job.signature.signedAt)} ${formatTime(job.signature.signedAt, format.locale, company.timeFormat)}`,
          ],
          image: job.signature.signatureData?.startsWith('data:image/') ? job.signature.signatureData : undefined,
        }
      : undefined,
  };

  return { model, template, company };
}

/**
 * Generate Quote PDF
 */
export async function generateQuotePDF(quote: Quote, options: QuotePDFOptions): Promise<Blob> {
  return (await outputDocument(prepareQuoteDocument(quote, options))).output('blob');
}

export function prepareQuoteDocument(quote: Quote, options: QuotePDFOptions): PreparedDocument {
  const { company, customer } = options;
  const format = documentFormatters(company);
  const template = resolveDocumentTemplate(company, 'quote');

  const showDiscounts = company.discountsEnabled !== false && checkHasDiscounts(quote.items);
  const sortedItems = [...quote.items].sort((a, b) => (a.order || 0) - (b.order || 0));
  const rows = sortedItems.map((item, index) => {
    const discountAmount = item.discountAmount || 0;
    const discount = discountAmount > 0
      ? (item.discountType === 'percentage' ? `${item.discountValue}%` : format.money(item.discountValue || 0))
      : '–';
    return [
      String(index + 1),
      item.description,
      format.quantity(item.quantity),
      format.money(item.unitPrice),
      ...(showDiscounts ? [discount] : []),
      `${item.taxRate}%`,
      format.money((item.quantity * item.unitPrice) - discountAmount),
    ];
  });

  const itemDiscountAmount = quote.items?.reduce((sum, item) => sum + (item.discountAmount || 0), 0) || 0;
  const globalDiscountAmount = quote.globalDiscountAmount || 0;
  const totalLines: PdfAmountLine[] = [{ label: 'Zwischensumme', value: format.money(quote.subtotal) }];
  if (itemDiscountAmount > 0) totalLines.push({ label: 'Artikelrabatte', value: `-${format.money(itemDiscountAmount)}`, tone: 'negative' });
  if (globalDiscountAmount > 0) totalLines.push({ label: 'Gesamtrabatt', value: `-${format.money(globalDiscountAmount)}`, tone: 'negative' });
  if (itemDiscountAmount > 0 || globalDiscountAmount > 0) {
    totalLines.push({ label: 'Nettobetrag', value: format.money(quote.subtotal - itemDiscountAmount - globalDiscountAmount) });
  }
  totalLines.push(...taxLines(calculateTaxBreakdown(quote.items, {
    id: quote.id,
    taxAmount: quote.taxAmount,
    total: quote.total,
    globalDiscountType: quote.globalDiscountType,
    globalDiscountValue: quote.globalDiscountValue,
    globalDiscountAmount: quote.globalDiscountAmount,
  }), quote.taxAmount, format.money));

  const model: PdfDocumentModel = {
    title: 'Angebot',
    number: quote.quoteNumber,
    meta: [
      { label: 'Angebots-Nr.', value: quote.quoteNumber },
      { label: 'Datum', value: format.date(quote.issueDate) },
      { label: 'Gültig bis', value: format.date(quote.validUntil) },
      ...customerMetaFields(company, customer),
    ],
    recipient: customer,
    intro: template.introText,
    table: { columns: itemColumns(showDiscounts), rows },
    totals: { lines: totalLines, grand: { label: 'Gesamtbetrag', value: format.money(quote.total) } },
    clauses: company.isSmallBusiness && hasOnlyZeroTaxRate(quote.items) ? [SMALL_BUSINESS_CLAUSE] : [],
    notes: quote.notes ? { heading: 'Anmerkungen', text: quote.notes } : undefined,
    texts: [template.paymentTerms || '', template.closingText || ''],
  };

  return { model, template, company };
}

/**
 * Generate Reminder PDF
 */
export async function generateReminderPDF(
  invoice: Invoice,
  stage: 1 | 2 | 3,
  reminderText: string,
  _fee: number,
  options: PDFOptions
): Promise<Blob> {
  return (await outputDocument(prepareReminderDocument(invoice, stage, reminderText, options))).output('blob');
}

export function prepareReminderDocument(
  invoice: Invoice,
  stage: 1 | 2 | 3,
  reminderText: string,
  options: PDFOptions,
): PreparedDocument {
  const { company, customer } = options;
  const format = documentFormatters(company);
  const template = resolveDocumentTemplate(company, 'reminder');

  const claim = reminderClaimFor(company, invoice, customer, stage);
  const paidAmountValue = Math.min(
    Number(invoice.total || 0),
    Math.max(0, Number(invoice.paidAmount ?? (invoice.status === 'paid' ? invoice.total : 0))),
  );

  // Aufstellung immer vollständig: Mahngebühren auch bei 0,00 (dann wird keine erhoben), Zinsen nur wenn aktiviert.
  const totalLines: PdfAmountLine[] = [{ label: 'Rechnungsbetrag', value: format.money(invoice.total) }];
  if (paidAmountValue > 0) totalLines.push({ label: 'Bereits bezahlt', value: `- ${format.money(paidAmountValue)}`, tone: 'positive' });
  totalLines.push({ label: 'Offener Rechnungsbetrag', value: format.money(claim.outstanding) });
  totalLines.push({ label: 'Mahngebühren', value: format.money(claim.fee) });
  if (claim.interestEnabled) totalLines.push({ label: `Verzugszinsen (${describeInterest(claim)})`, value: format.money(claim.interest) });

  const paymentInfo = getEffectivePaymentInformation(company);
  const model: PdfDocumentModel = {
    title: `${stage}. Mahnung`,
    number: `zu Rechnung ${invoice.invoiceNumber}`,
    meta: [
      { label: 'Rechnungs-Nr.', value: invoice.invoiceNumber },
      { label: 'Mahndatum', value: format.date(new Date()) },
      { label: 'Fällig war', value: format.date(invoice.dueDate) },
      ...customerMetaFields(company, customer),
    ],
    recipient: customer,
    intro: getReminderTemplateText(template, stage, reminderText),
    table: {
      columns: [
        { label: 'Rechnung' },
        { label: 'Rechnungsdatum', width: 34 },
        { label: 'Fällig am', width: 30 },
        { label: 'Betrag', width: 32, align: 'right' },
      ],
      rows: [[invoice.invoiceNumber, format.date(invoice.issueDate), format.date(invoice.dueDate), format.money(invoice.total)]],
    },
    totals: {
      lines: totalLines,
      grand: { label: 'Gesamtforderung', value: format.money(claim.total) },
    },
    payment: template.showPaymentInformation
      ? {
          heading: 'Zahlungsinformationen',
          fields: [
            ...(paymentInfo.bankAccount ? [{ label: 'Kontoinhaber', value: paymentInfo.accountHolder || company.name }] : []),
            ...(paymentInfo.bankAccount ? [{ label: 'IBAN', value: paymentInfo.bankAccount }] : []),
            ...(paymentInfo.bic ? [{ label: 'BIC', value: paymentInfo.bic }] : []),
            { label: 'Verwendungszweck', value: invoice.invoiceNumber },
          ],
        }
      : undefined,
  };

  return { model, template, company };
}
