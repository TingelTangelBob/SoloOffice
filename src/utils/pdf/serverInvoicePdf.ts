/**
 * Einstieg für den Server: Rechnung oder Gutschrift ohne Browser als PDF.
 *
 * Aus dieser Datei erzeugt `scripts/build-server-pdf.mjs` das Bundle
 * `backend/utils/pdf/invoicePdfRenderer.generated.js`. Gezeichnet wird mit
 * demselben Code wie im Browser (`invoiceDocument.ts`); nur Bildleser
 * und Schriften kommen vom Server, weil es dort weder Canvas noch Webserver gibt.
 */

import type { Invoice } from '../../types';
import type { PdfImageLoader } from './documentRenderer';
import { outputDocument, prepareInvoiceDocument, resolveInvoiceDocumentOptions, type DocumentFontEmbedder } from './invoiceDocument';

export class InvoicePdfError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'InvoicePdfError';
    this.code = code;
  }
}

/**
 * Erwartet die Rechnung in der Form, die auch die API ausliefert. Gezeichnet
 * wird ausschließlich mit dem beim Ausstellen eingefrorenen Snapshot.
 */
export async function renderInvoicePdf(invoice: Invoice, loadImage: PdfImageLoader, embedFonts: DocumentFontEmbedder): Promise<Uint8Array> {
  if (invoice.origin === 'imported') {
    throw new InvoicePdfError('imported_invoice', 'Für übernommene Rechnungen gilt das hinterlegte Original.');
  }
  const snapshot = invoice.documentSnapshot;
  if (snapshot?.version !== 1) {
    throw new InvoicePdfError('snapshot_missing', 'Der Rechnung fehlen die eingefrorenen Firmen- und Empfängerdaten.');
  }
  const { options, isLegacyReprint } = resolveInvoiceDocumentOptions(invoice, {
    format: 'pdf',
    company: snapshot.company,
    customer: snapshot.customer,
  });
  const pdf = await outputDocument(prepareInvoiceDocument(invoice, options, isLegacyReprint), embedFonts, {
    loadImage,
    strictImages: true,
  });
  return new Uint8Array(pdf.output('arraybuffer'));
}
