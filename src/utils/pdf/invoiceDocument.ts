/**
 * Rechnung und Gutschrift als PDF: Inhalt vorbereiten und zeichnen.
 *
 * Dieses Modul nutzt keine Browser-APIs. Der Browser verwendet es über
 * `pdfGenerator.ts`, der Server über `serverInvoicePdf.ts` und das daraus
 * erzeugte Bundle in `backend/utils/pdf/`. Änderungen hier ändern beide Wege;
 * danach `node scripts/build-server-pdf.mjs` ausführen.
 */

import { jsPDF } from 'jspdf';
import type { Company, Customer, Invoice } from '../../types';
import { formatCurrency, formatDate, getNumberLocale } from '../formatters';
import { calculateTaxBreakdown, checkHasDiscounts, hasOnlyZeroTaxRate } from './taxCalculations';
import { renderBusinessDocument } from './documentRenderer';
import type { PdfAmountLine, PdfDocumentModel, PdfField, PdfRenderOptions, PdfRenderSettings, PdfSurface, PdfTable } from './documentRenderer';
import { resolveDocumentTemplate } from '../documentTemplateProfiles';
import type { ResolvedDocumentTemplate } from '../documentTemplateProfiles';
import { getEffectivePaymentInformation } from '../paymentInformation';
import { buildServiceDatePdfField } from '../serviceDate';
import { getTerminology } from '../terminology';
import { invoiceTaxContext } from './xmlUtils';

export interface PDFOptions {
  format: 'pdf' | 'zugferd' | 'xrechnung';
  company: Company;
  customer: Customer;
  /**
   * Neudruck einer übernommenen Rechnung im aktuellen Layout. Nummer, Datum
   * und Beträge bleiben unverändert; das Dokument wird sichtbar als
   * Zweitschrift gekennzeichnet und ersetzt das Original nicht.
   */
  legacyReprint?: boolean;
}

export const LEGACY_REPRINT_TITLE = 'Kopie / Neudruck – kein Originalbeleg';
export const LEGACY_REPRINT_NOTICE = 'Diese Rechnung wurde aus einem anderen Programm übernommen und hier im aktuellen Layout neu gedruckt. '
  + 'Rechnungsnummer, Rechnungsdatum und gespeicherte Beträge werden unverändert aus den übernommenen Rechnungsdaten wiedergegeben. '
  + 'Maßgeblich bleibt das ursprünglich ausgestellte Dokument; diese Kopie / dieser Neudruck ist kein zweites Original und keine neue Rechnung. '
  + 'Positionen und Steuersätze können aus den übernommenen Daten rekonstruiert sein; für Einzelpositionen und Rundungen gilt das Original.';

function mergeCurrentInvoiceLayout(snapshotCompany: Company, currentCompany: Company): Company {
  const currentLayout = resolveDocumentTemplate(currentCompany, 'invoice');
  const layoutFields = {
    layout: currentLayout.layout,
    accentColor: currentLayout.accentColor,
    fontFamily: currentLayout.fontFamily,
    logoMode: currentLayout.logoMode,
    showPaymentInformation: currentLayout.showPaymentInformation,
    showFooter: currentLayout.showFooter,
  };
  const savedTemplates = snapshotCompany.documentTemplates || [];
  const snapshotSelectedIndex = savedTemplates.findIndex(template => template.documentType === 'invoice' && template.isDefault)
    >= 0
    ? savedTemplates.findIndex(template => template.documentType === 'invoice' && template.isDefault)
    : savedTemplates.findIndex(template => template.documentType === 'invoice');
  const documentTemplates = [...savedTemplates];

  if (snapshotSelectedIndex >= 0) {
    documentTemplates[snapshotSelectedIndex] = {
      ...documentTemplates[snapshotSelectedIndex],
      ...layoutFields,
      isDefault: true,
    };
  } else {
    documentTemplates.push({
      id: 'legacy-reprint-current-layout',
      documentType: 'invoice',
      name: currentLayout.name,
      isDefault: true,
      ...layoutFields,
    });
  }

  return { ...snapshotCompany, documentTemplates };
}

export const SMALL_BUSINESS_CLAUSE = 'Gemäß § 19 UStG wird keine Umsatzsteuer berechnet (Kleinunternehmerregelung).';
// Pflichtwortlaut nach § 14a Abs. 5 UStG; die Behandlung der Rechnung liefert den genauen Text (SO-104).
export const REVERSE_CHARGE_CLAUSE = 'Steuerschuldnerschaft des Leistungsempfängers (§ 13b UStG).';

