// Rechnungs-PDF auf dem Server (SO-93): echtes jsPDF, Logos aus Data-URLs.
// Dass Server und Browser dasselbe Dokument zeichnen, prüft
// test/frontend/serverInvoicePdf.test.mjs im Frontend-Build.
import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { renderInvoiceRecordPdf } from '../services/invoicePdfService.js';
import { loadServerPdfImage, PdfImageError } from '../utils/pdf/pdfImage.js';

const JPEG_4X2 = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAYABgAAD/4QCARXhpZgAATU0AKgAAAAgABAEaAAUAAAABAAAAPgEbAAUAAAABAAAARgEoAAMAAAABAAIAAIdpAAQAAAABAAAATgAAAAAAAABgAAAAAQAAAGAAAAABAAOgAQADAAAAAQABAACgAgAEAAAAAQAAAASgAwAEAAAAAQAAAAIAAAAA/+0AOFBob3Rvc2hvcCAzLjAAOEJJTQQEAAAAAAAAOEJJTQQlAAAAAAAQ1B2M2Y8AsgTpgAmY7PhCfv/AABEIAAIABAMBIgACEQEDEQH/xAAfAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgv/xAC1EAACAQMDAgQDBQUEBAAAAX0BAgMABBEFEiExQQYTUWEHInEUMoGRoQgjQrHBFVLR8CQzYnKCCQoWFxgZGiUmJygpKjQ1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4eLj5OXm5+jp6vHy8/T19vf4+fr/xAAfAQADAQEBAQEBAQEBAAAAAAAAAQIDBAUGBwgJCgv/xAC1EQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2wBDAAkJCQkJCRAJCRAWEBAQFh4WFhYWHiYeHh4eHiYuJiYmJiYmLi4uLi4uLi43Nzc3NzdAQEBAQEhISEhISEhISEj/2wBDAQsMDBIREh8RER9LMyozS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0v/3QAEAAH/2gAMAwEAAhEDEQA/APa4v4v941NUMX8X+8amqhH/2Q==';
const GIF_1X1 = 'data:image/gif;base64,R0lGODdhAQABAJEAAAAAAA8+fP///wAAACH5BAkAAAMALAAAAAABAAEAAAICXAEAOw==';

function crc32(bytes) {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (~crc) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])));
  return Buffer.concat([head, data, crc]);
}

/** Echtes RGB-PNG in der gewünschten Größe, ohne Bildbibliothek. */
function pngDataUrl(width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height, 0x80);
  for (let row = 0; row < height; row += 1) rows[row * (width * 3 + 1)] = 0;
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

const company = {
  name: 'Beispiel GbR', address: 'Musterstraße 1', postalCode: '12345', city: 'Musterstadt', country: 'Deutschland',
  email: 'info@example.test', locale: 'de-DE', currency: 'EUR', dateFormat: 'DD.MM.YYYY', isSmallBusiness: true,
  paymentInformation: { accountHolder: 'Beispiel GbR', bankAccount: 'DE02120300000000202051' }, documentTemplates: [],
};
const customer = { id: 'c-1', name: 'Kim Beispiel', address: 'Testweg 1', postalCode: '12345', city: 'Musterstadt', country: 'Deutschland' };

// So liefert findInvoiceById eine Rechnung: Datumswerte als Date aus PostgreSQL.
function storedInvoice(snapshotCompany = company) {
  return {
    id: 'invoice-1', invoiceNumber: 'SHOP-2026-001', documentType: 'invoice', origin: 'solooffice', status: 'sent',
    issueDate: new Date('2026-12-14T00:00:00Z'), dueDate: new Date('2026-12-14T00:00:00Z'), serviceDate: null,
    items: [{ id: 'a', description: 'Schild aus Holz', quantity: 2, unitPrice: 22.5, taxRate: 0, order: 1 }],
    subtotal: 45, taxAmount: 0, total: 45,
    documentSnapshot: { version: 1, capturedAt: '2026-12-14T00:00:00Z', company: snapshotCompany, customer },
  };
}

test('Bildleser: Maße aus PNG und JPEG, andere Formate abgelehnt', async () => {
  const png = await loadServerPdfImage(pngDataUrl(7, 3));
  assert.deepEqual([png.format, png.width, png.height], ['PNG', 7, 3]);
  const jpeg = await loadServerPdfImage(JPEG_4X2);
  assert.deepEqual([jpeg.format, jpeg.width, jpeg.height], ['JPEG', 4, 2]);
  // Die Angabe in der Data-URL zählt nicht, nur der Inhalt.
  const mislabeled = await loadServerPdfImage(JPEG_4X2.replace('image/jpeg', 'image/png'));
  assert.equal(mislabeled.format, 'JPEG');
  assert.match(mislabeled.source, /^data:image\/jpeg;base64,/);

  for (const source of [GIF_1X1, 'data:image/svg+xml;base64,PHN2Zy8+', 'https://example.test/logo.png', '', 'data:image/png;base64,AAAA']) {
    await assert.rejects(loadServerPdfImage(source), error => error instanceof PdfImageError && error.code === 'logo_unsupported', source);
  }
});

test('Server-PDF aus einer gespeicherten Rechnung', async () => {
  const pdf = await renderInvoiceRecordPdf(storedInvoice());
  const text = pdf.bytes.toString('latin1');
  assert.equal(text.slice(0, 5), '%PDF-');
  assert.equal(pdf.fileName, 'SHOP-2026-001.pdf');
  assert.equal(pdf.contentType, 'application/pdf');
  assert.match(pdf.sha256, /^[0-9a-f]{64}$/);
  // Der Fließtext steht komprimiert mit eingebetteten Schriften im PDF, der Titel lesbar in den Metadaten.
  assert.match(text, /SHOP-2026-001/);
  assert.match(text, /\/FontFile2/);
  assert.doesNotMatch(text, /\/Subtype \/Image/);
});

test('Server-PDF bettet PNG- und JPEG-Logos ein und bricht bei anderen Formaten ab', async () => {
  const withPng = (await renderInvoiceRecordPdf(storedInvoice({ ...company, logo: pngDataUrl(40, 10) }))).bytes.toString('latin1');
  assert.match(withPng, /\/Subtype \/Image/);
  assert.match(withPng, /\/Width 40\b/);
  const withJpeg = (await renderInvoiceRecordPdf(storedInvoice({ ...company, logo: JPEG_4X2 }))).bytes.toString('latin1');
  assert.match(withJpeg, /\/DCTDecode/);
  await assert.rejects(
    renderInvoiceRecordPdf(storedInvoice({ ...company, logo: GIF_1X1 })),
    error => error.code === 'logo_unsupported',
  );
});
