// Rechnungen und Gutschriften als PDF auf dem Server (SO-93).
//
// Gezeichnet wird mit demselben Code wie im Browser (siehe
// utils/pdf/invoicePdfRenderer.generated.js). Grundlage sind ausschließlich die
// beim Ausstellen eingefrorenen Firmen- und Empfängerdaten der Rechnung.
import { createHash } from 'node:crypto';
import { findInvoiceById } from '../queries/invoiceQueries.js';
import { renderInvoicePdf } from '../utils/pdf/invoicePdfRenderer.generated.js';
import { loadServerPdfImage } from '../utils/pdf/pdfImage.js';
import { embedServerFonts } from '../utils/pdf/pdfFonts.js';

function notFound() {
  const error = new Error('Rechnung nicht gefunden.');
  error.statusCode = 404;
  error.code = 'invoice_not_found';
  return error;
}

/**
 * Erzeugt das PDF aus einer Rechnung in der Form, die `findInvoiceById`
 * liefert. Die Daten laufen vorher einmal durch JSON, damit der Renderer genau
 * das sieht, was der Browser über die API erhält (etwa Datumswerte als Text).
 */
export async function renderInvoiceRecordPdf(invoice) {
  const apiShape = JSON.parse(JSON.stringify(invoice));
  const bytes = Buffer.from(await renderInvoicePdf(apiShape, loadServerPdfImage, embedServerFonts));
  return {
    bytes,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    fileName: `${apiShape.invoiceNumber || (apiShape.documentType === 'credit_note' ? 'Gutschrift' : 'Rechnung')}.pdf`,
    contentType: 'application/pdf',
  };
}

/** Lädt die Rechnung im aktuellen Workspace-Kontext und erzeugt ihr PDF. */
export async function renderStoredInvoicePdf(invoiceId) {
  const invoice = await findInvoiceById(invoiceId);
  if (!invoice) throw notFound();
  return renderInvoiceRecordPdf(invoice);
}
