import test from 'node:test';
import assert from 'node:assert/strict';
import PDFDocument from 'pdfkit';
import { prepareIncomingInvoice } from '../services/incomingInvoice.js';
import { normalizeRestoredFileRecord } from '../utils/fileTypes.js';

const cii = `<?xml version="1.0"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100">
  <rsm:ExchangedDocumentContext><ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>Profil</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter></rsm:ExchangedDocumentContext>
  <rsm:ExchangedDocument><ram:ID>RE-42</ram:ID><ram:IssueDateTime><DateTimeString format="102">20261213</DateTimeString></ram:IssueDateTime></rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>
    <ApplicableHeaderTradeAgreement><SellerTradeParty><Name>A &amp; B</Name><SpecifiedTaxRegistration><ID>DE123</ID></SpecifiedTaxRegistration></SellerTradeParty></ApplicableHeaderTradeAgreement>
    <ApplicableHeaderTradeSettlement><InvoiceCurrencyCode>EUR</InvoiceCurrencyCode>
      <SpecifiedTradeSettlementHeaderMonetarySummation><GrandTotalAmount>119.72</GrandTotalAmount></SpecifiedTradeSettlementHeaderMonetarySummation>
    </ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;

async function pdf(attachments) {
  const doc = new PDFDocument();
  doc.text('Abweichender sichtbarer Text: RE-999');
  for (const [name, content] of Object.entries(attachments)) doc.file(Buffer.from(content), { name });
  doc.end();
  const chunks = [];
  for await (const chunk of doc) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function upload(bytes, filename = 'Eingang.pdf') {
  return prepareIncomingInvoice({ filename, content: Buffer.from(bytes).toString('base64') });
}

test('ZUGFeRD und Factur-X lesen den Rechnungskopf und bewahren das PDF auch beim Restore', async () => {
  const standalone = await upload(cii, 'original.xml');
  assert.equal(standalone.parsed.invoiceNumber, 'RE-42');
  for (const name of ['factur-x.xml', 'ZUGFeRD-invoice.xml', 'ZUGFeRD.xml', 'lieferant.XML']) {
    const bytes = await pdf({ 'Anlage.txt': 'Beiblatt', [name]: cii });
    const result = await upload(bytes);
    assert.ifError(result.error);
    assert.equal(result.storedContentType, 'application/pdf');
    assert.deepEqual(result.buffer, bytes);
    assert.deepEqual(result.parsed, standalone.parsed);
    assert.equal(result.parsed.supplierName, 'A & B');
    assert.equal(result.parsed.supplierTaxId, 'DE123');
    assert.equal(result.parsed.issueDate, '2026-12-13');
    assert.equal(result.parsed.grossAmount, 119.72);
    assert.equal(result.parsed.validationError, null);
    const restored = normalizeRestoredFileRecord('incoming_e_invoices', { content: bytes.toString('base64'), content_type: 'application/pdf' });
    assert.equal(restored.content_type, 'application/pdf');
  }
});

test('Keine willkürliche Auswahl bei fehlender oder mehrdeutiger Rechnungs-XML', async () => {
  assert.match((await upload(await pdf({}))).error, /Keine eingebettete/);
  assert.match((await upload(await pdf({ 'factur-x.xml': cii, 'zugferd-invoice.xml': cii }))).error, /Mehrere/);
  assert.equal((await upload(await pdf({ 'anlage.xml': '<Anlage/>', 'factur-x.xml': cii }))).parsed.invoiceNumber, 'RE-42');
});

test('Defekte und falsch deklarierte Dateien oder aktive XML werden abgelehnt', async () => {
  for (const text of ['<foo/>', '<Invoice><ID></Invoice>', '<!DOCTYPE Invoice><Invoice/>', '<Invoice><script/></Invoice>', '%PDF-1.7']) {
    assert.ok((await upload(await pdf({ 'factur-x.xml': text }))).error);
  }
  assert.ok((await upload(cii)).error);
  assert.ok((await upload(await pdf({}), 'falsch.xml')).error);
  assert.ok((await upload('%PDF-1.7 kaputt')).error);
});

test('XRechnung bleibt lesbar, fehlende Pflichtfelder bleiben als Prüfhinweis erhalten', async () => {
  const { parsed } = await upload('<Invoice><ID>RE-1</ID><IssueDate>2026-12-10</IssueDate><DocumentCurrencyCode>EUR</DocumentCurrencyCode></Invoice>', 'Rechnung.xml');
  assert.equal(parsed.format, 'XRechnung');
  assert.equal(parsed.validationError, null);
  const missing = await upload(cii.replace('<ram:ID>RE-42</ram:ID>', ''), 'ohne.xml');
  assert.match(missing.parsed.validationError, /Rechnungsnummer/);
});
