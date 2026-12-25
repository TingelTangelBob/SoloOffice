import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { createServer } from 'vite';
import { PDFDocument, PDFDict, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';

globalThis.DOMParser ??= class {
  parseFromString(xml) {
    return {
      querySelector: () => null,
      documentElement: { localName: xml.match(/<([\w.-]+:)?([\w.-]+)(?:\s[^>]*)?>/)?.[2] || '' },
      getElementsByTagNameNS: (_namespace, name) => [...xml.matchAll(new RegExp(`<([\\w.-]+:)?${name}[\\s>]`, 'g'))],
    };
  }
};
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };

let vite, prepareInvoiceDocument, generateInvoicePDF, generateXRechnungXML, generateZUGFeRDXML, documentFontSource;
before(async () => {
  vite = await createServer({ configFile: false, logLevel: 'silent', server: { middlewareMode: true }, appType: 'custom' });
  ({ generateInvoicePDF } = await vite.ssrLoadModule('/src/utils/pdfGenerator.ts'));
  ({ prepareInvoiceDocument } = await vite.ssrLoadModule('/src/utils/pdf/invoiceDocument.ts'));
  ({ generateXRechnungXML } = await vite.ssrLoadModule('/src/utils/pdf/xrechnungGenerator.ts'));
  ({ generateZUGFeRDXML } = await vite.ssrLoadModule('/src/utils/pdf/zugferdGenerator.ts'));
  ({ documentFontSource } = await vite.ssrLoadModule('/src/utils/pdf/documentFonts.ts'));
});
after(() => vite.close());

const company = {
  name: 'Beispielfirma', address: 'Teststraße 1', city: 'Berlin', postalCode: '10115', country: 'Deutschland',
  phone: '', email: 'firma@example.test', taxId: '', taxIdentificationNumber: '12/345/67890', isSmallBusiness: true,
};
const customer = {
  id: 'c', customerNumber: 'K-1', name: 'Łukasz Dvořák', customerType: 'person', email: '',
  address: 'Markt 2', city: 'Hamburg', postalCode: '20095', country: 'Deutschland', createdAt: new Date('2026-01-01T00:00:00Z'),
};
const invoice = {
  id: 'i', invoiceNumber: 'RE-1', customerId: 'c', customerName: customer.name, status: 'sent', documentType: 'invoice',
  issueDate: new Date('2026-10-15T00:00:00Z'), dueDate: new Date('2026-10-29T00:00:00Z'), createdAt: new Date('2026-10-15T00:00:00Z'),
  items: [{ id: '0', description: 'Leistung', order: 0, quantity: 1, unitPrice: 100, taxRate: 0, total: 100 }], subtotal: 100, taxAmount: 0, total: 100,
};

test('ohne Schriftdatei: PDF nutzt die Standardschrift, ZUGFeRD bricht mit klarer Meldung ab', async () => {
  documentFontSource.load = async () => { throw new Error('offline'); };
  assert.ok((await generateInvoicePDF(invoice, { format: 'pdf', company, customer })).size > 1000);
  await assert.rejects(generateInvoicePDF(invoice, { format: 'zugferd', company, customer }), /Schrift für das Dokument konnte nicht geladen werden/);
});