export function renderSettings(template: ResolvedDocumentTemplate): PdfRenderSettings {
  return {
    design: template.layout,
    font: template.fontFamily,
    accentColor: template.accentColor,
    showLogo: template.logoMode !== 'none',
    showFooter: template.showFooter,
    showBankDetails: template.showPaymentInformation,
  };
}

export function documentFormatters(company: Company) {
  const locale = company.locale || 'de-DE';
  const quantityFormat = new Intl.NumberFormat(getNumberLocale(locale, company.numberFormat), { maximumFractionDigits: 3 });
  return {
    locale,
    money: (value: number) => formatCurrency(value, locale, company.numberFormat, company.currency),
    quantity: (value: number) => (Number.isFinite(value) ? quantityFormat.format(value) : ''),
    date: (value: Date | string) => formatDate(value, locale, company.dateFormat),
  };
}

/** Kundennummer und USt-IdNr. des Empfängers für den Informationsblock. */
export function customerMetaFields(company: Company, customer: Customer): PdfField[] {
  const terminology = getTerminology(company.terminologyProfile);
  return [
    customer.customerNumber ? { label: terminology.entity.numberShortLabel.replace(/:\s*$/, ''), value: customer.customerNumber } : null,
    customer.taxId ? { label: 'Ihre USt-IdNr.', value: customer.taxId } : null,
  ].filter((field): field is PdfField => Boolean(field));
}

export function itemColumns(showDiscounts: boolean): PdfTable['columns'] {
  return [
    { label: 'Pos.', width: 11 },
    { label: 'Beschreibung' },
    { label: 'Menge', width: 17, align: 'right' },
    { label: 'Einzelpreis', width: 25, align: 'right' },
    ...(showDiscounts ? [{ label: 'Rabatt', width: 19, align: 'right' as const }] : []),
    { label: 'MwSt.', width: 14, align: 'right' },
    { label: 'Gesamt', width: 27, align: 'right' },
  ];
}

export function taxLines(
  breakdown: Record<number, { taxAmount: number }>,
  totalTax: number,
  money: (value: number) => string,
): PdfAmountLine[] {
  const rates = Object.keys(breakdown)
    .filter(rate => Number(rate) > 0)
    .sort((a, b) => Number(a) - Number(b));
  const lines: PdfAmountLine[] = rates.map(rate => ({
    label: `MwSt. (${rate}%)`,
    value: money(breakdown[Number(rate)].taxAmount),
  }));
  if (rates.length > 1) lines.push({ label: 'MwSt. gesamt', value: money(totalTax) });
  return lines;
}

export type DocumentFontEmbedder = (pdf: jsPDF, family: ResolvedDocumentTemplate['fontFamily']) => Promise<void>;

/** Inhalt eines Dokuments samt aufgelöster Vorlage, bereit zum Zeichnen. */
export interface PreparedDocument {
  model: PdfDocumentModel;
  template: ResolvedDocumentTemplate;
  company: Company;
}

/**
 * Zeichnet ein vorbereitetes Dokument auf eine beliebige Fläche: jsPDF für
 * die Datei, eine Aufzeichnung für die sofortige Vorschau.
 */
export async function drawPreparedDocument(
  surface: PdfSurface,
  prepared: PreparedDocument,
  renderOptions?: PdfRenderOptions,
): Promise<void> {
  await renderBusinessDocument(surface, prepared.model, renderSettings(prepared.template), prepared.company, renderOptions);
}

/**
 * Erzeugt das PDF eines vorbereiteten Dokuments. Browser und Server nutzen
 * diese eine Stelle, damit beide dasselbe Dokument erzeugen. Die Schriften
 * kommen vom Aufrufer: im Browser über das Netz, auf dem Server aus dem Ordner.
 */
export async function outputDocument(prepared: PreparedDocument, embedFonts: DocumentFontEmbedder, renderOptions?: PdfRenderOptions): Promise<jsPDF> {
  const pdf = new jsPDF({ putOnlyUsedFonts: true, compress: true });
  await embedFonts(pdf, prepared.template.fontFamily);
  // Der PDF-Viewer zeigt sonst die technische Blob-ID als Dokumenttitel.
  pdf.setProperties({ title: [prepared.model.title, prepared.model.number].filter(Boolean).join(' '), creator: 'SoloOffice' });
  await drawPreparedDocument(pdf, prepared, renderOptions);
  return pdf;
}

