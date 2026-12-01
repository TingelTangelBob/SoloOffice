import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OCTET_STREAM,
  detectContentType,
  normalizeAttachments,
  normalizeRestoredFileRecord,
  resolveStoredContentType,
} from '../utils/fileTypes.js';

const base64 = value => Buffer.from(value).toString('base64');
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PDF_TEXT = '%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n';
const SVG_WITH_SCRIPT = '<svg xmlns="http://www.w3.org/2000/svg" onload="fetch(\'/api/backup\')"><script>alert(document.cookie)</script></svg>';
const HTML_WITH_SCRIPT = '<!doctype html><html><body><script>fetch("/api/auth/me")</script></body></html>';
const XRECHNUNG = '<?xml version="1.0" encoding="UTF-8"?>\n<ubl:Invoice xmlns:ubl="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"><cbc:ID>RE-1</cbc:ID><cac:AdditionalDocumentReference><cbc:EmbeddedDocumentBinaryObject mimeCode="application/pdf">JVBERi0=</cbc:EmbeddedDocumentBinaryObject></cac:AdditionalDocumentReference></ubl:Invoice>';

test('SVG mit Skript als image/png deklariert wird zu octet-stream bzw. abgelehnt', () => {
  const content = base64(SVG_WITH_SCRIPT);
  assert.equal(resolveStoredContentType(content, 'image/png', 'attachment'), OCTET_STREAM);
  assert.equal(resolveStoredContentType(content, 'image/svg+xml', 'attachment'), OCTET_STREAM);
  assert.equal(resolveStoredContentType(content, 'image/png', 'receipt'), null);
  assert.equal(resolveStoredContentType(content, 'image/png', 'originalDocument'), null);
  assert.equal(resolveStoredContentType(content, 'application/xml', 'originalDocument'), null);
  assert.equal(resolveStoredContentType(content, 'application/xml', 'eInvoice'), null);
});

test('HTML mit Skript wird nie als text/html oder Bild gespeichert', () => {
  const content = base64(HTML_WITH_SCRIPT);
  assert.equal(resolveStoredContentType(content, 'text/html', 'attachment'), OCTET_STREAM);
  assert.equal(resolveStoredContentType(content, 'text/plain', 'attachment'), OCTET_STREAM);
  assert.equal(resolveStoredContentType(content, 'image/jpeg', 'receipt'), null);
});

test('Echtes PNG wird als image/png gespeichert, auch bei falscher Angabe', () => {
  const content = PNG_BYTES.toString('base64');
  assert.equal(resolveStoredContentType(content, 'image/png', 'attachment'), 'image/png');
  assert.equal(resolveStoredContentType(content, 'text/html', 'attachment'), 'image/png');
  assert.equal(resolveStoredContentType(`data:image/png;base64,${content}`, '', 'attachment'), 'image/png');
  assert.equal(resolveStoredContentType(PNG_BYTES, 'image/png', 'receipt'), 'image/png');
});

test('PDF wird als application/pdf gespeichert', () => {
  assert.equal(resolveStoredContentType(base64(PDF_TEXT), 'application/pdf', 'attachment'), 'application/pdf');
  assert.equal(resolveStoredContentType(base64(PDF_TEXT), 'application/octet-stream', 'attachment'), 'application/pdf');
  assert.equal(resolveStoredContentType(Buffer.from(PDF_TEXT), 'application/pdf', 'receipt'), 'application/pdf');
  assert.equal(resolveStoredContentType(Buffer.from(PDF_TEXT), 'application/pdf', 'originalDocument'), 'application/pdf');
});

test('Als PDF deklarierte Nicht-PDF-Datei wird beim Beleg abgelehnt', () => {
  assert.equal(resolveStoredContentType(Buffer.from('kein pdf'), 'application/pdf', 'receipt'), null);
});

test('JPEG, GIF und WebP werden über Magic Bytes erkannt', () => {
  assert.equal(detectContentType(JPEG_BYTES, 'image/jpg'), 'image/jpeg');
  assert.equal(detectContentType(Buffer.from('GIF89a\x01\x00\x01\x00'), ''), 'image/gif');
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);
  assert.equal(detectContentType(webp, ''), 'image/webp');
  assert.equal(resolveStoredContentType(Buffer.from('GIF89a\x01\x00'), 'image/gif', 'receipt'), null);
});