test('ZUGFeRD-PDF trägt alles, was PDF/A-3 und Factur-X verlangen', async () => {
  documentFontSource.load = async url => new Uint8Array(await readFile(resolve('src/assets/fonts', basename(url)))).buffer;
  const blob = await generateInvoicePDF(invoice, { format: 'zugferd', company, customer });
  const pdf = await PDFDocument.load(await blob.arrayBuffer(), { updateMetadata: false });
  const xmp = new TextDecoder().decode(pdf.catalog.lookup(PDFName.of('Metadata')).getContents());
  assert.match(xmp, /<pdfaid:part>3<\/pdfaid:part><pdfaid:conformance>B</);
  assert.match(xmp, /xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#"/);
  assert.match(xmp, /<fx:Version>1.0<.*<fx:ConformanceLevel>EN 16931</);
  assert.match(xmp, /<pdfaExtension:schemas>/);
  const intent = pdf.catalog.lookup(PDFName.of('OutputIntents')).lookup(0);
  const profile = decodePDFRawStream(intent.lookup(PDFName.of('DestOutputProfile'))).decode();
  assert.equal(new TextDecoder().decode(profile.slice(12, 20)), 'mntrRGB ');
  assert.ok(pdf.context.trailerInfo.ID);
  assert.ok(pdf.catalog.lookup(PDFName.of('AF')));
  const descriptors = pdf.context.enumerateIndirectObjects().map(([, value]) => value)
    .filter(value => value instanceof PDFDict && !(value instanceof PDFRawStream) && String(value.get(PDFName.of('Type'))) === '/FontDescriptor');
  assert.ok(descriptors.length >= 2);
  assert.ok(descriptors.every(value => value.has(PDFName.of('FontFile2'))), 'alle Schriften eingebettet');
});

test('ohne USt-IdNr. steht die Steuernummer als Steuerkennung in beiden Formaten', async () => {
  const ubl = await (await generateXRechnungXML(invoice, { format: 'xrechnung', company, customer })).text();
  const cii = generateZUGFeRDXML(invoice, { format: 'zugferd', company, customer });
  assert.match(ubl, /<cbc:CompanyID>12\/345\/67890<\/cbc:CompanyID><cac:TaxScheme><cbc:ID>FC</);
  assert.match(cii, /<ram:ID schemeID="FC">12\/345\/67890</);
  assert.match(cii, /§ 19 UStG/);
  // Reihenfolge nach CII-Schema: Adresse, E-Mail, Steuernummer; Befreiungsgrund vor der Bemessungsgrundlage.
  assert.match(cii, /<\/ram:PostalTradeAddress><ram:URIUniversalCommunication>.*<ram:SpecifiedTaxRegistration>/);
  assert.match(cii, /<ram:ExemptionReason>[^<]+<\/ram:ExemptionReason><ram:BasisAmount>/);
  // Fehlende Telefonnummer und Kunden-E-Mail erzeugen keine leeren Elemente.
  assert.doesNotMatch(cii, /<ram:(?:CompleteNumber|URIID)[^>]*><\//);
  const both = generateZUGFeRDXML(invoice, { format: 'zugferd', company: { ...company, taxId: 'DE 123 456 789' }, customer });
  assert.match(both, /<ram:ID schemeID="VA">DE123456789</);
  assert.doesNotMatch(both, /schemeID="FC"/);
});

test('im Shop bezahlt: kein Konto, nichts mehr zu zahlen, Datum aus Server und Demo lesbar', async () => {
  const withBank = { ...company, locale: 'de-DE', bankAccount: 'DE02120300000000202051', bic: 'BYLADEM1001' };
  for (const prepaidOn of ['2026-10-14', '2026-10-14T00:00:00.000Z']) {
    const paid = { ...invoice, prepaidOn };
    const model = JSON.stringify(prepareInvoiceDocument(paid, { format: 'pdf', company: withBank, customer }));
    assert.match(model, /bereits bezahlt \([^)]*14[^)]*2026\)/);
    assert.doesNotMatch(model, /Invalid Date|NaN/);
    const ubl = await (await generateXRechnungXML(paid, { format: 'xrechnung', company: withBank, customer })).text();
    assert.match(ubl, /PrepaidAmount currencyID="EUR">100\.00<.*PayableAmount currencyID="EUR">0\.00</s);
    assert.doesNotMatch(ubl, /DE02120300000000202051/);
    const cii = generateZUGFeRDXML(paid, { format: 'zugferd', company: withBank, customer });
    assert.match(cii, /TotalPrepaidAmount>100\.00<.*DuePayableAmount>0\.00</s);
    assert.doesNotMatch(cii, /DE02120300000000202051/);
  }
});