/**
 * Löst Snapshot und Neudruck einer Rechnung auf. Ausgestellte Rechnungen
 * zeigen immer die beim Ausstellen eingefrorenen Firmen- und Empfängerdaten.
 */
export function resolveInvoiceDocumentOptions(invoice: Invoice, options: PDFOptions): { options: PDFOptions; isLegacyReprint: boolean } {
  const isLegacyReprint = invoice.origin === 'imported' && options.legacyReprint === true;
  if (isLegacyReprint && options.format !== 'pdf') {
    // Eine E-Rechnung aus einem Fremdbeleg zu erzeugen würde einen neuen,
    // steuerlich eigenständigen Datensatz vortäuschen.
    throw new Error('Für die Zweitschrift einer übernommenen Rechnung ist nur ein PDF möglich, keine E-Rechnung.');
  }
  if (isLegacyReprint && invoice.documentSnapshot?.version !== 1) {
    throw new Error('Für den Neudruck fehlt der historische Firmen- und Empfänger-Snapshot. Bitte verwenden Sie das Originaldokument.');
  }
  if (invoice.documentSnapshot?.version === 1) {
    const snapshotCompany = invoice.documentSnapshot.company;
    return {
      isLegacyReprint,
      options: {
        ...options,
        company: isLegacyReprint ? mergeCurrentInvoiceLayout(snapshotCompany, options.company) : snapshotCompany,
        customer: invoice.documentSnapshot.customer,
      },
    };
  }
  return { options, isLegacyReprint };
}