test('XRechnung-XML bleibt erlaubt, wo XML vorgesehen ist', () => {
  assert.equal(resolveStoredContentType(Buffer.from(XRECHNUNG), 'text/xml', 'eInvoice'), 'application/xml');
  assert.equal(resolveStoredContentType(Buffer.from(`﻿${XRECHNUNG}`), 'application/xml', 'originalDocument'), 'application/xml');
  // Als Anhang ist XML heute nicht vorgesehen und wird nur noch heruntergeladen.
  assert.equal(resolveStoredContentType(base64(XRECHNUNG), 'application/xml', 'attachment'), OCTET_STREAM);
});

test('XML mit XHTML-Namensraum oder Stylesheet gilt als aktiver Inhalt', () => {
  const xhtml = '<?xml version="1.0"?><a:x xmlns:a="http://www.w3.org/1999/xhtml"><a:script>alert(1)</a:script></a:x>';
  const xslt = '<?xml version="1.0"?><?xml-stylesheet type="text/xsl" href="x.xsl"?><Invoice/>';
  assert.equal(resolveStoredContentType(Buffer.from(xhtml), 'application/xml', 'eInvoice'), null);
  assert.equal(resolveStoredContentType(Buffer.from(xslt), 'application/xml', 'eInvoice'), null);
});

test('Text und CSV bleiben als Anhang erhalten', () => {
  assert.equal(resolveStoredContentType(base64('Notiz zum Auftrag\nZeile 2'), 'text/plain', 'attachment'), 'text/plain');
  assert.equal(resolveStoredContentType(base64('a;b\n1;2'), 'text/csv', 'attachment'), 'text/csv');
  assert.equal(resolveStoredContentType(base64('a;b\n1;2'), 'image/png', 'attachment'), 'text/plain');
});

test('Office-Dateien behalten ihren Typ nur bei passendem Container', () => {
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]).toString('base64');
  const cfb = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00]).toString('base64');
  const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  assert.equal(resolveStoredContentType(zip, docx, 'attachment'), docx);
  assert.equal(resolveStoredContentType(zip, 'image/png', 'attachment'), OCTET_STREAM);
  assert.equal(resolveStoredContentType(cfb, 'application/msword', 'attachment'), 'application/msword');
  assert.equal(resolveStoredContentType(cfb, docx, 'attachment'), OCTET_STREAM);
  assert.equal(resolveStoredContentType(base64(PDF_TEXT), docx, 'attachment'), 'application/pdf');
});

test('Leere oder ungültige Inhalte werden nie als Bild gespeichert', () => {
  assert.equal(resolveStoredContentType('', 'image/png', 'attachment'), OCTET_STREAM);
  assert.equal(resolveStoredContentType('***kein base64***', 'image/png', 'attachment'), OCTET_STREAM);
  assert.equal(resolveStoredContentType(undefined, 'image/png', 'receipt'), null);
});

test('Anhangslisten werden normalisiert, ohne Inhalt oder Namen zu ändern', () => {
  const svg = { name: 'logo.png', content: base64(SVG_WITH_SCRIPT), contentType: 'image/png', size: 10 };
  const png = { name: 'foto.png', content: PNG_BYTES.toString('base64'), contentType: 'image/png', size: 16 };
  const [first, second] = normalizeAttachments([svg, png]);
  assert.deepEqual(first, { ...svg, contentType: OCTET_STREAM });
  assert.deepEqual(second, png);
});

test('Restore normalisiert content_type in Dateitabellen', () => {
  const restoredAttachment = normalizeRestoredFileRecord('invoice_attachments', {
    id: 'a', content: base64(SVG_WITH_SCRIPT), content_type: 'image/svg+xml',
  });
  assert.equal(restoredAttachment.content_type, OCTET_STREAM);
  // Restore lehnt nichts ab, auch bei Belegen nicht.
  const restoredReceipt = normalizeRestoredFileRecord('receipts', { id: 'b', content: base64(HTML_WITH_SCRIPT), content_type: 'image/png' });
  assert.equal(restoredReceipt.content_type, OCTET_STREAM);
  const restoredPdf = normalizeRestoredFileRecord('invoice_original_documents', { id: 'c', content: base64(PDF_TEXT), content_type: 'text/html' });
  assert.equal(restoredPdf.content_type, 'application/pdf');
  const other = { id: 'd', content_type: 'text/html' };
  assert.equal(normalizeRestoredFileRecord('customers', other), other);
});