/** Inhalt einer Rechnung oder Gutschrift; Snapshot und Neudruck sind bereits aufgelöst. */
export function prepareInvoiceDocument(invoice: Invoice, options: PDFOptions, isLegacyReprint = false): PreparedDocument {
  const { company, customer } = options;
  const format = documentFormatters(company);
  const terminology = getTerminology(company.terminologyProfile);
  const template = resolveDocumentTemplate(company, 'invoice');
  const isCreditNote = invoice.documentType === 'credit_note';

  const issueDate = new Date(invoice.issueDate);
  const dueDate = new Date(invoice.dueDate);
  const isImmediatePayment = Math.ceil((dueDate.getTime() - issueDate.getTime()) / (1000 * 3600 * 24)) <= 0;
  const serviceDate = buildServiceDatePdfField(invoice, format.locale, company.dateFormat);

  // === POSITIONEN ===
  const showDiscounts = company.discountsEnabled !== false && checkHasDiscounts(invoice.items);
  const sortedItems = [...invoice.items].sort((a, b) => (a.order || 0) - (b.order || 0));
  const rows = sortedItems.map((item, index) => {
    let description = item.description;
    // Der Importplan legt bei Datensätzen ohne Einzelpositionen eine
    // Sammelposition an. Im Neudruck muss erkennbar bleiben, dass dies keine
    // überlieferte Einzelposition ist.
    if (isLegacyReprint && description.toLocaleLowerCase().startsWith(`rechnung ${invoice.invoiceNumber}`.toLocaleLowerCase())) {
      description = 'Importierter Gesamtbetrag – keine Einzelpositionen überliefert';
    }
    if (item.jobNumber) {
      description = `${description} (${terminology.work.singular}: ${item.jobNumber})`;
    }
    const discountAmount = item.discountAmount || 0;
    const discount = discountAmount > 0
      ? (item.discountType === 'percentage' ? `${item.discountValue}%` : format.money(item.discountValue || 0))
      : '–';
    const itemTotal = isLegacyReprint && Number.isFinite(item.total)
      ? item.total
      : (item.quantity * item.unitPrice) - discountAmount;
    return [
      String(index + 1),
      description,
      format.quantity(item.quantity),
      format.money(item.unitPrice),
      ...(showDiscounts ? [discount] : []),
      `${item.taxRate}%`,
      format.money(itemTotal),
    ];
  });

  // === SUMMEN ===
  const itemDiscountAmount = invoice.items?.reduce((sum, item) => sum + (item.discountAmount || 0), 0) || 0;
  const globalDiscountAmount = invoice.globalDiscountAmount || 0;
  const totalLines: PdfAmountLine[] = [{ label: 'Zwischensumme', value: format.money(invoice.subtotal) }];
  if (itemDiscountAmount !== 0) totalLines.push({ label: 'Artikelrabatte', value: format.money(-itemDiscountAmount), tone: 'negative' });
  if (globalDiscountAmount !== 0) totalLines.push({ label: 'Gesamtrabatt', value: format.money(-globalDiscountAmount), tone: 'negative' });
  if (itemDiscountAmount !== 0 || globalDiscountAmount !== 0) {
    totalLines.push({ label: 'Nettobetrag', value: format.money(invoice.subtotal - itemDiscountAmount - globalDiscountAmount) });
  }
  if (isLegacyReprint) {
    // Für eine Zweitschrift werden keine Steuerbeträge aus Positionen
    // nachgerechnet: ausgewiesen wird ausschließlich der gespeicherte Importwert.
    if (Number(invoice.taxAmount) !== 0) totalLines.push({ label: 'Steuerbetrag', value: format.money(invoice.taxAmount) });
  } else {
    totalLines.push(...taxLines(calculateTaxBreakdown(invoice.items, invoice), invoice.taxAmount, format.money));
  }

  // === ZAHLUNG ===
  const paymentInfo = getEffectivePaymentInformation(company);
  const paymentTerms = template.paymentTerms || paymentInfo.paymentTerms;
  const prepaid = invoice.prepaidOn ? `Der Betrag ist bereits bezahlt (${format.date(`${String(invoice.prepaidOn).slice(0, 10)}T12:00:00`)}). Bitte nicht überweisen.` : '';
  const payment: PdfDocumentModel['payment'] = !prepaid && template.showPaymentInformation && paymentInfo.bankAccount
    ? {
        heading: 'Zahlungsinformationen',
        emphasis: isImmediatePayment ? company.immediatePaymentClause : undefined,
        intro: paymentTerms || 'Bitte überweisen Sie den Betrag auf folgendes Konto:',
        fields: [
          { label: 'Kontoinhaber', value: paymentInfo.accountHolder || company.name },
          { label: 'IBAN', value: paymentInfo.bankAccount },
          ...(paymentInfo.bic ? [{ label: 'BIC', value: paymentInfo.bic }] : []),
          ...(paymentInfo.bankName ? [{ label: 'Bank', value: paymentInfo.bankName }] : []),
          { label: 'Verwendungszweck', value: invoice.invoiceNumber },
        ],
      }
    : undefined;

  const documentNotes = [
    invoice.referenceInvoiceNumber ? `Bezug zur Rechnung: ${invoice.referenceInvoiceNumber}` : '',
    invoice.creditNoteReason ? `Grund: ${invoice.creditNoteReason}` : '',
    invoice.notes || '',
  ].filter(Boolean).join('\n');

  const model: PdfDocumentModel = {
    title: isCreditNote ? 'Gutschrift' : 'Rechnung',
    number: invoice.invoiceNumber,
    meta: [
      { label: isCreditNote ? 'Gutschrift-Nr.' : 'Rechnungs-Nr.', value: invoice.invoiceNumber },
      { label: 'Datum', value: format.date(invoice.issueDate) },
      { label: serviceDate.label.replace(/:\s*$/, ''), value: serviceDate.value },
      ...(prepaid ? [] : [{ label: 'Fällig am', value: isImmediatePayment ? 'sofort' : format.date(invoice.dueDate) }]),
      ...customerMetaFields(company, customer),
    ],
    recipient: customer,
    // Kennzeichnung der Zweitschrift unmittelbar unter dem Kopf: Sie darf
    // nicht zu überlesen sein und steht deshalb vor dem Einleitungstext.
    notice: isLegacyReprint ? { title: LEGACY_REPRINT_TITLE, text: LEGACY_REPRINT_NOTICE } : undefined,
    intro: template.introText,
    table: { columns: itemColumns(showDiscounts), rows },
    totals: { lines: totalLines, grand: { label: 'Gesamtbetrag', value: format.money(invoice.total) } },
    clauses: !isLegacyReprint && hasOnlyZeroTaxRate(invoice.items)
      ? [company.isSmallBusiness ? SMALL_BUSINESS_CLAUSE : invoiceTaxContext(invoice, customer, false).clause || REVERSE_CHARGE_CLAUSE]
      : [],
    notes: documentNotes ? { heading: 'Anmerkungen', text: documentNotes } : undefined,
    payment,
    // Ohne Bankverbindung stehen die Zahlungsbedingungen als eigener Absatz.
    texts: [prepaid || (template.showPaymentInformation && !payment ? paymentTerms || '' : ''), template.closingText || ''],
  };

  return { model, template, company };
}
